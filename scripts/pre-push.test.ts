import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { isolatedGitEnv } from "./release-fixture.ts";

const publicEmail = "contributor@example.com";

// The scripts the hook runs, plus every module they import, copied into the fixture work tree. Read rather than listed:
// a hand list here silently missed a new module once already, and the fixture then failed on a missing import instead
// of on what it tests. `machine-slot.ts` sits outside `scripts/`, so it is copied on its own path.
const SLOT = "extensions/coding-tools/src/machine-slot.ts";
function copyScripts(work: string): void {
  mkdirSync(join(work, "scripts"));
  const seen = new Set<string>();
  const queue = ["affected.ts", "checked-tree.ts", "test-unit.ts"];
  while (queue.length > 0) {
    const name = queue.pop()!;
    if (seen.has(name)) continue;
    seen.add(name);
    const source = readFileSync(new URL(`./${name}`, import.meta.url), "utf8");
    copyFileSync(new URL(`./${name}`, import.meta.url), join(work, "scripts", name));
    for (const [, imported] of source.matchAll(/from\s+"\.\/([\w.-]+\.ts)"/g)) queue.push(imported);
  }
  mkdirSync(join(work, "extensions", "coding-tools", "src"), { recursive: true });
  copyFileSync(new URL(`../${SLOT}`, import.meta.url), join(work, SLOT));
}

function repository(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "pivot-pre-push-"));
  // A port of this fixture's own: the machine's real slot would make these tests wait for other sessions' checks.
  const slotPort = 41_000 + (process.pid % 10_000);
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
      // The hook runs its tests in the machine's test slot; this repository's own port keeps them off the machine's.
      PIVOT_CHECK_LOCK_PORT: String(slotPort),
      // A check:changed running this file holds its own slot as `held`; this one must take the fixture's for real.
      PIVOT_CHECK_LOCK: "",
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
    git(["commit", "--allow-empty", "-m", "Example commit"], author, committer);
    return git(["rev-parse", "HEAD"]);
  };
  // Establish shared history before installing the hook.
  const base = commit("contributor@example");
  git(["remote", "add", "origin", remote]);
  git(["push", "origin", "main"]);
  mkdirSync(join(work, ".githooks"));
  copyFileSync(new URL("../.githooks/pre-push", import.meta.url), join(work, ".githooks", "pre-push"));
  git(["config", "core.hooksPath", ".githooks"]);
  return { base, commit, git, push, root, work, gitEnv };
}

test("pre-push allows clean updates, new branches and deletions without rechecking remote history", (t) => {
  const repo = repository(t);
  const clean = repo.commit("contributor@local.example.com");
  const update = repo.push("main", "HEAD:refs/heads/topic");
  assert.equal(update.status, 0, update.stderr);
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

// The tests run at push, not at commit, so a failing-test-first commit needs no --no-verify.
function testedRepository(t: TestContext) {
  const repo = repository(t);
  const work = repo.git(["rev-parse", "--show-toplevel"]);
  copyScripts(work);
  // check:static stands in for the whole-tree checks, which have no project to read here; the tests are the real selector.
  writeFileSync(join(work, "package.json"), JSON.stringify({ private: true, type: "module", workspaces: [], scripts: { "check:static": "node -e 0" } }));
  writeFileSync(join(work, "scripts", "sum.ts"), "export const sum = (a: number, b: number): number => a - b;\n");
  repo.git(["add", "--all"]);
  repo.commit();
  repo.git(["-c", "core.hooksPath=/dev/null", "push", "origin", "main"]);
  repo.git(["remote", "set-head", "origin", "main"]);
  repo.git(["checkout", "--quiet", "-b", "topic"]);
  const write = (path: string, text: string) => {
    writeFileSync(join(work, path), text);
    repo.git(["add", "--all"]);
    return repo.commit();
  };
  const redTest = () =>
    write("scripts/sum.test.ts", 'import assert from "node:assert/strict";\nimport { test } from "node:test";\nimport { sum } from "./sum.ts";\ntest("sum adds", () => assert.equal(sum(2, 3), 5));\n');
  return { ...repo, write, redTest };
}

test("pre-push lets a failing-test commit followed by its fix through", (t) => {
  const repo = testedRepository(t);
  repo.redTest();
  repo.write("scripts/sum.ts", "export const sum = (a: number, b: number): number => a + b;\n");
  const result = repo.push("HEAD:refs/heads/topic");
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout + result.stderr, /pass 1\b/);
});

test("pre-push rejects a tip whose reached tests fail, and leaves the destination unchanged", (t) => {
  const repo = testedRepository(t);
  repo.redTest();
  const result = repo.push("HEAD:refs/heads/topic");
  assert.notEqual(result.status, 0);
  assert.match(result.stdout + result.stderr, /fail 1\b/);
  assert.equal(repo.git(["ls-remote", "origin", "refs/heads/topic"]), "");
});

test("pre-push skips the checks and tests a passing run already made for exactly this tree", (t) => {
  const repo = testedRepository(t);
  const work = repo.git(["rev-parse", "--show-toplevel"]);
  // A new branch's base is the remote's default branch. The tip's tests fail, so only a skip lets this push through.
  repo.redTest();
  const base = repo.git(["rev-parse", "origin/main"]);
  const recorded = spawnSync(process.execPath, ["scripts/checked-tree.ts", `true --base ${base}`], { cwd: work, env: repo.gitEnv(), stdio: "ignore" });
  assert.equal(recorded.status, 0, "the fixture records the pass a real run would");
  const result = repo.push("HEAD:refs/heads/topic");
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stderr, /not running the checks again/);
  assert.doesNotMatch(result.stdout + result.stderr, /fail 1\b/);
});

