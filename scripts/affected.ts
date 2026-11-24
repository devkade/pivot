#!/usr/bin/env node
// Which unit tests a change reaches (`.scratch/ci/issues/02`). The e2e side already exists in `e2e-affected.ts`; this
// reads the workspace graph and answers the same question one layer up, so a change runs the unit and contract tests of
// the packages it can break instead of all 1000 of them.
//
//   node scripts/affected.ts --list [--base <ref>]     what would run, per path, and why
//   node scripts/affected.ts [--base <ref>]            run it (node --test over the selection)
//   node scripts/affected.ts --dev [--base <ref>]      unit selection, then the e2e selection
//
// A path it cannot place selects everything and says so: over-selecting costs time, under-selecting loses a failure.
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { unitAreas } from "./test-unit.ts";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
export const ALL = "all" as const;

export interface Workspace {
  readonly dir: string;
  readonly name: string;
  readonly deps: readonly string[];
}

export function workspaces(root = ROOT): readonly Workspace[] {
  const rootPackage = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as { workspaces: readonly string[] };
  const dirs = rootPackage.workspaces.flatMap((pattern) => {
    const base = pattern.replace(/\/\*$/, "");
    if (!pattern.endsWith("/*")) return existsSync(join(root, pattern)) ? [pattern] : [];
    return readdirSync(join(root, base), { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => `${base}/${entry.name}`);
  });
  return dirs.sort().map((dir) => {
    const file = join(root, dir, "package.json");
    const pkg = existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as { name?: string; dependencies?: Record<string, string> }) : {};
    const deps = Object.keys(pkg.dependencies ?? {}).filter((dep) => dep.startsWith("@pivot/"));
    return { dir, name: pkg.name ?? dir, deps };
  });
}

// The repository's own scripts are their own unit area; they are not a workspace, but their tests run with the rest.
const SCRIPTS = "scripts";

// The workspace a path belongs to, longest prefix first (packages/core/src/x.ts -> packages/core).
export function packageOf(path: string, all: readonly Workspace[]): string | undefined {
  if (path === SCRIPTS || path.startsWith(`${SCRIPTS}/`)) return SCRIPTS;
  return all
    .filter((workspace) => path === workspace.dir || path.startsWith(`${workspace.dir}/`))
    .sort((a, b) => b.dir.length - a.dir.length)[0]?.dir;
}

// The packages to run: the ones a changed path belongs to, plus every package that depends on them, transitively.
export function reach(paths: readonly string[], all = workspaces()): ReadonlySet<string> | typeof ALL {
  const byName = new Map(all.map((workspace) => [workspace.name, workspace]));
  const seeds = new Set<string>();
  for (const path of paths) {
    const dir = packageOf(path, all);
    if (dir === undefined) return ALL;
    seeds.add(dir);
  }
  let grew = true;
  while (grew) {
    grew = false;
    for (const workspace of all) {
      if (seeds.has(workspace.dir)) continue;
      if (workspace.deps.some((dep) => {
        const dependency = byName.get(dep);
        return dependency !== undefined && seeds.has(dependency.dir);
      })) {
        seeds.add(workspace.dir);
        grew = true;
      }
    }
  }
  return seeds;
}

// One line per changed path: the packages it reaches, or why it reaches all of them.
export function explain(paths: readonly string[], all = workspaces()): readonly { path: string; packages: ReadonlySet<string> | typeof ALL }[] {
  return paths.map((path) => {
    // The overview's core API list is pinned by a core test (packages/core/test/api-overview.test.ts).
    if (path === "docs/architecture/overview.md") return { path, packages: new Set(["packages/core"]) };
    // Other docs, records and skills change nothing a test can notice.
    if (/^(docs\/|\.scratch\/|\.re0\/|\.agents\/|\.github\/|\.githooks\/|.*\.md$)/.test(path) || path === "AGENTS.md") {
      return { path, packages: new Set<string>() };
    }
    return { path, packages: reach([path], all) };
  });
}

// The files `verify-ticket-periods` names: a change to one of them can break the Ticket period, so the crash tests run.
// Kept here rather than read from the skill's prose; a test asserts each exists.
export const PERIOD_FILES: readonly string[] = [
  "packages/core/src/ticket-task.ts",
  "packages/core/src/report.ts",
  "packages/core/src/deliver.ts",
  "packages/core/src/stop.ts",
  "packages/core/src/recovery.ts",
  "packages/core/src/assignment.ts",
  "packages/core/src/ticket-lookup.ts",
  "packages/core/src/runtime.ts",
];

