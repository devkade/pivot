import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { isolatedGitEnv } from "./release-fixture.ts";

const SCRIPT = fileURLToPath(new URL("./checked-tree.ts", import.meta.url));

function repo(t: TestContext): { dir: string; git: (...args: string[]) => string; script: (...args: string[]) => number } {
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
  git("init", "-q");
  writeFileSync(join(dir, "a.txt"), "one\n");
  git("add", "a.txt");
  git("commit", "-q", "-m", "first");
  return { dir, git, script };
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
  const { dir, git, script } = repo(t);
  const base = git("rev-parse", "HEAD");
  writeFileSync(join(dir, "a.txt"), "two\n");
  git("add", "a.txt");
  git("commit", "-q", "-m", "second");
  assert.equal(script(`true --base ${base}`), 0);
  assert.equal(script("--fresh"), 0, "the commit holds exactly what the run checked");
  assert.equal(script("--passed", base), 0, "a push against that base runs this selection or less");
  assert.equal(script("--passed", git("rev-parse", "HEAD")), 1, "another base selects other tests");
  assert.equal(script("--passed", "all"), 1, "no base known runs every unit test");
  writeFileSync(join(dir, "b.txt"), "new\n");
  git("add", "b.txt");
  git("commit", "-q", "-m", "third");
  assert.equal(script("--passed", base), 1, "a tree the run never saw");
});

test("a full check records a pass that covers any base, and a selected run covers none of them", (t) => {
  const { git, script } = repo(t);
  assert.equal(script("--all", "true"), 0);
  assert.equal(script("--passed", "all"), 0);
  assert.equal(script("--passed", git("rev-parse", "HEAD")), 0);
  assert.equal(script("true"), 0);
  assert.equal(script("--passed", git("rev-parse", "HEAD")), 1, "selected by the diff against HEAD, not by a base");
  assert.equal(script("--passed", "all"), 1);
  assert.equal(script("--fresh"), 0, "the commit hook takes any pass on exactly this tree");
});

test("a pass made before the commit covers the commit hook, not a push of that commit", (t) => {
  const { dir, git, script } = repo(t);
  const base = git("rev-parse", "HEAD");
  writeFileSync(join(dir, "a.txt"), "two\n");
  git("add", "a.txt");
  assert.equal(script(`true --base ${base}`), 0);
  assert.equal(script("--fresh"), 0, "the staged tree is what the run checked");
  assert.equal(script("--passed", base), 1, "the run saw the change as staged, never as what the push diffs");
  git("commit", "-q", "-m", "second");
  assert.equal(script(`true --base ${base}`), 0);
  assert.equal(script("--passed", base), 0, "a run on the pushed commit selects what the push selects");
});
