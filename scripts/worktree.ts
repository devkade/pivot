#!/usr/bin/env node
// A new worktree that is ready to check in seconds. `npm ci` in each worktree took about 100 s and wrote a full copy
// of node_modules; when the worktree's package-lock.json matches this checkout's, a copy-on-write clone of this
// checkout's node_modules directories (APFS clonefile on macOS, reflink where the file system has it) is the same
// install for about 5 s and almost no disk. Workspace links in node_modules are relative, so the clone resolves
// `@pivot/*` to the new worktree, not to this checkout. When the locks differ, it runs `npm ci` instead.
//
//   npm run worktree -- <path> <branch> [--base <ref>]     default base origin/dev (fetched first)
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync, utimesSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/** The node_modules directories an install made: the root one and each workspace's own, relative to `root`. */
export function nodeModulesDirs(root: string): readonly string[] {
  const rootPackage = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as { workspaces?: readonly string[] };
  const dirs = (rootPackage.workspaces ?? []).flatMap((pattern) => {
    if (!pattern.endsWith("/*")) return [pattern];
    const base = pattern.slice(0, -2);
    if (!existsSync(join(root, base))) return [];
    return readdirSync(join(root, base), { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => `${base}/${entry.name}`);
  });
  return ["node_modules", ...dirs.sort().map((dir) => `${dir}/node_modules`)].filter((dir) => existsSync(join(root, dir)));
}

/** Whether the two checkouts install the same tree: byte-equal package-lock.json files. */
export function sameLock(a: string, b: string): boolean {
  const lock = (root: string): string | undefined => (existsSync(join(root, "package-lock.json")) ? readFileSync(join(root, "package-lock.json"), "utf8") : undefined);
  const left = lock(a);
  return left !== undefined && left === lock(b);
}

/**
 * Whether `root`'s node_modules is a finished install of its lock: npm writes node_modules/.package-lock.json at the end
 * of an install, so it is missing after a failed or partial one and older than package-lock.json after a lock change
 * that was not installed. The same test npm uses before it trusts that file, at the precision the file system keeps: npm
 * rounds to whole seconds, which reads a lock written in the same second as the install's end as installed.
 */
export function installCurrent(root: string): boolean {
  const hidden = join(root, "node_modules", ".package-lock.json");
  const lock = join(root, "package-lock.json");
  if (!existsSync(hidden) || !existsSync(lock)) return false;
  return statSync(hidden).mtimeMs >= statSync(lock).mtimeMs;
}

/** The copy-on-write clone command for this platform; a plain copy where the file system cannot clone. */
export function cloneArgs(platform: NodeJS.Platform, from: string, to: string): readonly string[] {
  return platform === "darwin" ? ["-cR", from, to] : ["-R", "--reflink=auto", from, to];
}

/** Clones every node_modules directory of `from` whose package directory exists in `to`; returns what it cloned. */
export function cloneNodeModules(from: string, to: string, platform: NodeJS.Platform = process.platform): readonly string[] {
  const dirs = nodeModulesDirs(from).filter((dir) => existsSync(join(to, dirname(dir))) && !existsSync(join(to, dir)));
  for (const dir of dirs) run("cp", cloneArgs(platform, join(from, dir), join(to, dir)), from);
  return dirs;
}

function run(command: string, args: readonly string[], cwd: string): void {
  const result = spawnSync(command, args, { cwd, stdio: "inherit" });
  if (result.status !== 0) throw new Error(`worktree: ${command} ${args.join(" ")} failed (exit ${result.status ?? "signal"})`);
}

/** `<path> <branch> [--base <ref>]`, the flag anywhere; undefined when one is missing. */
export function parseArgs(argv: readonly string[]): { readonly path: string; readonly branch: string; readonly base: string } | undefined {
  const baseAt = argv.indexOf("--base");
  const base = baseAt >= 0 ? argv[baseAt + 1] : "origin/dev";
  const rest = baseAt < 0 ? argv : argv.filter((_, i) => i !== baseAt && i !== baseAt + 1);
  const [path, branch] = rest;
  if (rest.length !== 2 || rest.some((arg) => arg.startsWith("-")) || path === undefined || branch === undefined || base === undefined) return undefined;
  return { path, branch, base };
}

function main(argv: readonly string[]): number {
  const parsed = parseArgs(argv);
  if (parsed === undefined) {
    console.error("usage: npm run worktree -- <path> <branch> [--base <ref>]");
    return 2;
  }
  const { path, branch, base } = parsed;
  const target = resolve(process.env.INIT_CWD ?? process.cwd(), path);
  // A base on a remote (origin/dev) is fetched first; a local branch or a tag is used as it is.
  const remotes = spawnSync("git", ["remote"], { cwd: ROOT, encoding: "utf8" }).stdout.split("\n");
  const remote = remotes.find((name) => name !== "" && base.startsWith(`${name}/`));
  if (remote !== undefined) run("git", ["fetch", "--quiet", remote], ROOT);
  run("git", ["worktree", "add", "-b", branch, target, base], ROOT);
  if (!sameLock(ROOT, target) || !installCurrent(ROOT)) {
    console.error("worktree: package-lock.json differs from this checkout's, or this checkout's install is missing or older than its lock; running npm ci");
    run("npm", ["ci"], target);
    return 0;
  }
  const started = Date.now();
  const cloned = cloneNodeModules(ROOT, target);
  // The clone installs the same lock, so it is as current as the source; dated now, a worktree made from this one
  // passes installCurrent too, although its package-lock.json was checked out after the source's install.
  const hidden = join(target, "node_modules", ".package-lock.json");
  if (existsSync(hidden)) utimesSync(hidden, new Date(), new Date());
  console.error(`worktree: cloned ${cloned.join(", ")} from ${ROOT} in ${((Date.now() - started) / 1000).toFixed(1)} s`);
  return 0;
}

if (process.argv[1] !== undefined && existsSync(process.argv[1]) && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}