test("pre-push runs the tests when the recorded pass is for another base or another tree", (t) => {
  const repo = testedRepository(t);
  const work = repo.git(["rev-parse", "--show-toplevel"]);
  repo.redTest();
  const base = repo.git(["rev-parse", "origin/main"]);
  const pass = (against: string) => {
    const recorded = spawnSync(process.execPath, ["scripts/checked-tree.ts", `true --base ${against}`], { cwd: work, env: repo.gitEnv(), stdio: "ignore" });
    assert.equal(recorded.status, 0, "the fixture records the pass a real run would");
  };
  // A pass against another base selects other tests, so this push's selection is not covered.
  pass(repo.git(["rev-parse", "HEAD"]));
  const otherBase = repo.push("HEAD:refs/heads/topic");
  assert.notEqual(otherBase.status, 0);
  assert.match(otherBase.stdout + otherBase.stderr, /fail 1\b/);
  // A pass on the tree before the last commit says nothing about the tree that commit made.
  pass(base);
  repo.write("NOTE.md", "note\n");
  const otherTree = repo.push("HEAD:refs/heads/topic");
  assert.notEqual(otherTree.status, 0);
  assert.match(otherTree.stdout + otherTree.stderr, /fail 1\b/);
  assert.doesNotMatch(otherTree.stderr, /not running the checks again/);
});

test("pre-push skips when a full check covered the tree and no base is known", (t) => {
  const repo = testedRepository(t);
  const work = repo.git(["rev-parse", "--show-toplevel"]);
  // Without the remote's default branch the hook cannot narrow the selection, so it would run every unit test.
  repo.git(["remote", "set-head", "origin", "--delete"]);
  repo.redTest();
  const recorded = spawnSync(process.execPath, ["scripts/checked-tree.ts", "--all", "true"], { cwd: work, env: repo.gitEnv(), stdio: "ignore" });
  assert.equal(recorded.status, 0, "the fixture records the pass a real run would");
  const result = repo.push("HEAD:refs/heads/topic");
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stderr, /not running the checks again/);
});

test("pre-commit runs no tests, so the failing-test commit is made without --no-verify", (t) => {
  const repo = testedRepository(t);
  const work = repo.git(["rev-parse", "--show-toplevel"]);
  copyFileSync(new URL("../.githooks/pre-commit", import.meta.url), join(work, ".githooks", "pre-commit"));
  const red = repo.redTest();
  assert.equal(repo.git(["rev-parse", "HEAD"]), red);
  // The fixture stubs check:static; the real one must stay free of test runs for the above to hold.
  const scripts = (JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { scripts: Record<string, string> }).scripts;
  assert.ok(scripts["check:static"], "package.json defines check:static");
  assert.doesNotMatch(scripts["check:static"], /affected|test-unit|(?:npm|pnpm) test|node --test/);
});

test("pre-push tests a tip the destination already has under another branch, as a fast-forward does", (t) => {
  const repo = testedRepository(t);
  repo.redTest();
  repo.git(["-c", "core.hooksPath=/dev/null", "push", "origin", "HEAD:refs/heads/other"]);
  const result = repo.push("HEAD:refs/heads/topic");
  assert.notEqual(result.status, 0);
  assert.match(result.stdout + result.stderr, /fail 1\b/);
});

