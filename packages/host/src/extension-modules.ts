import { createHash } from "node:crypto";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { registerHooks } from "node:module";
import { dirname, join, sep } from "node:path";
import { fileURLToPath } from "node:url";
import type { LoadedEntry } from "./config.ts";
import type { Composed } from "./compose.ts";

/** Snapshot declarative contracts independently of the Pi implementations a reload replaces. */
export function extensionContract(entries: readonly LoadedEntry[], set: Composed): string {
  return JSON.stringify({
    entries: entries.map(({ entryId, packageName, definition }) => [entryId, packageName, definition.stateVersion]),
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
  bump(): number;
  rollback(): void;
  dependencies(repo: string): string;
}

let generation = 0;
let serial = 0;
const roots = new Set<string>();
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
    resolve(specifier, context, next) {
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
    bump() {
      previous = generation;
      generation = ++serial;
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

