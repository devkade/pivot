import { existsSync, realpathSync } from "node:fs";
import { registerHooks } from "node:module";
import { dirname, join, sep } from "node:path";
import { fileURLToPath } from "node:url";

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
}

let generation = 0;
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
          url.search = `?pivot-extension-generation=${generation}`;
          return { ...resolved, url: url.href };
        }
      }
      return resolved;
    },
  });
}

export function extensionModules(resolve: (specifier: string) => string = (specifier) => import.meta.resolve(specifier)): ExtensionModules {
  install();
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
      generation += 1;
      return generation;
    },
  };
}

