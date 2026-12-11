import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { isolatedGitEnv } from "./release-fixture.ts";

const publicEmail = "contributor@example.com";
const HOOK = readFileSync(new URL("../.githooks/pre-push", import.meta.url), "utf8");

function repository(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "pivot-pre-push-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const remote = join(root, "remote.git");
  const work = join(root, "work");
  const gitEnv = (author = publicEmail, committer = publicEmail) => {
    const env = isolatedGitEnv({
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_CONFIG_SYSTEM: "/dev/null",
      GIT_AUTHOR_NAME: "Contributor",
      GIT_COMMITTER_NAME: "Contributor",
      GIT_AUTHOR_EMAIL: author,
      GIT_COMMITTER_EMAIL: committer,
    });
    // node:test marks its children; a hook's own node --test would otherwise skip its files as a nested run.
    delete env.NODE_TEST_CONTEXT;
    return env;
  };
  const run = (args: string[], author = publicEmail, committer = publicEmail) => {
    const env = gitEnv(author, committer);
    const result = spawnSync("git", args, { cwd: root, encoding: "utf8", env });
    if (result.error) throw result.error;
    return result;
  };
  const push = (...refs: string[]) => run(["-C", work, "push", "origin", ...refs]);
  const git = (args: string[], author?: string, committer?: string) => {
    const result = run(["-C", work, ...args], author, committer);
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
  const bareInit = run(["init", "--bare", "--template=", remote]);
  assert.equal(bareInit.status, 0, bareInit.stderr);
  const workInit = run(["init", "--template=", "--initial-branch=main", work]);
  assert.equal(workInit.status, 0, workInit.stderr);
  const commit = (author?: string, committer?: string) => {
    git(["add", "--all"]);
    git(["commit", "--allow-empty", "-m", "Example commit"], author, committer);
    return git(["rev-parse", "HEAD"]);
  };
  // The whole static run is stubbed: the whole-tree checks have no project to read here. Nothing the hook starts takes
  // the machine's test slot any more, so this fixture names no slot port.
  writeFileSync(join(work, "package.json"), JSON.stringify({ private: true, type: "module", scripts: { "check:static": "echo static ran", test: "echo tests ran", "test:unit": "echo tests ran", "test:e2e": "echo tests ran" } }));
  // The commit hook reads the record this writes; copied so the commit below is the hook's real path, not a missing file.
  mkdirSync(join(work, "scripts"));
  copyFileSync(new URL("./checked-tree.ts", import.meta.url), join(work, "scripts", "checked-tree.ts"));
  // Installed before the base commit so it is tracked: an untracked hook file is what the hook's own tree guard refuses.
  mkdirSync(join(work, ".githooks"));
  copyFileSync(new URL("../.githooks/pre-push", import.meta.url), join(work, ".githooks", "pre-push"));
  // Establish shared history before installing the hook.
  const base = commit("contributor@example");
  git(["remote", "add", "origin", remote]);
  git(["push", "origin", "main"]);
  git(["config", "core.hooksPath", ".githooks"]);
  return { base, commit, git, push, root, work, gitEnv };
}

test("pre-push allows clean updates, new branches and deletions without rechecking remote history", (t) => {
  const repo = repository(t);
  const clean = repo.commit("contributor@local.example.com");
  const update = repo.push("main", "HEAD:refs/heads/topic");
  assert.equal(update.status, 0, update.stderr);
  assert.match(update.stdout + update.stderr, /static ran/, "several refs at once still get one static run");
  assert.equal(repo.git(["ls-remote", "origin", "refs/heads/topic"]), `${clean}\trefs/heads/topic`);
  const deletion = repo.push(":refs/heads/topic");
  assert.equal(deletion.status, 0, deletion.stderr);
  assert.equal(repo.git(["ls-remote", "origin", "refs/heads/topic"]), "");
});

test("pre-push lets an existing ref advance to history another destination ref already has", (t) => {
  const repo = repository(t);
  const legacy = repo.commit("contributor@example");
  // A branch shared before the hook existed carries the machine-local commit.
  repo.git(["-c", "core.hooksPath=/dev/null", "push", "origin", "HEAD:refs/heads/legacy"]);
  const result = repo.push("main");
  assert.equal(result.status, 0, result.stderr);
  assert.equal(repo.git(["ls-remote", "origin", "refs/heads/main"]), `${legacy}\trefs/heads/main`);
});

for (const [role, suffix, ref] of [
  ["author", ".local", "main"],
  ["committer", ".LAN", "HEAD:refs/heads/topic"],
  ["author", ".localdomain", "HEAD:refs/heads/topic"],
  ["committer", ".home", "main"],
  ["author", "", "main"],
] as const) {
  test(`pre-push rejects a machine-local ${role} email at example${suffix}, even below a clean tip`, (t) => {
    const repo = repository(t);
    const email = `contributor@example${suffix}`;
    const bad = role === "author" ? repo.commit(email) : repo.commit(publicEmail, email);
    repo.commit();
    const result = repo.push(ref);
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, new RegExp(`${bad}.*${role}`));
    assert.match(result.stderr, /git config user\.email you@example\.com/);
    assert.match(result.stderr, /git rebase --exec 'git commit --amend --no-edit --reset-author' <base>/);
    assert.ok(!result.stderr.includes(email), "do not echo a machine-local email");
    const remoteMain = repo.git(["ls-remote", "origin", "refs/heads/main"]);
    assert.equal(remoteMain, `${repo.base}\trefs/heads/main`);
    assert.equal(repo.git(["ls-remote", "origin", "refs/heads/topic"]), "");
  });
}

