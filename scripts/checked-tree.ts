#!/usr/bin/env node
// Lets a hook skip a check that already passed on exactly what it is about to commit or push. Sessions ran
// `check:changed`, then committed, and the pre-commit hook ran the static checks on the same tree again; a `check:dev`
// (a superset of `check:changed`) then re-ran `check:changed` because the rules ask for it, and the pre-push hook ran
// the static checks and the reached unit tests a third time, each waiting in the machine's one test slot.
//
//   node scripts/checked-tree.ts "<shell command>" [<argument>…]        run it; on a pass, record tree and coverage
//   node scripts/checked-tree.ts --all "<shell command>" [<argument>…]  the same, for a run that selects nothing
//   node scripts/checked-tree.ts --fresh                               exit 0 when HEAD and the staged tree are recorded
//   node scripts/checked-tree.ts --passed <tip> <sha>                  exit 0 when the recorded pass covers a push of
//   node scripts/checked-tree.ts --passed <tip> all                     <tip>'s tree whose base is that commit (`all`:
//                                                                      no base known, so every unit test runs)
//
// A record holds the tree of the working tree, untracked files included, and what the run covered: `all` for a full
// `check`, `base:<sha>` for a run given `--base` (the commit that ref named around the run), `head` for one without it
// (its selection is the diff against HEAD, which is all the pre-commit hook needs). A push's tests are selected from a
// diff to the pushed commit, so a `base:` record covers one only when it was made on that same commit: a run made
// before the commit never saw what was still staged as committed change. Nothing is recorded for a failing run, one
// during which the working tree, HEAD or the base ref moved, one whose base does not resolve, or one given anything that
// narrows what it tests (`--list`, which runs no test at all, a runner flag, anything after `--`). The record lives in
// the worktree's git dir, so each worktree has its own.
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const RECORD = "pivot-checked-tree";
const COVERS_ALL = "all";
const COVERS_HEAD = "head";
// What a run may be given without narrowing what it tests: `--base` (another selection), `--dev` and `--with-console`
// (more, in the e2e layer), and `--packages` (the package rule, at least as wide as the file rule). Anything else is a
// runner flag or `--list` and tests less than the push would.
const WIDENING = new Set(["--base", "--dev", "--with-console", "--packages"]);

/** What a recorded run checked: `all`, `head`, or `base:<commit>`. */
interface Record {
  readonly head: string;
  readonly tree: string;
  readonly covers: string;
}

function git(args: readonly string[], env: NodeJS.ProcessEnv = process.env): string {
  const result = spawnSync("git", args, { encoding: "utf8", env });
  if (result.status !== 0) throw new Error(`checked-tree: git ${args.join(" ")} failed: ${result.stderr.trim()}`);
  return result.stdout.trim();
}

function gitPath(name: string): string {
  return git(["rev-parse", "--path-format=absolute", "--git-path", name]);
}

function head(): string {
  const result = spawnSync("git", ["rev-parse", "--verify", "--quiet", "HEAD"], { encoding: "utf8" });
  return result.status === 0 ? result.stdout.trim() : "none";
}

