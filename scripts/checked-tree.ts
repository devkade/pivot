#!/usr/bin/env node
// Lets a hook skip a check that already passed on exactly what it is about to commit or push. Sessions ran
// `check:changed`, then committed, and the pre-commit hook ran the static checks on the same tree again; a `check:dev`
// (a superset of `check:changed`) then re-ran `check:changed` because the rules ask for it, and the pre-push hook ran
// the static checks and the reached unit tests a third time, each waiting in the machine's one test slot.
//
//   node scripts/checked-tree.ts "<shell command>"      run it; on a pass, record the tree it saw and what it covered
//   node scripts/checked-tree.ts --fresh               exit 0 when HEAD and the staged tree are the recorded ones
//   node scripts/checked-tree.ts --passed <sha>        exit 0 when the recorded pass covers a push of HEAD's tree whose
//   node scripts/checked-tree.ts --passed all            base is that commit (`all`: no base known, every unit test)
//   node scripts/checked-tree.ts --all "<command>"     record it as covering every unit test (a full `check`)
//
// A record holds the tree of the working tree, untracked files included, and the run's coverage: `all` for a full
// `check`, `base:<sha>` for a run given `--base` (the commit that ref named when the run started), `head` for one
// without it (its selection is the diff against HEAD, which is all the pre-commit hook needs). A push's tests are
// selected from a diff to the pushed commit, so a `base:` record covers one only when it was made on that same commit:
// a run made before the commit never saw what was still staged as committed change. Nothing is recorded for a failing
// run, a run during which the working tree or HEAD moved, or one whose base does not resolve. The record lives in the
// worktree's git dir, so each worktree has its own.
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const RECORD = "pivot-checked-tree";
const ALL = "all";
const HEAD = "head";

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

/** The base a command passes to `scripts/affected.ts`, spelled either way. */
function baseOf(command: string): string | undefined {
  return /(?:^|\s)--base(?:=|\s+)(\S+)/.exec(command)?.[1];
}

/**
 * What a run of this command covers, decided before it starts: a full `check` selects nothing and runs every test, a
 * run given `--base` covers the commit that ref names now, and one without a base is selected by the diff against HEAD.
 * An unresolvable base covers nothing, so no record is written for it.
 */
function coverageOf(command: string, all: boolean): string | undefined {
  if (all) return ALL;
  const base = baseOf(command);
  if (base === undefined) return HEAD;
  const commit = commitOf(base);
  return commit === undefined ? undefined : `base:${commit}`;
}

/**
 * Whether a recorded pass covers a push of HEAD's tree with tests selected against `target`: a full `check` covers any
 * selection, a `base:<commit>` pass covers only that same commit and only when it was made on the commit being pushed,
 * and `head` (a run selected by the diff against its own HEAD) covers a push's selection never. `all` as the target is
 * the push hook's no-base case, where every unit test runs, so only a full `check` covers it.
 */
function passed(target: string): boolean {
  const record = read();
  if (record === undefined || record.tree !== git(["rev-parse", "HEAD^{tree}"])) return false;
  if (record.covers === ALL) return true;
  if (target === ALL) return false;
  return record.covers === `base:${target}` && record.head === head();
}

function fresh(): boolean {
  const record = read();
  const staged = record === undefined ? undefined : `${head()} ${git(["write-tree"])}`;
  return record !== undefined && staged === `${record.head} ${record.tree}`;
}

function main(): number {
  const usage = 'usage: node scripts/checked-tree.ts "<shell command>" | --all "<shell command>" | --fresh | --passed <sha|all>';
  const args = process.argv.slice(2);
  const all = args[0] === "--all";
  const rest = all ? args.slice(1) : args;
  if (rest[0] === "--fresh") {
    const isFresh = fresh();
    if (isFresh) console.error("checked-tree: the last passing check saw exactly this tree; not running the checks again");
    return isFresh ? 0 : 1;
  }
  if (rest[0] === "--passed") {
    const target = rest[1];
    if (target === undefined) {
      console.error(usage);
      return 2;
    }
    const isPassed = passed(target);
    if (isPassed) console.error("checked-tree: the last passing check covered this tree against this base; not running the checks again");
    return isPassed ? 0 : 1;
  }
  const command = rest.join(" ");
  if (command.trim() === "") {
    console.error(usage);
    return 2;
  }
  const headBefore = head();
  const before = workingTree();
  // Read before the run: a base ref that moves during it would otherwise record a selection the run never made.
  const coverage = coverageOf(command, all);
  const code = spawnSync(command, { shell: true, stdio: "inherit" }).status ?? 1;
  // A run whose tree or HEAD moved under it checked something other than what it would record; it records nothing.
  if (code === 0 && coverage !== undefined && head() === headBefore && workingTree() === before) {
    const record: Record = { head: headBefore, tree: before, covers: coverage };
    writeFileSync(gitPath(RECORD), `${JSON.stringify(record)}\n`);
  }
  return code;
}

if (process.argv[1] !== undefined && existsSync(process.argv[1]) && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main();
}