test("pre-push refuses to test a working tree whose tracked files differ from the pushed commit", (t) => {
  const repo = testedRepository(t);
  repo.redTest();
  const work = repo.git(["rev-parse", "--show-toplevel"]);
  // The fix is on disk but not in the commit being pushed.
  writeFileSync(join(work, "scripts", "sum.ts"), "export const sum = (a: number, b: number): number => a + b;\n");
  const result = repo.push("HEAD:refs/heads/topic");
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /working tree differs from the pushed commit/);
  assert.equal(repo.git(["ls-remote", "origin", "refs/heads/topic"]), "");
});

test("pre-push refuses to test a working tree with an untracked file the commit lacks", (t) => {
  const repo = testedRepository(t);
  repo.write("scripts/sum.ts", 'export { sum } from "./impl.ts";\n');
  // The implementation the commit imports exists only on this disk.
  writeFileSync(join(repo.work, "scripts", "impl.ts"), "export const sum = (a: number, b: number): number => a + b;\n");
  const result = repo.push("HEAD:refs/heads/topic");
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /working tree differs from the pushed commit/);
  assert.equal(repo.git(["ls-remote", "origin", "refs/heads/topic"]), "");
});

test("pre-push to several branches with different old tips runs every unit test", (t) => {
  const repo = testedRepository(t);
  repo.redTest();
  repo.git(["-c", "core.hooksPath=/dev/null", "push", "origin", "HEAD:refs/heads/ahead"]);
  // ahead lacks only a note and reaches the hook first (a hook that tested only the first update passed this); main
  // still lacks the failing test.
  repo.write("NOTE.md", "note\n");
  const result = repo.push("HEAD:refs/heads/ahead", "HEAD:refs/heads/main");
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /the pushed branches have different old tips; running every unit test/);
  assert.match(result.stdout + result.stderr, /fail 1\b/);
});

// The timeout bounds the waits on both children too; t.after then kills them.
test("pre-push refuses when the working tree changes while it waits for the machine's test slot", { timeout: 120_000 }, async (t) => {
  const repo = testedRepository(t);
  repo.redTest();
  const release = join(repo.root, "release");
  const env = { ...repo.gitEnv(), PIVOT_TEST_RELEASE: release };
  const exited = (child: ReturnType<typeof spawn>) =>
    new Promise<number | null>((done) => {
      child.on("exit", (code) => done(code));
      child.on("error", () => done(null));
    });
  const until = async (what: string, holds: () => boolean) => {
    for (const deadline = Date.now() + 30_000; !holds(); await new Promise((r) => setTimeout(r, 20))) {
      if (Date.now() > deadline) assert.fail(`timed out waiting for ${what}`);
    }
  };
  // Relative, as the hook runs it: machine-slot.ts runs main only when its argv path is its own real path, and the
  // temporary directory can sit behind a symlink.
  const started = join(repo.root, "holder-started");
  const holder = spawn(
    "node",
    [SLOT, `touch ${started}; while [ ! -e "$PIVOT_TEST_RELEASE" ]; do sleep 0.05; done`],
    { cwd: repo.work, env, stdio: "ignore" },
  );
  let held = true;
  const holderDone = exited(holder).finally(() => { held = false; });
  t.after(() => holder.kill());
  // It touches the file only once it has the slot.
  await until("the holder's slot", () => !held || existsSync(started));
  assert.ok(held, "the holder exited before taking the slot");
  const push = spawn("git", ["-C", repo.work, "push", "origin", "HEAD:refs/heads/topic"], { env });
  t.after(() => push.kill());
  let stderr = "";
  push.stderr.on("data", (chunk: Buffer) => { stderr += chunk.toString(); });
  push.stdout.resume();
  let pushed = false;
  const pushDone = exited(push).finally(() => { pushed = true; });
  await until("the push to wait for the slot", () => pushed || /check-lock: waiting/.test(stderr));
  assert.ok(!pushed, stderr);
  // Another session fixes the file while this push waits; the push must not test that fix in place of its commit.
  writeFileSync(join(repo.work, "scripts", "sum.ts"), "export const sum = (a: number, b: number): number => a + b;\n");
  writeFileSync(release, "");
  assert.equal(await holderDone, 0);
  assert.notEqual(await pushDone, 0);
  assert.match(stderr, /working tree changed while waiting for the test slot/);
  assert.equal(repo.git(["ls-remote", "origin", "refs/heads/topic"]), "");
});

test("pre-push with no known base for a new branch runs every unit test and says why", (t) => {
  const repo = testedRepository(t);
  repo.git(["remote", "set-head", "origin", "--delete"]);
  repo.redTest();
  repo.write("scripts/sum.ts", "export const sum = (a: number, b: number): number => a + b;\n");
  const result = repo.push("HEAD:refs/heads/topic");
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stderr, /no base known for a new branch/);
  assert.match(result.stdout + result.stderr, /pass 1\b/);
});