// The crash and Recovery tests live in their own directory (`.scratch/ci/issues/04`). They take most of core's time, so
// they run only when the period can have changed: one of PERIOD_FILES, the extension API they build on, the kits they
// share, or the directory itself.
export const RECOVERY_AREA = "packages/core/test/recovery/";
const RECOVERY_KITS = ["packages/core/test/recovery-kit.ts", "packages/core/test/stop-kit.ts", "packages/core/test/stop-main-kit.ts"];

export function recoveryReached(path: string): boolean {
  if (PERIOD_FILES.includes(path) || RECOVERY_KITS.includes(path)) return true;
  return path.startsWith("packages/extension-api/") || path.startsWith(RECOVERY_AREA);
}

// The unit files to run for a set of changed paths: the reached packages' tests, minus the crash and Recovery layer
// unless the period can have changed.
export function unitFilesFor(paths: readonly string[], all = workspaces(), areas = unitAreas()): readonly string[] {
  const selected = paths.length === 0 ? ALL : union(explain(paths, all));
  const crash = paths.some((path) => recoveryReached(path));
  const files = selected === ALL ? areas.flatMap((area) => area.files) : areas.filter((area) => selected.has(area.dir)).flatMap((area) => area.files);
  return files.filter((file) => crash || !file.startsWith(RECOVERY_AREA));
}

// The packages every entry reaches, or ALL when any entry reaches everything.
function union(entries: readonly { readonly packages: ReadonlySet<string> | typeof ALL }[]): ReadonlySet<string> | typeof ALL {
  const selected = new Set<string>();
  for (const entry of entries) {
    if (entry.packages === ALL) return ALL;
    for (const dir of entry.packages) selected.add(dir);
  }
  return selected;
}

export function changedPaths(root: string, base: string | undefined): readonly string[] {
  const args = base === undefined ? ["diff", "--name-only", "HEAD"] : ["diff", "--name-only", `${base}...HEAD`];
  const result = spawnSync("git", args, { cwd: root, encoding: "utf8" });
  const tracked = result.stdout.split("\n").filter((line) => line.trim() !== "");
  // Untracked files are part of the change too (a new package's tests, a new script).
  const untracked = spawnSync("git", ["ls-files", "--others", "--exclude-standard"], { cwd: root, encoding: "utf8" }).stdout.split("\n").filter((line) => line.trim() !== "");
  return [...new Set([...tracked, ...untracked])].sort();
}

if (process.argv[1] !== undefined && existsSync(process.argv[1]) && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const baseAt = args.indexOf("--base");
  const base = baseAt >= 0 ? args[baseAt + 1] : undefined;
  const paths = changedPaths(ROOT, base);
  const all = workspaces();
  const areas = unitAreas();
  const perPath = explain(paths, all);
  // No changed path means the base is the head (a push on the same commit, a detached checkout): run everything rather
  // than nothing, and say which happened.
  if (paths.length === 0) console.error("affected: no changed path against the base; selecting every package");
  const selected = paths.length === 0 ? ALL : union(perPath);

  // The crash and Recovery tests are their own layer: they run when the Ticket period can have changed, not on every
  // core edit (ci/04).
  const crashChanged = paths.some((path) => recoveryReached(path));
  const files = (selected === ALL ? areas.flatMap((area) => area.files) : areas.filter((area) => selected.has(area.dir)).flatMap((area) => area.files)).filter(
    (file) => crashChanged || !file.startsWith(RECOVERY_AREA),
  );

  if (args.includes("--list")) {
    for (const entry of perPath) {
      const what = entry.packages === ALL ? "all packages (a path no package owns)" : entry.packages.size === 0 ? "none (no test can see it)" : [...entry.packages].sort().join(" ");
      console.log(`${entry.path}: ${what}`);
    }
    console.log(`\n${selected === ALL ? "all" : [...selected].sort().join(" ")}: ${files.length} unit file(s)`);
    if (!crashChanged) console.log(`crash and Recovery tests skipped: no change to ${PERIOD_FILES.length} period files, the extension API or their kits`);
    process.exit(0);
  }
  if (files.length > 0) {
    const result = spawnSync(process.execPath, ["--test", ...files], { stdio: "inherit", cwd: ROOT });
    if ((result.status ?? 1) !== 0) process.exit(result.status ?? 1);
  }
  // --dev runs the e2e selection after the unit one, against the same base.
  if (args.includes("--dev")) {
    const e2e = spawnSync(process.execPath, [join(ROOT, "scripts", "e2e-affected.ts"), ...(base === undefined ? [] : ["--base", base])], { stdio: "inherit", cwd: ROOT });
    process.exit(e2e.status ?? 1);
  }
}
