import { createHash } from "node:crypto";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { registerHooks } from "node:module";
import { dirname, join, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { LoadedEntry } from "./config.ts";
import { viewDeclarations, type Composed } from "./compose.ts";

/** Snapshot declarative contracts independently of the Pi implementations a reload replaces. */
export function extensionContract(entries: readonly LoadedEntry[], set: Composed): string {
  return JSON.stringify({
    entries: entries.map(({ entryId, packageName, definition, provides, enabled }) => [
      entryId, packageName, definition.stateVersion, enabled !== false, provides, definition.contracts, definition.settingsSchema,
    ]),
    views: viewDeclarations(set.views),
    triggers: [...set.triggers.keys()],
    executors: [...set.executorApis.keys()],
    agents: [...set.agents].map(([entry, { scope, durable, subagents }]) => ({
      entry, scope, subagents, name: durable.name, namespace: durable.namespace, namespaces: durable.namespaces,
      tools: durable.tools?.map(({ execute: _execute, ...contract }) => contract),
      tasks: durable.tasks, hooks: durable.hooks, sections: durable.sections, wraps: durable.wraps?.length,
    })),
    channels: [...set.channels.keys()],
    webhooks: [...set.webhooks].map(([entry, api]) => [entry, api.routes.map(({ path, methods, trust }) => [path, methods, trust])]),
  });
}

// Fresh extension code without a restart. Node keeps one module per URL forever, so once an extension package is marked, every
// module URL under its root carries the current generation as a query; after `bump`, importing the package again loads
// it and every file it imports from its own root anew, while what it imports from elsewhere (the extension API, a package from the registry)
// stays the one shared copy. Old generations stay in memory until the process ends: a swap clears them.
interface ExtensionModules {
  // Marks the package `specifier` resolves to, unless it is an installed dependency (under node_modules): its code
  // changes only with the lockfile, which a swap applies.
  mark(specifier: string): void;
  // Makes the next import of a marked package load its code again; returns the new generation.
  bump(repo?: string, source?: string): number;
  rollback(): void;
  dependencies(repo: string): string;
}

let generation = 0;
let serial = 0;
const roots = new Set<string>();
const sources = new Map<string, { repo: string; source: string }>();

// Keep the running host's package resolution and shared API instances. Only extension bytes change.
function staged(url: URL): URL | undefined {
  const entry = sources.get(url.searchParams.get("pivot-extension-generation") ?? "");
  if (!entry || url.protocol !== "file:") return;
  const path = fileURLToPath(url);
  if (!path.startsWith(join(entry.repo, "extensions") + sep)) return;
  return pathToFileURL(join(entry.source, path.slice(entry.repo.length)));
}
let installed = false;

function packageRoot(file: string): string | undefined {
  for (let dir = dirname(file); dir !== dirname(dir); dir = dirname(dir)) {
    if (existsSync(join(dir, "package.json"))) return dir;
  }
  return undefined;
}

function install(): void {
  if (installed) return;
  installed = true;
  registerHooks({
    load(url, context, next) {
      return next(staged(new URL(url))?.href ?? url, context);
    },
    resolve(specifier, context, next) {
      if (context.parentURL && /^\.\.?\//.test(specifier)) {
        const parent = new URL(context.parentURL);
        if (staged(parent)) {
          const child = new URL(specifier, parent);
          child.search = parent.search;
          if (staged(child)) return { url: child.href, shortCircuit: true };
        }
      }
      const resolved = next(specifier, context);
      if (generation === 0 || !resolved.url.startsWith("file:")) return resolved;
      const url = new URL(resolved.url);
      const path = fileURLToPath(url);
      for (const root of roots) {
        if (path.startsWith(root + sep)) {
          // A late import from an older package still belongs to its caller's generation.
          const parent = context.parentURL && new URL(context.parentURL);
          const inherited = parent && parent.protocol === "file:" && fileURLToPath(parent).startsWith(root + sep);
          const version = inherited ? parent.searchParams.get("pivot-extension-generation") : String(generation);
          if (!version) return resolved;
          url.searchParams.set("pivot-extension-generation", version);
          return { ...resolved, url: url.href };
        }
      }
      return resolved;
    },
  });
}

export function extensionModules(resolve: (specifier: string) => string = (specifier) => import.meta.resolve(specifier)): ExtensionModules {
  install();
  let previous = generation;
  return {
    mark(specifier) {
      const url = resolve(specifier);
      if (!url.startsWith("file:")) return;
      const file = fileURLToPath(url);
      if (file.split(sep).includes("node_modules")) return;
      const root = packageRoot(file);
      // Node resolves to real paths, so the root is kept as one too (a temp dir on macOS sits behind a symlink).
      if (root) roots.add(realpathSync(root));
    },
    bump(repo, source) {
      previous = generation;
      generation = ++serial;
      if (repo && source) sources.set(String(generation), { repo: realpathSync(repo), source });
      return generation;
    },
    rollback() {
      generation = previous;
    },
    dependencies(repo) {
      const hash = createHash("sha256");
      const lock = join(repo, "pnpm-lock.yaml");
      if (existsSync(lock)) hash.update(readFileSync(lock));
      for (const root of [repo, ...roots]) {
        const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
        hash.update(JSON.stringify([manifest.dependencies, manifest.peerDependencies, manifest.optionalDependencies, manifest.imports]));
      }
      return hash.digest("hex");
    },
  };
}

