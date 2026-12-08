import { execFileSync, spawnSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, matchesGlob, posix, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { withoutRepository } from "./git-env.ts";
import { splitTestArgs, testRunnerArgs } from "./split-test-args.ts";

// Runs only the e2e suites a change can reach, so a session in the development loop does not pay for the whole suite
// (one full run keeps about 8 of 10 cores busy for ~36 s, and several sessions run it at once). A pull request in CI
// runs this selection too; a push to dev or main runs all of it.
// Paths under packages/e2e/test are followed through the tests' own imports; any other path goes through the ordered
// rules in e2e-affected.json, first match wins, and a path no rule names runs everything.

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const TEST_DIR = "packages/e2e/test";
export const ALL = "all" as const;

export interface Rule {
  readonly paths: readonly string[];
  readonly suites: typeof ALL | readonly string[];
  readonly reason: string;
}

export type Selection = typeof ALL | ReadonlySet<string>;

export function loadRules(root = repoRoot): Rule[] {
  return (JSON.parse(readFileSync(join(root, "scripts/e2e-affected.json"), "utf8")) as { rules: Rule[] }).rules;
}

function listTs(dir: string, root: string): string[] {
  return readdirSync(join(root, dir), { recursive: true, withFileTypes: false })
    .map(String)
    .filter((f) => f.endsWith(".ts"))
    .map((f) => posix.join(dir, f.split("\\").join("/")));
}

// Relative imports and `new URL("./x.ts", import.meta.url)` (how a test names the child process it spawns).
const EDGE = /(?:from\s+|import\(\s*|new URL\(\s*)["'](\.{1,2}\/[^"']+\.ts)["']/g;

// For every test file, the test files under packages/e2e/test that reach each file there.
export function testGraph(root = repoRoot): Map<string, Set<string>> {
  const files = listTs(TEST_DIR, root);
  const deps = new Map<string, string[]>();
  for (const file of files) {
    const text = readFileSync(join(root, file), "utf8");
    deps.set(file, [...text.matchAll(EDGE)].map((m) => posix.normalize(posix.join(posix.dirname(file), m[1]!))));
  }
  const reachedBy = new Map<string, Set<string>>();
  for (const test of files.filter((f) => f.endsWith(".test.ts"))) {
    const seen = new Set<string>();
    const stack = [test];
    while (stack.length > 0) {
      const file = stack.pop()!;
      if (seen.has(file)) continue;
      seen.add(file);
      stack.push(...(deps.get(file) ?? []));
    }
    for (const file of seen) reachedBy.set(file, (reachedBy.get(file) ?? new Set()).add(test));
  }
  return reachedBy;
}

export function suiteFiles(suite: string, root = repoRoot): string[] {
  const dir = posix.join(TEST_DIR, suite);
  return listTs(dir, root).filter((f) => f.endsWith(".test.ts"));
}

export interface Verdict {
  readonly path: string;
  readonly tests: typeof ALL | readonly string[];
  readonly why: string;
}

export function classify(path: string, rules: readonly Rule[], graph: Map<string, Set<string>>, root = repoRoot): Verdict {
  if (path.startsWith(`${TEST_DIR}/`)) {
    return { path, tests: [...(graph.get(path) ?? [])].sort(), why: "followed through the tests' imports" };
  }
  const rule = rules.find((r) => r.paths.some((glob) => matchesGlob(path, glob)));
  if (!rule) return { path, tests: ALL, why: "no rule names it" };
  if (rule.suites === ALL) return { path, tests: ALL, why: rule.reason };
  return { path, tests: rule.suites.flatMap((s) => suiteFiles(s, root)).sort(), why: rule.reason };
}

export function select(verdicts: readonly Verdict[]): Selection {
  const tests = new Set<string>();
  for (const v of verdicts) {
    if (v.tests === ALL) return ALL;
    for (const t of v.tests) tests.add(t);
  }
  return tests;
}

// The console suite drives the page in a real browser and is the heaviest and most load-sensitive e2e suite. A
// per-change run leaves it out unless asked (`--with-console` or PIVOT_E2E_CONSOLE=1) or unless the change edits the
// suite itself; the full run after merges (`pnpm run check`, `pnpm run test:e2e`, CI on a push) always includes it.
export const CONSOLE_SUITE = "console";

export function consoleWanted(args: readonly string[], env: NodeJS.ProcessEnv = process.env, changed: readonly string[] = []): boolean {
  const suite = `${posix.join(TEST_DIR, CONSOLE_SUITE)}/`;
  return args.includes("--with-console") || env.PIVOT_E2E_CONSOLE === "1" || changed.some((path) => path.startsWith(suite));
}

/** The test files to run: the selection, minus the console suite unless it is wanted, and how many were left out. */
export function filesToRun(selection: Selection, withConsole: boolean, root = repoRoot): { readonly files: readonly string[]; readonly skipped: number } {
  const all = selection === ALL ? listTs(TEST_DIR, root).filter((f) => f.endsWith(".test.ts")) : [...selection];
  const consoleDir = `${posix.join(TEST_DIR, CONSOLE_SUITE)}/`;
  const files = (withConsole ? all : all.filter((f) => !f.startsWith(consoleDir))).sort();
  return { files, skipped: all.length - files.length };
}

function git(args: string[]): string[] {
  return execFileSync("git", args, { cwd: repoRoot, encoding: "utf8" }).split("\n").filter(Boolean);
}

// Staged, unstaged and untracked files: what the next commit can carry. With a base, also what was committed since the
// merge base with it (`--base origin/dev` checks a whole branch).
export function changedPaths(base?: string): string[] {
  const paths = new Set([
    ...(base ? git(["diff", "--name-only", `${base}...HEAD`]) : []),
    ...git(["diff", "--name-only", "HEAD"]),
    ...git(["ls-files", "--others", "--exclude-standard"]),
  ]);
  return [...paths].sort();
}

function main(all: readonly string[]): number {
  const { args: argv, passthrough } = splitTestArgs(all);
  const listOnly = argv.includes("--list");
  const baseAt = argv.indexOf("--base");
  const base = baseAt >= 0 ? argv[baseAt + 1]! : undefined;
  const since = base ? `since ${base}` : "in the working tree";
  const rules = loadRules();
  const graph = testGraph();
  const changed = changedPaths(base);
  const verdicts = changed.map((p) => classify(p, rules, graph));
  for (const v of verdicts) {
    if (!listOnly && v.tests !== ALL && v.tests.length === 0) continue;
    const what = v.tests === ALL ? "ALL" : v.tests.length === 0 ? "none" : v.tests.map((t) => relative(TEST_DIR, t)).join(" ");
    console.log(`${v.path}: ${what} (${v.why})`);
  }
  const selection = select(verdicts);
  const { files, skipped } = filesToRun(selection, consoleWanted(argv, process.env, changed));
  if (skipped > 0) console.log(`e2e-affected: ${skipped} console browser test file(s) left out; --with-console or PIVOT_E2E_CONSOLE=1 runs them`);
  if (files.length === 0) {
    console.log(`e2e-affected: no e2e suite to run from ${verdicts.length} changed path(s) ${since}`);
    return 0;
  }
  console.log(`e2e-affected: ${selection === ALL ? "all suites" : "the reached suites"}, ${files.length} test file(s) ${since}`);
  if (listOnly) return 0;
  const env = withoutRepository({
    ...process.env,
    PIVOT_KILL_SET: process.env.PIVOT_KILL_SET ?? "merge",
    NODE_COMPILE_CACHE: process.env.NODE_COMPILE_CACHE ?? join(tmpdir(), "pivot-node-compile-cache"),
  });
  return spawnSync(process.execPath, ["--test", ...testRunnerArgs(passthrough), ...files], { cwd: repoRoot, env, stdio: "inherit" }).status ?? 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exit(main(process.argv.slice(2)));
