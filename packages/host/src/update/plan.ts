// Plan checkout updates and local saves without mutating the tree or activating a running generation.
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { SHARED_WEB_MANIFEST, SHARED_WEB_SOURCE } from "../console-page.ts";

const LOCK_FILE = "pnpm-lock.yaml";
/** The copy whose replacement lets a waiting watcher reconsider its batch. */
export const INSTALLED_LOCK = "node_modules/.pnpm/lock.yaml";

// pnpm writes a byte-identical copy of the lock it installed from to node_modules/.pnpm/lock.yaml, so the two copies
// can be compared by content: identical means this tree was installed from this lock. Content and not mtime is what
// makes a rebase that rewrites the lock with the same bytes read as settled, and an install cut short before it writes
// that copy as owed. A copy that exists but cannot be read is owed too, since an install is what repairs it, and a tree
// with no lock at all is one from before the switch, with nothing to install from. The comparison assumes both files
// are the lock's one document, which holds unless the workspace names `configDependencies` (a different install engine,
// whose document pnpm writes into the checkout's lock alone); this repository names none.
/** Whether `node_modules` was not installed from the lock on disk: what an apply runs `pnpm install` for. */
export async function installOwedNow(root: string): Promise<boolean> {
  const lock = await readFile(join(root, LOCK_FILE)).catch((error: NodeJS.ErrnoException) => error);
  if (!Buffer.isBuffer(lock)) return lock.code !== "ENOENT";
  const installed = await readFile(join(root, INSTALLED_LOCK)).catch(() => undefined);
  return installed === undefined || !lock.equals(installed);
}

/** Preparation and activation actions in a checkout plan. */
export type UpdateNeed = "deps" | "console" | "reload" | "restart";
/** Independent reasons a batch cannot be applied automatically. */
export type PlanBlock = "schema" | "supervisor" | "protocol" | "unknown" | "install";
/** One reason a batch is held, with the changed paths that gave it. */
export interface PlanHold {
  readonly block: PlanBlock;
  readonly paths: readonly string[];
}
type ChangeKind = "shared" | "core" | "extension" | "console" | "manifest" | Exclude<PlanBlock, "install">;

// These modules stay resident when the supervisor replaces its child.
const supervisorFiles = new Set([
  "warm-host.lazy.ts", "supervisor-cli.ts", "supervisor.ts", "supervisor-child.ts", "supervisor-handover.ts", "console-page.ts", "proxy.ts", "tailnet.ts",
  "paths.ts", "log-stamp.ts", "log-rotate.ts", "update/plan.ts", "update/recovery.ts", "update/recovery.lazy.ts", "update/stage.ts", "update/journal.ts", "update/request.ts", "update/activate.ts", "panels/update-check.ts",
]);
const installInput = /^(?:pnpm-lock\.yaml|pnpm-workspace\.yaml)$|(?:^|\/)package\.json$/;
// A one-way upgrade is what the schema hold is for: a migration that rewrites stored records, or the storage module
// that opens the database and reads its schema version. A file named `schema.ts` or `*-schema.ts` is a validation
// schema for values in JSON or in a Report (settings, stored surfaces, report bodies), and editing one needs the same
// swap as any other core change. The SQLite schema version itself comes from the Durable dependency, so a version bump
// arrives as a manifest change and is refused at open by the recovery gate (update/recovery.ts), not by this plan.
const schemaChange = /^migrate(?:-.*)?\.ts$|^storage\.ts$/;

