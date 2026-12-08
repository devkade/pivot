#!/usr/bin/env node
// A new worktree that is ready to check in about ten seconds. pnpm keeps one content-addressed store per user and links
// every installed package out of it, so an install in a second worktree writes only that tree's own `node_modules`
// entries and adds the packages to nothing: no neighbour's node_modules to copy, and no second full install. The store
// is shared, so there is no lock to compare first either, and `--prefer-offline` keeps a warm store off the network
// while a cold one still fetches what it lacks.
//
//   pnpm run worktree -- <path> <branch> [--base <ref>]     default base origin/dev (fetched first)
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/** The one install a worktree needs: the checkout's own lock, resolved from the store when it already has the packages. */
export const INSTALL_ARGS = ["install", "--frozen-lockfile", "--prefer-offline"] as const;

function run(command: string, args: readonly string[], cwd: string): void {
  const result = spawnSync(command, args, { cwd, stdio: "inherit" });
  if (result.status !== 0) throw new Error(`worktree: ${command} ${args.join(" ")} failed (exit ${result.status ?? "signal"})`);
}

/** `<path> <branch> [--base <ref>]`, the flag anywhere; undefined when one is missing. */
export function parseArgs(argv: readonly string[]): { readonly path: string; readonly branch: string; readonly base: string } | undefined {
  // pnpm hands a script the `--` a caller wrote (`pnpm run worktree -- <path> <branch>`) where npm dropped it, and this
  // script has no flag that could take it as a value, so a leading separator only ever means "here come the arguments".
  const [separator, ...rest0] = argv;
  const args = separator === "--" ? rest0 : argv;
  const baseAt = args.indexOf("--base");
  const base = baseAt >= 0 ? args[baseAt + 1] : "origin/dev";
  const rest = baseAt < 0 ? args : args.filter((_, i) => i !== baseAt && i !== baseAt + 1);
  const [path, branch] = rest;
  if (rest.length !== 2 || rest.some((arg) => arg.startsWith("-")) || path === undefined || branch === undefined || base === undefined) return undefined;
  return { path, branch, base };
}

function main(argv: readonly string[]): number {
  const parsed = parseArgs(argv);
  if (parsed === undefined) {
    console.error("usage: pnpm run worktree -- <path> <branch> [--base <ref>]");
    return 2;
  }
  const { path, branch, base } = parsed;
  const target = resolve(process.env.INIT_CWD ?? process.cwd(), path);
  // A base on a remote (origin/dev) is fetched first; a local branch or a tag is used as it is.
  const remotes = spawnSync("git", ["remote"], { cwd: ROOT, encoding: "utf8" }).stdout.split("\n");
  const remote = remotes.find((name) => name !== "" && base.startsWith(`${name}/`));
  if (remote !== undefined) run("git", ["fetch", "--quiet", remote], ROOT);
  run("git", ["worktree", "add", "-b", branch, target, base], ROOT);
  const started = Date.now();
  run("pnpm", INSTALL_ARGS, target);
  console.error(`worktree: installed from the store in ${((Date.now() - started) / 1000).toFixed(1)} s`);
  return 0;
}

if (process.argv[1] !== undefined && existsSync(process.argv[1]) && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}
