import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { isolatedGitEnv } from "./release-fixture.ts";

const SCRIPT = fileURLToPath(new URL("./checked-tree.ts", import.meta.url));

interface Fixture {
  readonly dir: string;
  readonly git: (...args: string[]) => string;
  readonly script: (...args: string[]) => number;
  /** `--passed` for the current HEAD's tree, which is what the push hook asks about. */
  readonly passed: (target: string) => number;
}

function repo(t: TestContext): Fixture {
  const dir = mkdtempSync(join(tmpdir(), "pivot-checked-tree-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  // Inside a git hook, GIT_DIR and GIT_INDEX_FILE point at the outer repository; inheriting them commits into it.
  const env = isolatedGitEnv({ GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.invalid", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.invalid" });
  const git = (...args: string[]): string => {
    const result = spawnSync("git", args, { cwd: dir, env, encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
  const script = (...args: string[]): number => spawnSync(process.execPath, [SCRIPT, ...args], { cwd: dir, env, stdio: "ignore" }).status ?? -1;
  const passed = (target: string): number => script("--passed", git("rev-parse", "HEAD"), target);
  git("init", "-q");
  writeFileSync(join(dir, "a.txt"), "one\n");
  git("add", "a.txt");
  git("commit", "-q", "-m", "first");
  return { dir, git, passed, script };
}

test("a passing run makes the commit of everything it checked fresh, and nothing else", (t) => {
  const { dir, git, script } = repo(t);
  // The same size as "one\n", usually in the same second: the case the test below pins.
  writeFileSync(join(dir, "a.txt"), "two\n");
  writeFileSync(join(dir, "new.txt"), "new\n");
  assert.equal(script("true"), 0);
  git("add", "a.txt");
  assert.equal(script("--fresh"), 1, "the untracked file the run checked is not staged");
  git("add", "new.txt");
  assert.equal(script("--fresh"), 0);
  writeFileSync(join(dir, "a.txt"), "three\n");
  git("add", "a.txt");
  assert.equal(script("--fresh"), 1, "staged content the run never saw");
});

// Git re-reads a file whose stat matches its index entry only when the entry is as new as the index file (racily
// clean). Pinning the file's and the index's mtime to one second, and ignoring ctime, makes the same-size edit below
// visible only through that check, every time instead of in the rare run that lands in one second.
test("a same-size edit whose stat matches the index is still what the run records", (t) => {
  const { dir, git, script } = repo(t);
  git("config", "core.trustctime", "false");
  const then = new Date(Date.now() - 60_000);
  utimesSync(join(dir, "a.txt"), then, then);
  git("add", "a.txt");
  writeFileSync(join(dir, "a.txt"), "two\n");
  utimesSync(join(dir, "a.txt"), then, then);
  utimesSync(join(dir, ".git", "index"), then, then);
  assert.equal(script("true"), 0);
  assert.equal(script("--fresh"), 1, "the index still holds one, so the checked tree is not staged");
  git("add", "a.txt");
  assert.equal(script("--fresh"), 0, "the run recorded two, the content it checked");
});

test("a commit on another HEAD is not fresh", (t) => {
  const { dir, git, script } = repo(t);
  writeFileSync(join(dir, "a.txt"), "two\n");
  assert.equal(script("true"), 0);
  git("commit", "-q", "--allow-empty", "-m", "moved");
  git("add", "a.txt");
  assert.equal(script("--fresh"), 1);
});

test("a failing run, a run whose base does not resolve, and a run that edits the tree record nothing", (t) => {
  const { dir, git, script } = repo(t);
  writeFileSync(join(dir, "a.txt"), "two\n");
  git("add", "a.txt");
  assert.equal(script("exit 3"), 3, "the run's exit code is the script's");
  assert.equal(script("--fresh"), 1);
  assert.equal(script("true --base origin/dev"), 0);
  assert.equal(script("--fresh"), 1, "a base the checkout does not have says nothing about the selection");
  assert.equal(script("echo two > b.txt; rm b.txt; echo two > a.txt; touch c.txt"), 0);
  git("add", "--all");
  assert.equal(script("--fresh"), 1);
});

test("a run given a base records that commit, and covers a push against that commit only", (t) => {
  const { dir, git, passed, script } = repo(t);
  const base = git("rev-parse", "HEAD");
  writeFileSync(join(dir, "a.txt"), "two\n");
  git("add", "a.txt");
  git("commit", "-q", "-m", "second");
  assert.equal(script(`true --base ${base}`), 0);
  assert.equal(script("--fresh"), 0, "the commit holds exactly what the run checked");
  assert.equal(passed(base), 0, "a push against that base runs this selection or less");
  assert.equal(passed(git("rev-parse", "HEAD")), 1, "another base selects other tests");
  assert.equal(passed("all"), 1, "no base known runs every unit test");
  writeFileSync(join(dir, "b.txt"), "new\n");
  git("add", "b.txt");
  git("commit", "-q", "-m", "third");
  assert.equal(passed(base), 1, "a tree the run never saw");
});

test("a full check records a pass for the tree whatever the base and whether one is known", (t) => {
  const { dir, git, passed, script } = repo(t);
  assert.equal(script("--all", "true"), 0);
  assert.equal(passed("all"), 0);
  assert.equal(passed(git("rev-parse", "HEAD")), 0);
  assert.equal(script("true"), 0);
  assert.equal(passed(git("rev-parse", "HEAD")), 1, "selected by the diff against HEAD, not by a base");
  assert.equal(passed("all"), 1);
  assert.equal(script("--fresh"), 0, "the commit hook takes any pass on exactly this tree");
  // The full run selected nothing and tested everything, so another commit of the same bytes is covered too.
  assert.equal(script("--all", "true"), 0);
  git("commit", "-q", "--allow-empty", "-m", "same tree");
  assert.equal(passed("all"), 0);
  // The push hook refuses a working tree that is not the pushed commit before it asks, so a commit is what changes it.
  writeFileSync(join(dir, "a.txt"), "two\n");
  git("add", "a.txt");
  git("commit", "-q", "-m", "other bytes");
  assert.equal(passed("all"), 1, "bytes the run never saw");
});

test("a pass made before the commit covers the commit hook, not a push of that commit", (t) => {
  const { dir, git, passed, script } = repo(t);
  const base = git("rev-parse", "HEAD");
  writeFileSync(join(dir, "a.txt"), "two\n");
  git("add", "a.txt");
  assert.equal(script(`true --base ${base}`), 0);
  assert.equal(script("--fresh"), 0, "the staged tree is what the run checked");
  assert.equal(passed(base), 1, "the run saw the change as staged, never as what the push diffs");
  git("commit", "-q", "-m", "second");
  assert.equal(script(`true --base ${base}`), 0);
  assert.equal(passed(base), 0, "a run on the pushed commit selects what the push selects");
});

test("a run that tests less than the push would records nothing", (t) => {
  const { git, passed, script } = repo(t);
  const base = git("rev-parse", "HEAD");
  assert.equal(script(`true --base ${base} --list`), 0, "--list prints the selection and runs no test");
  assert.equal(script("--fresh"), 1);
  assert.equal(script(`true --base ${base} -- --test-name-pattern a-test`), 0, "runner flags select a subset");
  assert.equal(script("--fresh"), 1);
  assert.equal(script(`true --base ${base} --test-shard=1/2`), 0, "a shard is a subset");
  assert.equal(script("--fresh"), 1);
  assert.equal(script("--all", "true", "--test-shard=1/2"), 0, "nor is a shard of a full check");
  assert.equal(script("--fresh"), 1);
  assert.equal(script(`true --base ${base} --dev --with-console --packages`), 0, "these widen the run");
  assert.equal(passed(base), 0);
});

test("a run during which HEAD moves records nothing", (t) => {
  const { git, script } = repo(t);
  const base = git("rev-parse", "HEAD");
  const record = git("rev-parse", "--path-format=absolute", "--git-path", "pivot-checked-tree");
  // A commit on the same tree: only the HEAD the run started on can tell it apart from the run it recorded.
  assert.equal(script(`git update-ref HEAD $(git commit-tree $(git rev-parse 'HEAD^{tree}') -m moved); true --base ${base}`), 0);
  assert.equal(existsSync(record), false, "the run's HEAD was not the one it would have recorded");
});
