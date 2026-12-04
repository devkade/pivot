#!/usr/bin/env node
// Which unit tests a change reaches, at the file rather than the package level. `affected.ts` selected a whole package
// and every package that depends on it, so one edited file ran its package's 100-odd test files, and the console and
// extension API pulled in nearly everything. Over the last 200 commits on dev that came to a median of 54 test files;
// following the imports from the changed files brings the median to 12.
//
//   node scripts/affected.ts --list                 what each changed path reaches, and why (this selection by default)
//   node scripts/affected.ts --list --packages      the package rule instead
//
// The graph is read from source text: relative imports (with `.ts`, `.tsx` or `/index.ts`), `new URL("./x.ts",
// import.meta.url)` (how a test names the child it spawns) and `@pivot/<package>[/<subpath>]` through each package's
// `exports`. A path it cannot place falls back to the package rule in `affected.ts` (a file nothing imports still runs
// its package's tests, never nothing), and a path no package owns still selects everything.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, posix, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// Nothing here imports `affected.ts`: it imports this file, and the package rule it falls back to arrives as `rule`
// (a cycle between the two left affected.ts's top-level await unsettled).
export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
export const ALL = "all" as const;
export type Packages = ReadonlySet<string> | typeof ALL;

export interface Workspace {
  readonly dir: string;
  readonly name: string;
  readonly deps: readonly string[];
}
const AREAS = ["packages", "extensions", "scripts"];
const SOURCE = /\.(ts|tsx|mjs)$/;

