import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { isolatedGitEnv } from "./release-fixture.ts";

const SCRIPT = fileURLToPath(new URL("./checked-tree.ts", import.meta.url));

function repo(t: TestContext): { dir: string; git: (...args: string[]) => void; script: (...args: string[]) => number } {
  const dir = mkdtempSync(join(tmpdir(), "pivot-checked-tree-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  // Inside a git hook, GIT_DIR and GIT_INDEX_FILE point at the outer repository; inheriting them commits into it.
  const env = isolatedGitEnv({ GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.invalid", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.invalid" });
  const git = (...args: string[]): void => {
    const result = spawnSync("git", args, { cwd: dir, env, encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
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
  // A different size from "one\n": git trusts a same-size, same-second edit's cached stat and misses it.
  writeFileSync(join(dir, "a.txt"), "updated\n");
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
  writeFileSync(join(dir, "a.txt"), "updated\n");
  assert.equal(script("true"), 0);
  git("commit", "-q", "--allow-empty", "-m", "moved");
  git("add", "a.txt");
  assert.equal(script("--fresh"), 1);
});

test("a failing run, a run with --base, and a run that edits the tree record nothing", (t) => {
  const { dir, git, script } = repo(t);
  writeFileSync(join(dir, "a.txt"), "two\n");
  git("add", "a.txt");
  assert.equal(script("exit 3"), 3, "the run's exit code is the script's");
  assert.equal(script("--fresh"), 1);
  assert.equal(script("true --base origin/dev"), 0);
  assert.equal(script("--fresh"), 1);
  assert.equal(script("echo two > b.txt; rm b.txt; echo two > a.txt; touch c.txt"), 0);
  git("add", "--all");
  assert.equal(script("--fresh"), 1);
});