/** Repository paths, including the old name of a deletion or rename. */
export function classifyChange(path: string): ChangeKind | undefined {
  const file = path.replace(/^\.\//, "");
  const parts = file.split("/");
  const name = parts.at(-1) ?? "";
  const [area, pkg, entry] = parts;
  if (!name || /(?:~|\.(?:swp|swx|tmp))$|^\d+$/.test(name)) return undefined;
  if (parts.includes("node_modules") || parts.slice(0, -1).some((part) => part.startsWith("."))) return undefined;
  if (name === ".npmrc" || name.startsWith(".env")) return "unknown";
  if (name.startsWith(".")) return undefined;
  if (parts.includes("docs") || area === "verification" || parts.some((part) => /^(?:tests?|__tests__|e2e)$/.test(part))) return undefined;
  if (/\.(?:test|spec)\.[cm]?[jt]sx?$/.test(name) || /^(?:README|CHANGELOG|AGENTS|LICENSE)(?:\.md)?$/.test(name)) return undefined;
  if (area === "extensions" && entry === "web") return "console";
  if (name === "supervisor-protocol.ts" || name === "protocol.ts" || parts.includes("protocol")) return "protocol";
  if (area === "packages" && pkg === "console") return entry === "dist" ? undefined : "console";
  if (area === "packages" && pkg === "host" && entry === "src") {
    if (supervisorFiles.has(parts.slice(3).join("/"))) return "supervisor";
  }
  const shared = file.startsWith(`${SHARED_WEB_SOURCE}/`) || file === SHARED_WEB_MANIFEST;
  if (shared || /^(?:packages\/(?:host|core|extension-api)|extensions\/[^/]+)\//.test(file)) {
    if (schemaChange.test(name) || parts.includes("migrations")) return "schema";
    if (area === "extensions" && name !== "package.json") return "extension";
    return shared ? "shared" : "core";
  }
  if (installInput.test(file)) return parts.length === 1 ? "core" : "manifest";
  if (file === "tsconfig.json" || file === "tsconfig.base.json") return "core";
  if (area === "scripts" || area === "plugins" || file === "biome.jsonc" || (parts.length === 1 && name.endsWith(".md"))) return undefined;
  return "unknown";
}

interface PlanInput {
  readonly source: "checkout" | "watcher";
  readonly paths: Iterable<string>;
  readonly active: { readonly installOwed: boolean; readonly buildOwed?: boolean };
  readonly target: { readonly commit?: string; readonly runtimeDependenciesChanged?: boolean; readonly extensionContractChanged?: boolean };
}

/** A single gate validates all needs together. A swap loads the extensions too. */
export function planUpdate({ source, paths, active, target }: PlanInput) {
  const blocks = new Set<PlanBlock>();
  const holds = new Map<PlanBlock, string[]>();
  let install = false;
  let page = false;
  let reload = false;
  let swap = target.runtimeDependenciesChanged || target.extensionContractChanged;
  for (const path of paths) {
    const kind = classifyChange(path);
    const file = path.replace(/^\.\//, "");
    const manifest = installInput.test(file);
    if (manifest) install = true;
    switch (kind) {
      case "shared": page = true; swap = true; break;
      case "console": page = true; break;
      case "extension": reload = true; break;
      case "core":
        // A workspace install may replace loaded modules unless compatibility was established separately.
        if (!manifest || target.runtimeDependenciesChanged !== false) swap = true;
        break;
      case "manifest": break;
      case undefined: break;
      default: {
        blocks.add(kind);
        const held = holds.get(kind);
        if (held === undefined) holds.set(kind, [file]);
        else held.push(file);
      }
    }
  }
  function actions(deps: boolean, consolePage: boolean): UpdateNeed[] {
    const result: UpdateNeed[] = [];
    if (deps) result.push("deps");
    if (consolePage) result.push("console");
    if (swap) result.push("restart");
    else if (reload) result.push("reload");
    return result;
  }

  // Local debt survives a partial preparation, but is not a change brought by the remote.
  if (active.installOwed && source === "watcher") blocks.add("install");
  const changes = actions(install, page);
  const needs = actions(install || active.installOwed, page || active.buildOwed === true);
  return { target, changes, needs, blocks: [...blocks], holds: [...holds].map(([block, heldPath]): PlanHold => ({ block, paths: heldPath })) };
}