/** A ref as the commit it names now, or undefined: an unresolved base records nothing, since nothing read it. */
function commitOf(ref: string): string | undefined {
  const result = spawnSync("git", ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`], { encoding: "utf8" });
  const sha = result.stdout?.trim() ?? "";
  return result.status === 0 && sha !== "" ? sha : undefined;
}

/** One argument as a shell word of its own: the runner hands each over separately, and a value may hold a space. */
function quote(value: string): string {
  return `'${value.replaceAll("'", `'\\''`)}'`;
}

// The working tree as a tree object, built in a copy of the index so the real one is untouched.
function workingTree(): string {
  const dir = mkdtempSync(join(tmpdir(), "pivot-checked-tree-"));
  try {
    const index = join(dir, "index");
    const real = gitPath("index");
    if (existsSync(real)) {
      copyFileSync(real, index);
      // Git re-reads an entry as new as the index file (racily clean) instead of trusting its stat. A copy dated now
      // would make a same-second, same-size edit look clean and the record would name content the run never saw.
      const { atime, mtime } = statSync(real);
      utimesSync(index, atime, mtime);
    }
    const env = { ...process.env, GIT_INDEX_FILE: index };
    git(["add", "--all"], env);
    return git(["write-tree"], env);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function read(): Record | undefined {
  const file = gitPath(RECORD);
  if (!existsSync(file)) return undefined;
  try {
    const parsed: unknown = JSON.parse(readFileSync(file, "utf8"));
    if (typeof parsed !== "object" || parsed === null) return undefined;
    const { head: recordedHead, tree, covers } = parsed as Partial<Record>;
    return typeof recordedHead === "string" && typeof tree === "string" && typeof covers === "string" ? { head: recordedHead, tree, covers } : undefined;
  } catch {
    return undefined; // A record an older version wrote says nothing this one can trust.
  }
}

/**
 * What a run of these arguments covers, read the way `scripts/affected.ts` reads them: the command is the script's own
 * and the rest is what a caller appended. `undefined` when the run is not a pass over the selection a push would make.
 */
function coverageOf(args: readonly string[], all: boolean): string | undefined {
  const words = args.flatMap((arg) => arg.split(/\s+/)).filter((word) => word !== "");
  // A bare `--` forwards the words after it to the test runner, which can select a subset of the selection.
  if (words.some((word) => word === "--" || (word.startsWith("--") && !WIDENING.has(word)))) return undefined;
  if (all) return COVERS_ALL;
  const at = words.indexOf("--base");
  if (at < 0) return COVERS_HEAD;
  const commit = commitOf(words[at + 1] ?? "");
  return commit === undefined ? undefined : `base:${commit}`;
}

/**
 * Whether a recorded pass covers a push of `tip`'s tree with tests selected against `target`: a full `check` covers any
 * selection, a `base:<commit>` pass covers only that same commit and only when it was made on the commit being pushed,
 * and `head` (a run selected by the diff against its own HEAD) covers a push's selection never. `all` as the target is
 * the push hook's no-base case, where every unit test runs, so only a full `check` covers it.
 */
function passed(tip: string, target: string): boolean {
  const record = read();
  const commit = record === undefined ? undefined : commitOf(tip);
  if (record === undefined || commit === undefined) return false;
  if (record.tree !== git(["rev-parse", `${commit}^{tree}`])) return false;
  if (record.covers === COVERS_ALL) return true;
  if (target === COVERS_ALL) return false;
  return record.covers === `base:${target}` && record.head === commit;
}

function fresh(): boolean {
  const record = read();
  const staged = record === undefined ? undefined : `${head()} ${git(["write-tree"])}`;
  return record !== undefined && staged === `${record.head} ${record.tree}`;
}

function main(): number {
  const usage = 'usage: node scripts/checked-tree.ts ["--all"] "<shell command>" [<argument>…] | --fresh | --passed <tip> <sha|all>';
  const args = process.argv.slice(2);
  const all = args[0] === "--all";
  const rest = all ? args.slice(1) : args;
  if (rest[0] === "--fresh") {
    const isFresh = fresh();
    if (isFresh) console.error("checked-tree: the last passing check saw exactly this tree; not running the checks again");
    return isFresh ? 0 : 1;
  }
  if (rest[0] === "--passed") {
    const [, tip, target] = rest;
    if (tip === undefined || target === undefined) {
      console.error(usage);
      return 2;
    }
    const isPassed = passed(tip, target);
    if (isPassed) console.error("checked-tree: the last passing check covered this tree against this base; not running the checks again");
    return isPassed ? 0 : 1;
  }
  const [command = "", ...appended] = rest;
  if (command.trim() === "") {
    console.error(usage);
    return 2;
  }
  const headBefore = head();
  const before = workingTree();
  const coverage = coverageOf(rest, all);
  const status = spawnSync([command, ...appended.map(quote)].join(" "), { shell: true, stdio: "inherit" }).status ?? 1;
  // Read again after the run: a base ref that moved during it, or a tree or HEAD that did, means the record would name
  // a selection or content the run never checked. A static check takes minutes, so this window is real.
  if (status === 0 && coverage !== undefined && coverageOf(rest, all) === coverage && head() === headBefore && workingTree() === before) {
    const record: Record = { head: headBefore, tree: before, covers: coverage };
    writeFileSync(gitPath(RECORD), `${JSON.stringify(record)}\n`);
  }
  return status;
}

if (process.argv[1] !== undefined && existsSync(process.argv[1]) && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main();
}