// The tests run in CI on the pull request, not at push: a narrow local re-run of the same selection only added a wait in
// the machine's one test slot. This file is the rule, as `package.json`'s check:static is for the commit hook.
test("pre-push runs the static checks and no tests, so a branch whose tests are red still reaches CI", (t) => {
  const repo = repository(t);
  writeFileSync(join(repo.work, "sum.test.ts"), 'import assert from "node:assert/strict";\nimport { test } from "node:test";\ntest("red", () => assert.equal(1, 2));\n');
  repo.commit();
  const result = repo.push("HEAD:refs/heads/topic");
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout + result.stderr, /static ran/);
  // The fixture's test scripts are markers, so any path that starts a test run shows its name here.
  assert.doesNotMatch(result.stdout + result.stderr, /tests ran|fail 1\b/);
  assert.equal(repo.git(["ls-remote", "origin", "refs/heads/topic"]), `${repo.git(["rev-parse", "HEAD"])}\trefs/heads/topic`);
  assert.doesNotMatch(HOOK, /machine-slot|affected\.ts|test-unit\.ts|node --test|pnpm (?:run )?test|--test-shard/, "the push path starts no test run and waits in no slot");
});

test("pre-push checks the pushed head even when the destination already has the commit under another branch", (t) => {
  const repo = repository(t);
  repo.git(["-c", "core.hooksPath=/dev/null", "push", "origin", "HEAD:refs/heads/other"]);
  const result = repo.push("HEAD:refs/heads/topic");
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout + result.stderr, /static ran/);
});

test("pre-push checks nothing when the pushed ref is not the checked-out branch", (t) => {
  const repo = repository(t);
  repo.git(["checkout", "--quiet", "-b", "topic"]);
  repo.commit();
  repo.git(["checkout", "--quiet", "main"]);
  const result = repo.push("refs/heads/topic:refs/heads/topic");
  assert.equal(result.status, 0, result.stderr);
  assert.doesNotMatch(result.stdout + result.stderr, /static ran/, "there is no working tree of that commit to check");
});

test("pre-push refuses to check a working tree whose tracked files differ from the pushed commit", (t) => {
  const repo = repository(t);
  writeFileSync(join(repo.work, "package.json"), '{"private":true,"type":"module","scripts":{"check:static":"echo static ran"}}\n');
  repo.commit();
  // The fix is on disk but not in the commit being pushed.
  writeFileSync(join(repo.work, "package.json"), '{"private":true,"type":"module","scripts":{"check:static":"echo edited ran"}}\n');
  const result = repo.push("HEAD:refs/heads/topic");
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /working tree differs from the pushed commit/);
  assert.equal(repo.git(["ls-remote", "origin", "refs/heads/topic"]), "");
});

test("pre-push refuses to check a working tree with an untracked file the commit lacks", (t) => {
  const repo = repository(t);
  // The file the commit would read exists only on this disk.
  writeFileSync(join(repo.work, "untracked.txt"), "only here\n");
  const result = repo.push("HEAD:refs/heads/topic");
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /working tree differs from the pushed commit/);
  assert.equal(repo.git(["ls-remote", "origin", "refs/heads/topic"]), "");
});

test("pre-commit runs no tests, so the failing-test commit is made without --no-verify", (t) => {
  const repo = repository(t);
  copyFileSync(new URL("../.githooks/pre-commit", import.meta.url), join(repo.work, ".githooks", "pre-commit"));
  writeFileSync(join(repo.work, "sum.test.ts"), 'import assert from "node:assert/strict";\nimport { test } from "node:test";\ntest("red", () => assert.equal(1, 2));\n');
  const red = repo.commit();
  assert.equal(repo.git(["rev-parse", "HEAD"]), red);
  // The fixture stubs check:static; the real one must stay free of test runs for the above to hold.
  const scripts = (JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { scripts: Record<string, string> }).scripts;
  assert.ok(scripts["check:static"], "package.json defines check:static");
  assert.doesNotMatch(scripts["check:static"], /affected|test-unit|(?:npm|pnpm) test|node --test/);
});