/** Every source file the graph reads: the workspaces' own directories and the repository's scripts. */
export function sourceFiles(root = ROOT): readonly string[] {
  const out: string[] = [];
  const walk = (relative: string): void => {
    for (const entry of readdirSync(join(root, relative), { withFileTypes: true })) {
      if (entry.name === "node_modules" || entry.name === "dist" || entry.name.startsWith(".")) continue;
      const path = posix.join(relative, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (SOURCE.test(entry.name)) out.push(path);
    }
  };
  for (const area of AREAS) if (existsSync(join(root, area))) walk(area);
  return out.sort();
}

/** `@pivot/<name>` and its subpaths, as the file each `exports` entry names. */
export function packageExports(root: string, all: readonly Workspace[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const workspace of all) {
    const file = join(root, workspace.dir, "package.json");
    if (!existsSync(file)) continue;
    const pkg = JSON.parse(readFileSync(file, "utf8")) as { main?: string; exports?: unknown };
    const raw = pkg.exports ?? { ".": pkg.main ?? "./src/index.ts" };
    const entries = (typeof raw === "string" ? { ".": raw } : raw) as Record<string, unknown>;
    for (const [subpath, target] of Object.entries(entries)) {
      const named = typeof target === "string" ? target : ((target as Record<string, string>).import ?? (target as Record<string, string>).default);
      if (named === undefined) continue;
      // `exports` subpaths are written "./x"; a specifier is "@pivot/pkg/x", so the dot goes.
      out.set(`${workspace.name}${subpath === "." ? "" : subpath.replace(/^\./, "")}`, posix.normalize(posix.join(workspace.dir, named)));
    }
  }
  return out;
}

const EDGE = /(?:from\s+|import\(\s*|import\s+|new URL\(\s*)["']([^"']+)["']/g;

/** The file a specifier names, or undefined for a package, a Node builtin or a file outside the tree. */
export function resolveSpecifier(from: string, specifier: string, root: string, exports: Map<string, string>): string | undefined {
  const existing = (path: string): boolean => existsSync(join(root, path)) && statSync(join(root, path)).isFile();
  if (specifier.startsWith(".")) {
    const base = posix.normalize(posix.join(posix.dirname(from), specifier));
    for (const candidate of [base, `${base}.ts`, `${base}.tsx`, `${base}/index.ts`]) if (existing(candidate)) return candidate;
    return undefined;
  }
  const match = /^(@pivot\/[^/]+)(\/.*)?$/.exec(specifier);
  if (match === null) return undefined;
  const resolved = exports.get(`${match[1]}${match[2] ?? ""}`);
  return resolved !== undefined && existing(resolved) ? resolved : undefined;
}

/** Each file's importers: who must be checked again when it changes. */
export function importers(files: readonly string[], root: string, exports: Map<string, string>): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  for (const file of files) {
    const text = readFileSync(join(root, file), "utf8");
    for (const match of text.matchAll(EDGE)) {
      const target = resolveSpecifier(file, match[1]!, root, exports);
      if (target === undefined) continue;
      const set = out.get(target) ?? new Set<string>();
      set.add(file);
      out.set(target, set);
    }
  }
  return out;
}

/** `start` and every file that imports it, directly or through another. */
export function reachableFrom(start: string, reverse: Map<string, Set<string>>): Set<string> {
  const seen = new Set([start]);
  const stack = [start];
  for (let file = stack.pop(); file !== undefined; file = stack.pop()) {
    for (const importer of reverse.get(file) ?? []) {
      if (seen.has(importer)) continue;
      seen.add(importer);
      stack.push(importer);
    }
  }
  return seen;
}

export interface FileSelection {
  /** The unit test files to run. */
  readonly files: readonly string[];
  /** One line per changed path: what it selected, or why it fell back to the package rule. */
  readonly why: readonly string[];
  /** Changed paths that selected everything. */
  readonly all: readonly string[];
}

/**
 * The unit test files a change reaches, from the imports. A changed source file runs the tests that reach it; a changed
 * test file runs itself; a path the graph cannot place falls back to the package rule, and a path no package owns (the
 * root manifest, the lock) selects everything.
 */
export interface Rule {
  /** The packages a path belongs to, `ALL` when no package owns it. */
  readonly classify: (path: string) => Packages;
  /** What the package rule selects for one path. */
  readonly fallback: (path: string) => readonly string[];
  /** Whether a path can have changed the Ticket period, so the crash and Recovery tests run. */
  readonly period: (path: string) => boolean;
  readonly areas: readonly { readonly dir: string; readonly files: readonly string[] }[];
  readonly workspaces: readonly Workspace[];
  /** The crash and Recovery tests' directory, which the period rule gates. */
  readonly recoveryArea: string;
}

export function selectFiles(paths: readonly string[], rule: Rule, root: string): FileSelection {
  const unitFiles = new Set(rule.areas.flatMap((area) => area.files));
  const sources = new Set(sourceFiles(root));
  const reverse = importers([...sources], root, packageExports(root, rule.workspaces));
  const selected = new Set<string>();
  const why: string[] = [];
  const everything: string[] = [];
  for (const path of paths) {
    const packages = rule.classify(path);
    if (packages === ALL) {
      for (const file of unitFiles) selected.add(file);
      everything.push(path);
      why.push(`${path}: every unit test (a path no package owns)`);
      continue;
    }
    if (packages.size === 0) {
      why.push(`${path}: no unit test (no test can see it)`);
      continue;
    }
    if (sources.has(path)) {
      const reached = [...reachableFrom(path, reverse)].filter((file) => unitFiles.has(file));
      if (reached.length > 0 || unitFiles.has(path)) {
        for (const file of reached) selected.add(file);
        if (unitFiles.has(path)) selected.add(path);
        why.push(`${path}: ${reached.length} test file(s) through its imports`);
        continue;
      }
    }
    // A file nothing imports (a fixture, a prompt read at runtime, a file outside the graph) runs its package's tests,
    // which is what the package rule selected before the graph existed.
    const fallback = rule.fallback(path);
    for (const file of fallback) selected.add(file);
    why.push(`${path}: ${fallback.length} test file(s) of its package (the graph does not reach it)`);
  }
  // The crash and Recovery layer costs most of core's time; `affected.ts` runs it only when the period can have changed.
  // A path no package owns (the root manifest, the lock) can reach the period too, so it keeps the Recovery layer.
  const crash = everything.length > 0 || paths.some((path) => rule.period(path));
  const kept = [...selected].filter((file) => crash || !file.startsWith(rule.recoveryArea));
  return { files: kept.sort(), why, all: everything };
}
