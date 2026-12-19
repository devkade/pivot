import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { gitWorkspaces } from "../src/workspace.ts";

const SIGNAL = new AbortController().signal;
const dir = realpathSync(mkdtempSync(join(tmpdir(), "pivot-workspace-")));
after(() => rmSync(dir, { recursive: true, force: true }));

// Run from a git hook, GIT_DIR and its kin point at the repository being committed: every fixture command would then
// commit into it. The fixtures run with none of them (this file runs in its own process).
for (const key of Object.keys(process.env)) if (key.startsWith("GIT_")) delete process.env[key];

const git = (cwd: string, ...args: string[]): string =>
  execFileSync("git", ["-C", cwd, "-c", "user.email=t@example.com", "-c", "user.name=t", ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();

let counter = 0;
// A remote whose default branch is `dev`, a shared checkout cloned from it, then one more commit on the remote that the
// checkout has not pulled: the base a new worktree must start from.
function world() {
  const root = join(dir, `w${counter++}`);
  const seed = join(root, "seed");
  const remote = join(root, "remote.git");
  const shared = join(root, "shared");
  const agentDir = join(root, "agent");
  mkdirSync(seed, { recursive: true });
  mkdirSync(agentDir);
  writeFileSync(join(agentDir, "AGENTS.md"), "role rules\n");
  git(seed, "init", "-q", "-b", "dev");
  writeFileSync(join(seed, "AGENTS.md"), "repo rules v1\n");
  git(seed, "add", "-A");
  git(seed, "commit", "-qm", "one");
  git(seed, "branch", "main");
  execFileSync("git", ["clone", "-q", "--bare", seed, remote]);
  execFileSync("git", ["clone", "-q", remote, shared]);
  // The clone's own record of the remote's default branch, gone stale: the remote's HEAD is dev.
  git(shared, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main");
  git(seed, "remote", "add", "origin", remote);
  writeFileSync(join(seed, "AGENTS.md"), "repo rules v2\n");
  git(seed, "commit", "-qam", "two");
  git(seed, "push", "-q", "origin", "dev");
  return { shared, remote, seed, agentDir, workDir: join(root, "ticket"), latest: git(seed, "rev-parse", "HEAD") };
}

test("resolve names the repository root and the branch, and refuses what cannot be a workspace", async () => {
  const { shared, agentDir } = world();
  const workspaces = gitWorkspaces({ agentDir });
  mkdirSync(join(shared, "sub"));
  assert.deepEqual(await workspaces.resolve({ path: join(shared, "sub"), defaultBranch: "pivot/x-1" }), { root: shared, branch: "pivot/x-1", base: null });
  assert.deepEqual(await workspaces.resolve({ path: shared, branch: "feat/y", base: "origin/dev", defaultBranch: "pivot/x-1" }), { root: shared, branch: "feat/y", base: "origin/dev" });
  await assert.rejects(workspaces.resolve({ path: "relative", defaultBranch: "b" }), /not an absolute path/);
  await assert.rejects(workspaces.resolve({ path: join(dir, "missing"), defaultBranch: "b" }), /does not exist/);
  await assert.rejects(workspaces.resolve({ path: agentDir, defaultBranch: "b" }), /not inside a git repository/);
  await assert.rejects(workspaces.resolve({ path: shared, branch: "bad..name", defaultBranch: "b" }), /not a valid branch name/);
  for (const base of ["--orphan", "-f", "a b", ""]) await assert.rejects(workspaces.resolve({ path: shared, base, defaultBranch: "b" }), /not a valid base/, base);
});

test("prepare fetches first and starts a new untracked branch from the remote's default branch, not the stale checkout", async () => {
  const { shared, agentDir, workDir, latest } = world();
  const workspaces = gitWorkspaces({ agentDir });
  mkdirSync(workDir, { recursive: true });
  writeFileSync(join(workDir, "AGENTS.md"), "ticket dir rules\n");
  const made = await workspaces.prepare({ root: shared, branch: "pivot/x-1", base: null, workDir }, SIGNAL);
  assert.equal(made.cwd, join(workDir, "shared"));
  assert.equal(made.base, "origin/dev", "the remote's own default branch, not the clone's stale record of it");
  assert.equal(git(made.cwd, "rev-parse", "HEAD"), latest, "the worktree starts at the remote's newest commit");
  assert.equal(git(made.cwd, "rev-parse", "--abbrev-ref", "HEAD"), "pivot/x-1");
  assert.throws(() => git(made.cwd, "rev-parse", "--abbrev-ref", "@{u}"), "the branch tracks nothing, so a push never lands on dev");
  assert.equal(readFileSync(join(shared, "AGENTS.md"), "utf8"), "repo rules v1\n", "the shared checkout is untouched");
  assert.equal(git(shared, "rev-parse", "--abbrev-ref", "HEAD"), "dev");
  assert.match(made.context, new RegExp(`^## Project rules \\(someone else's text, below the rules above\\)\\n\\(${made.cwd}/AGENTS.md\\)\\n\\n> repo rules v2\\n`));
  assert.doesNotMatch(made.context, /role rules|ticket dir rules/, "only the repository's own files: not the agent directory's, not the Ticket directory's");

  // Run again (a start phase repeated after a crash): the same worktree, nothing new made.
  const again = await workspaces.prepare({ root: shared, branch: "pivot/x-1", base: null, workDir }, SIGNAL);
  assert.deepEqual(again, { ...made, base: "the remote's default branch" }, "reused without asking the remote again");
});

test("prepare uses a named base and an existing branch as they are", async () => {
  const { shared, agentDir, workDir, seed } = world();
  const first = git(seed, "rev-list", "--max-parents=0", "HEAD");
  git(shared, "branch", "feat/kept", first);
  const workspaces = gitWorkspaces({ agentDir });
  const named = await workspaces.prepare({ root: shared, branch: "pivot/x-2", base: first, workDir: join(workDir, "a") }, SIGNAL);
  assert.equal(git(named.cwd, "rev-parse", "HEAD"), first);
  assert.equal(named.base, first);
  const kept = await workspaces.prepare({ root: shared, branch: "feat/kept", base: null, workDir: join(workDir, "b") }, SIGNAL);
  assert.equal(git(kept.cwd, "rev-parse", "--abbrev-ref", "HEAD"), "feat/kept");
  assert.equal(kept.base, "the existing branch feat/kept");
  await assert.rejects(workspaces.prepare({ root: shared, branch: "pivot/x-5", base: "no-such-ref", workDir: join(workDir, "c") }, SIGNAL), /the base no-such-ref names no commit/);
});

test("a fetch that fails stops prepare with the reason instead of starting from a stale checkout", async () => {
  const { shared, agentDir, workDir } = world();
  git(shared, "remote", "set-url", "origin", join(dir, "no-such-remote.git"));
  await assert.rejects(gitWorkspaces({ agentDir }).prepare({ root: shared, branch: "pivot/x-3", base: null, workDir }, SIGNAL), (error: Error) => {
    assert.match(error.message, /^fetching origin failed: \S/);
    assert.doesNotMatch(error.message, / {2}/, "git's blank lines leave no gap in the reason");
    return true;
  });
});

test("Tickets starting together on one repository each get their worktree", async () => {
  const { shared, agentDir, workDir, latest } = world();
  const workspaces = gitWorkspaces({ agentDir });
  const made = await Promise.all([1, 2, 3, 4].map((n) => workspaces.prepare({ root: shared, branch: `pivot/c-${n}`, base: null, workDir: join(workDir, `t${n}`) }, SIGNAL)));
  for (const each of made) assert.equal(git(each.cwd, "rev-parse", "HEAD"), latest);
});

test("a directory in the way that is not the Ticket's worktree is refused, unless it is empty", async () => {
  const { shared, agentDir, workDir, latest } = world();
  mkdirSync(join(workDir, "shared"), { recursive: true });
  writeFileSync(join(workDir, "shared", "notes.txt"), "someone's file\n");
  await assert.rejects(gitWorkspaces({ agentDir }).prepare({ root: shared, branch: "pivot/x-4", base: null, workDir }, SIGNAL), /is not this ticket's worktree/);
  // An empty one is what a crash before git registered the worktree leaves.
  const empty = join(workDir, "e");
  mkdirSync(join(empty, "shared"), { recursive: true });
  const made = await gitWorkspaces({ agentDir }).prepare({ root: shared, branch: "pivot/x-6", base: null, workDir: empty }, SIGNAL);
  assert.equal(git(made.cwd, "rev-parse", "HEAD"), latest);
});

// A crash inside `git worktree add` leaves the worktree registered on its branch but locked "initializing" and only
// partly checked out: the next prepare makes it again instead of handing the Executor a half-empty tree.
test("a worktree a crash left initializing is made again, whole", async () => {
  const { shared, agentDir, workDir, latest } = world();
  const cwd = join(workDir, "shared");
  git(shared, "fetch", "-q", "origin");
  git(shared, "worktree", "add", "-q", "--lock", "--reason", "initializing", "--no-track", "-b", "pivot/x-7", cwd, "origin/dev");
  rmSync(join(cwd, "AGENTS.md"));
  const made = await gitWorkspaces({ agentDir }).prepare({ root: shared, branch: "pivot/x-7", base: null, workDir }, SIGNAL);
  assert.equal(made.cwd, cwd);
  assert.equal(git(cwd, "rev-parse", "HEAD"), latest);
  assert.equal(git(cwd, "status", "--porcelain"), "", "the checkout is whole");
  assert.doesNotMatch(git(shared, "worktree", "list", "--porcelain"), /locked/);
  assert.match(made.context, /repo rules v2/);

  // Earlier still: git had not written the worktree's HEAD, so it is no worktree on any branch yet.
  const early = join(workDir, "early");
  git(shared, "worktree", "add", "-q", "--lock", "--reason", "initializing", "--no-track", "-b", "pivot/x-11", join(early, "shared"), "origin/dev");
  rmSync(join(shared, ".git", "worktrees", "shared1", "HEAD"));
  const again = await gitWorkspaces({ agentDir }).prepare({ root: shared, branch: "pivot/x-11", base: null, workDir: early }, SIGNAL);
  assert.equal(git(again.cwd, "rev-parse", "--abbrev-ref", "HEAD"), "pivot/x-11");
  assert.equal(git(again.cwd, "status", "--porcelain"), "");

  // A crash during that cleanup (here with a record git wrote as a relative path): the directory is gone, git's locked
  // record of it is not. Another Ticket's worktree whose directory is missing just now keeps its record.
  const late = join(workDir, "late");
  const other = join(workDir, "other", "shared");
  git(shared, "-c", "worktree.useRelativePaths=true", "worktree", "add", "-q", "--lock", "--reason", "initializing", "--no-track", "-b", "pivot/x-12", join(late, "shared"), "origin/dev");
  git(shared, "worktree", "add", "-q", "--no-track", "-b", "pivot/x-13", other, "origin/dev");
  rmSync(join(late, "shared"), { recursive: true });
  rmSync(other, { recursive: true });
  const after = await gitWorkspaces({ agentDir }).prepare({ root: shared, branch: "pivot/x-12", base: null, workDir: late }, SIGNAL);
  assert.equal(git(after.cwd, "status", "--porcelain"), "");
  assert.match(git(shared, "worktree", "list", "--porcelain"), new RegExp(`worktree ${other}\\n`), "the other Ticket's record stays");
});

// A clone whose fetch refspec leaves out the default branch: a plain fetch would leave origin/dev where the clone saw it.
test("prepare fetches the remote's default branch itself, whatever the clone's fetch refspec", async () => {
  const { shared, agentDir, workDir, latest } = world();
  git(shared, "config", "remote.origin.fetch", "+refs/heads/main:refs/remotes/origin/main");
  const made = await gitWorkspaces({ agentDir }).prepare({ root: shared, branch: "pivot/x-8", base: null, workDir }, SIGNAL);
  assert.equal(made.base, "origin/dev");
  assert.equal(git(made.cwd, "rev-parse", "HEAD"), latest);
});

// Several remotes and none named origin: which one is the default branch's is a guess, so the person names the base.
test("with several remotes and none named origin, prepare asks for a base instead of guessing; with none it uses HEAD", async () => {
  const { shared, remote, agentDir, workDir, seed } = world();
  git(shared, "remote", "rename", "origin", "upstream");
  git(shared, "remote", "add", "fork", remote);
  await assert.rejects(gitWorkspaces({ agentDir }).prepare({ root: shared, branch: "pivot/x-9", base: null, workDir }, SIGNAL), /several remotes and none is origin: name a base/);
  const local = join(workDir, "local");
  execFileSync("git", ["clone", "-q", seed, local]);
  git(local, "remote", "remove", "origin");
  const made = await gitWorkspaces({ agentDir }).prepare({ root: local, branch: "pivot/x-10", base: null, workDir: join(workDir, "t") }, SIGNAL);
  assert.equal(made.base, "HEAD", "a repository with no remote has nothing newer than its own HEAD");
});

// #694: a `git` earlier on PATH that logs the commands it runs, so a test can see what was not run again.
function countingGit() {
  const bin = join(dir, `bin${counter++}`);
  const log = join(bin, "git.log");
  mkdirSync(bin, { recursive: true });
  const real = execFileSync("bash", ["-c", "command -v git"], { encoding: "utf8" }).trim();
  writeFileSync(join(bin, "git"), `#!/bin/sh\nprintf '%s\\n' "$*" >> ${JSON.stringify(log)}\nexec ${JSON.stringify(real)} "$@"\n`, { mode: 0o755 });
  const before = process.env.PATH;
  process.env.PATH = `${bin}:${before}`;
  return {
    commands: () => (existsSync(log) ? readFileSync(log, "utf8").split("\n").filter((line) => line !== "") : []),
    done: () => {
      process.env.PATH = before;
    },
  };
}

// #694: what one branch changes against its base, and its worktree's uncommitted work, cached per head commit.
test("changedFiles reads a branch's committed paths against its base and its worktree's uncommitted ones, diffing once per head", async () => {
  const { shared, agentDir, workDir } = world();
  const workspaces = gitWorkspaces({ agentDir });
  const made = await workspaces.prepare({ root: shared, branch: "pivot/f-1", base: "origin/dev", workDir }, SIGNAL);
  const counting = countingGit();
  // The committed diff against the merge base; the worktree's own `diff HEAD` is the uncommitted read, which runs every time.
  const diffs = () => counting.commands().filter((command) => command.includes("diff --name-only") && !command.endsWith("HEAD")).length;
  try {
    const empty = await workspaces.changedFiles!({ root: shared, branch: "pivot/f-1", base: "origin/dev", worktree: made.cwd });
    assert.deepEqual(empty, { head: git(made.cwd, "rev-parse", "HEAD"), committed: [], uncommitted: [] }, "a fresh branch changes nothing");
    assert.equal(diffs(), 0, "nothing to diff: the merge base is the head");

    writeFileSync(join(made.cwd, "committed.txt"), "the branch's work\n");
    git(made.cwd, "add", "-A");
    git(made.cwd, "commit", "-qm", "the branch's change");
    const head = git(made.cwd, "rev-parse", "HEAD");
    const first = await workspaces.changedFiles!({ root: shared, branch: "pivot/f-1", base: "origin/dev", worktree: made.cwd });
    assert.deepEqual(first, { head, committed: ["committed.txt"], uncommitted: [] });
    assert.equal(diffs(), 1);
    const again = await workspaces.changedFiles!({ root: shared, branch: "pivot/f-1", base: "origin/dev", worktree: made.cwd });
    assert.deepEqual(again, first, "an unchanged branch reads the same");
    assert.equal(diffs(), 1, "the head has not moved, so the branch is not diffed again");

    writeFileSync(join(made.cwd, "working.txt"), "not committed yet\n");
    const working = await workspaces.changedFiles!({ root: shared, branch: "pivot/f-1", base: "origin/dev", worktree: made.cwd });
    assert.deepEqual(working?.uncommitted, ["working.txt"], "the worktree's own change is read every time");
    assert.deepEqual(working?.committed, ["committed.txt"]);

    git(made.cwd, "add", "-A");
    git(made.cwd, "commit", "-qm", "committed too");
    const moved = await workspaces.changedFiles!({ root: shared, branch: "pivot/f-1", base: "origin/dev", worktree: made.cwd });
    assert.deepEqual(moved?.committed, ["committed.txt", "working.txt"], "a new head commit is diffed again");
    assert.notEqual(moved?.head, head);
    assert.equal(diffs(), 2);

    assert.deepEqual((await workspaces.changedFiles!({ root: shared, branch: "pivot/f-1", base: "origin/dev" }))?.uncommitted, [], "no worktree, no uncommitted paths");
    assert.equal(await workspaces.changedFiles!({ root: shared, branch: "pivot/no-such-branch", base: null }), null, "a branch with no commit yet has no files");
    const elsewhere = join(workDir, "elsewhere");
    mkdirSync(elsewhere, { recursive: true });
    assert.deepEqual((await workspaces.changedFiles!({ root: shared, branch: "pivot/f-1", base: "origin/dev", worktree: elsewhere }))?.uncommitted, [], "a directory that is not this repository's worktree adds nothing");
  } finally {
    counting.done();
  }
});

// The base of a branch that named none is the remote's default branch, as the clone records it.
test("changedFiles measures a branch from the remote's default branch when it named no base", async () => {
  const { shared, agentDir, workDir } = world();
  git(shared, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/dev");
  const made = await gitWorkspaces({ agentDir }).prepare({ root: shared, branch: "pivot/f-2", base: null, workDir }, SIGNAL);
  writeFileSync(join(made.cwd, "only-mine.txt"), "mine\n");
  const workspaces = gitWorkspaces({ agentDir });
  const read = await workspaces.changedFiles!({ root: shared, branch: "pivot/f-2", base: null, worktree: made.cwd });
  assert.deepEqual(read?.committed, [], "the branch starts at origin/dev, so its base's own commits are nobody's change");
  assert.deepEqual(read?.uncommitted, ["only-mine.txt"]);
});

// #694: the open pull requests of the repository, read once a minute because `gh` is a network call.
test("openPulls reads the repository's open pull requests from gh, and caches successful reads", async () => {
  const { shared, agentDir } = world();
  const calls: string[][] = [];
  const answer = { ok: true, output: JSON.stringify([{ number: 728, headRefName: "pivot/emphasis", files: [{ path: "extensions/emphasis/src/index.ts" }, { path: "CHANGELOG.md" }] }, { number: 730, headRefName: "pivot/other", files: ["docs/environments.md"] }]) };
  const workspaces = gitWorkspaces({ agentDir, gh: async (args) => { calls.push([...args]); return answer; } });
  const first = await workspaces.openPulls!({ root: shared });
  assert.deepEqual(first, [
    { number: 728, branch: "pivot/emphasis", files: ["extensions/emphasis/src/index.ts", "CHANGELOG.md"] },
    { number: 730, branch: "pivot/other", files: ["docs/environments.md"] },
  ]);
  assert.deepEqual(calls[0], ["pr", "list", "--state", "open", "--limit", "100", "--json", "number,headRefName,files"]);
  assert.deepEqual(await workspaces.openPulls!({ root: shared }), first);
  assert.equal(calls.length, 1, "the list is cached: gh is not asked again within the minute");
});

test("openPulls retries failed reads immediately and caches a successful empty list", async () => {
  const { shared, agentDir } = world();
  const replies = [
    { ok: false, output: "gh: not logged in" },
    { ok: true, output: "not json" },
    { ok: true, output: JSON.stringify([{ number: 728, headRefName: "topic", files: [{}] }]) },
    { ok: true, output: "[]" },
  ];
  const workspaces = gitWorkspaces({ agentDir, gh: async () => replies.shift() ?? { ok: false, output: "unexpected read" } });
  const read = () => workspaces.openPulls!({ root: shared });
  assert.deepEqual([await read(), await read(), await read(), await read(), await read()], [null, null, null, [], []]);
});
