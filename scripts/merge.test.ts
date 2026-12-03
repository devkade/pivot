import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { isolatedGitEnv } from "./release-fixture.ts";

// A stand-in for `gh` over a local bare remote. `pr merge --rebase` behaves as GitHub's does: it refuses a head that is
// not the one named, and replays the PR's commits onto dev under another committer, so every merged SHA is new.
const FAKE_GH = `#!/usr/bin/env node
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const file = process.env.FAKE_GH_STATE;
const state = JSON.parse(fs.readFileSync(file, "utf8"));
const args = process.argv.slice(2);
state.calls.push(args.join(" "));
const save = () => fs.writeFileSync(file, JSON.stringify(state));
const git = (cwd, ...a) => execFileSync("git", a, { cwd, encoding: "utf8" }).trim();
const pr = state.prs[args[2]];
const head = () => git(state.remote, "rev-parse", "refs/heads/" + pr.headRefName);
if (args[1] === "view") process.stdout.write(JSON.stringify({ ...pr, headRefOid: head() }));
if (args[1] === "edit") pr.baseRefName = args[4];
if (args[1] === "ready") pr.isDraft = false;
if (args[1] === "merge") {
  if (head() !== args[5] || pr.baseRefName !== "dev" || pr.isDraft) { save(); console.error("not mergeable"); process.exit(1); }
  const clone = fs.mkdtempSync(path.join(require("node:os").tmpdir(), "fake-gh-"));
  git(clone, "clone", "--quiet", "--branch", "dev", state.remote, ".");
  git(clone, "fetch", "--quiet", "origin", pr.headRefName);
  const base = git(clone, "merge-base", "HEAD", "FETCH_HEAD");
  process.env.GIT_COMMITTER_NAME = "GitHub";
  git(clone, "cherry-pick", "--allow-empty", base + "..FETCH_HEAD");
  git(clone, "push", "--quiet", "origin", "HEAD:dev");
  fs.rmSync(clone, { recursive: true, force: true });
  pr.state = "MERGED";
}
save();
`;

const approved = [{ author: { login: "reviewer" }, state: "APPROVED", submittedAt: "2026-01-01T00:00:00Z", commit: null, body: "" }];

// Fails the first time with a failing test in node --test's words, so the run must check twice and call it flaky.
const FLAKY_CHECK = 'import { existsSync, writeFileSync } from "node:fs";\nif (process.argv[2] !== "--base") process.exit(2);\nif (!existsSync(".ran")) { writeFileSync(".ran", ""); console.log("test at scripts/x.test.ts:3:1"); process.exit(1); }\n';

function fixture(t: TestContext, check = FLAKY_CHECK) {
  const root = mkdtempSync(join(tmpdir(), "pivot-merge-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const env = isolatedGitEnv({
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_SYSTEM: "/dev/null",
    GIT_AUTHOR_NAME: "Contributor",
    GIT_AUTHOR_EMAIL: "contributor@example.com",
    GIT_COMMITTER_NAME: "Contributor",
    GIT_COMMITTER_EMAIL: "contributor@example.com",
    FAKE_GH_STATE: join(root, "gh.json"),
    FAKE_CLONE: join(root, "clone"),
    PATH: `${join(root, "bin")}:${process.env.PATH}`,
  });
  const git = (cwd: string, ...args: string[]): string => execFileSync("git", args, { cwd, env, encoding: "utf8" }).trim();
  const remote = join(root, "remote.git");
  const work = join(root, "work");
  mkdirSync(join(root, "bin"));
  mkdirSync(join(root, "clone"));
  writeFileSync(join(root, "bin", "gh"), FAKE_GH);
  chmodSync(join(root, "bin", "gh"), 0o755);
  git(root, "init", "--quiet", "--bare", "--initial-branch=dev", remote);
  git(root, "clone", "--quiet", remote, work);
  git(work, "checkout", "--quiet", "-b", "dev");
  const commit = (branch: string, from: string | undefined, files: Record<string, string>): void => {
    if (from !== undefined) git(work, "checkout", "--quiet", "-B", branch, from);
    for (const [name, text] of Object.entries(files)) writeFileSync(join(work, name), text);
    git(work, "add", "--all");
    git(work, "commit", "--quiet", "-m", `Change ${Object.keys(files).join(", ")} on ${branch}`);
    git(work, "push", "--quiet", "--force", "origin", branch);
  };
  const lock = { name: "fixture", version: "1.0.0", lockfileVersion: 3, requires: true, packages: { "": { name: "fixture", version: "1.0.0" } } };
  commit("dev", undefined, {
    "package.json": JSON.stringify({ name: "fixture", version: "1.0.0", private: true, scripts: { "check:dev": "node check.mjs" } }),
    "package-lock.json": JSON.stringify(lock),
    "check.mjs": check,
    "CHANGELOG.md": "# Changelog\n\n## Unreleased\n\n### Added\n\n- Base.\n",
  });
  const prs: Record<string, object> = {};
  const open = (number: number, base: string, head: string, extra: object = {}): void => {
    prs[number] = { number, title: `Change ${head}`, state: "OPEN", isDraft: false, isCrossRepository: false, baseRefName: base, headRefName: head, reviews: approved, statusCheckRollup: [], ...extra };
    writeFileSync(join(root, "gh.json"), JSON.stringify({ remote, prs, calls: [] }));
  };
  const merge = (...args: string[]) => spawnSync(process.execPath, [join(import.meta.dirname, "merge.ts"), ...args, `--workdir=${join(root, "wd")}`], { cwd: work, env, encoding: "utf8" });
  const calls = (): string[] => JSON.parse(readFileSync(join(root, "gh.json"), "utf8")).calls;
  return { root, remote, work, git, commit, open, merge, calls };
}

const changelog = (line: string) => `# Changelog\n\n## Unreleased\n\n### Added\n\n- Base.\n- ${line}\n`;

test("a stacked pair and an independent PR merge in order, CHANGELOG by union, and the configured checkout is pulled", (t) => {
  const f = fixture(t);
  f.commit("feat/a", "origin/dev", { "a.txt": "a\n", "CHANGELOG.md": changelog("A.") });
  f.commit("feat/b", "feat/a", { "b.txt": "b\n" });
  f.commit("feat/c", "origin/dev", { "c.txt": "c\n", "CHANGELOG.md": changelog("C.") });
  f.commit("dev", "origin/dev", { "d.txt": "moved on\n" });
  f.open(2, "feat/a", "feat/b");
  f.open(3, "dev", "feat/c");
  f.open(1, "dev", "feat/a", { isDraft: true });
  const checkout = join(f.root, "checkout");
  f.git(f.root, "clone", "--quiet", "--branch", "dev", f.remote, checkout);
  const result = f.merge("2", "3", "#1", "--allow-draft=1", `--pull=${checkout}`);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /Merge order: #1, #2, #3/);
  assert.match(result.stdout, /npm run check:dev passed on the second run; flaky: scripts\/x\.test\.ts/);
  assert.match(result.stdout, /dev now holds exactly the tree that was checked/);
  const merges = f.calls().filter((call) => call.startsWith("pr merge") || call.startsWith("pr edit") || call.startsWith("pr ready"));
  assert.deepEqual(
    merges.map((call) => call.replace(/[0-9a-f]{40}/, "<sha>")),
    ["pr ready 1", "pr merge 1 --rebase --match-head-commit <sha>", "pr edit 2 --base dev", "pr merge 2 --rebase --match-head-commit <sha>", "pr merge 3 --rebase --match-head-commit <sha>"],
  );
  assert.equal(f.git(checkout, "rev-parse", "HEAD"), f.git(f.remote, "rev-parse", "dev"));
  assert.equal(readFileSync(join(checkout, "CHANGELOG.md"), "utf8"), "# Changelog\n\n## Unreleased\n\n### Added\n\n- Base.\n- A.\n- C.\n");
  assert.deepEqual(f.git(checkout, "ls-files").split("\n").sort(), ["CHANGELOG.md", "a.txt", "b.txt", "c.txt", "check.mjs", "d.txt", "package-lock.json", "package.json"]);
});

test("a PR whose review requests changes stops the whole batch before anything is pushed", (t) => {
  const f = fixture(t);
  f.commit("feat/a", "origin/dev", { "a.txt": "a\n" });
  f.commit("feat/c", "origin/dev", { "c.txt": "c\n" });
  f.open(1, "dev", "feat/a");
  const changes = { author: { login: "reviewer" }, state: "CHANGES_REQUESTED", submittedAt: "2026-01-02T00:00:00Z", commit: null, body: "(high 0, medium 1, low 0)" };
  f.open(2, "dev", "feat/c", { reviews: [...approved, changes] });
  const before = f.git(f.remote, "rev-parse", "dev");
  const result = f.merge("1", "2");
  assert.equal(result.status, 1);
  assert.match(result.stdout, /#2 Change feat\/c: REFUSED\n {2}refused: reviewer requested changes on an unknown commit at 2026-01-02T00:00:00Z \(high 0, medium 1\)/);
  assert.match(result.stdout, /Nothing was merged/);
  assert.equal(f.git(f.remote, "rev-parse", "dev"), before);
  assert.deepEqual(f.calls().filter((call) => !call.startsWith("pr view")), []);
});

test("a conflict outside CHANGELOG stops before the check and before any push", (t) => {
  const f = fixture(t);
  f.commit("feat/a", "origin/dev", { "same.txt": "a\n" });
  f.commit("feat/c", "origin/dev", { "same.txt": "c\n" });
  f.open(1, "dev", "feat/a");
  f.open(2, "dev", "feat/c");
  const heads = f.git(f.remote, "rev-parse", "dev", "feat/a", "feat/c");
  const result = f.merge("1", "2");
  assert.equal(result.status, 1);
  assert.match(result.stderr, /#2 conflicts with dev in same\.txt; rebase it by hand, push, and run again\./);
  assert.equal(f.git(f.remote, "rev-parse", "dev", "feat/a", "feat/c"), heads);
  assert.deepEqual(f.calls().filter((call) => !call.startsWith("pr view")), []);
});

test("a stacked PR whose parent was rebased without it is refused before anything is pushed", (t) => {
  const f = fixture(t);
  f.commit("feat/a", "origin/dev", { "a.txt": "a\n" });
  f.commit("feat/b", "feat/a", { "b.txt": "b\n" });
  f.commit("feat/a", "origin/dev", { "a.txt": "a, reworked\n" });
  f.open(1, "dev", "feat/a");
  f.open(2, "feat/a", "feat/b");
  const result = f.merge("1", "2");
  assert.equal(result.status, 1);
  assert.match(result.stderr, /#2 is not on #1's current head; rebase it onto feat\/a, push, and run again\. Nothing was merged\./);
  assert.deepEqual(f.calls().filter((call) => !call.startsWith("pr view")), []);
});

// A check that, while it runs, does what another person might: push to dev, or request changes on the second PR.
const during = (action: string) =>
  `import { execFileSync } from "node:child_process";\nimport { readFileSync, writeFileSync } from "node:fs";\n` +
  `const file = process.env.FAKE_GH_STATE; const state = JSON.parse(readFileSync(file, "utf8"));\n${action}\n`;

test("dev moving during the check stops the batch before the first merge", (t) => {
  const push = 'const git = (...a) => execFileSync("git", a, { cwd: process.env.FAKE_CLONE });\ngit("clone", "--quiet", "--branch", "dev", state.remote, "."); writeFileSync(process.env.FAKE_CLONE + "/x.txt", "x"); git("add", "x.txt"); git("commit", "--quiet", "-m", "x"); git("push", "--quiet", "origin", "dev");';
  const f = fixture(t, during(push));
  f.commit("feat/a", "origin/dev", { "a.txt": "a\n" });
  f.open(1, "dev", "feat/a");
  const result = f.merge("1");
  assert.equal(result.status, 1);
  assert.match(result.stderr, /#1 no longer may merge: dev changed outside this batch after the check\. Run again\.\nmerged: none; not merged: #1/);
  assert.deepEqual(f.calls().filter((call) => !call.startsWith("pr view")), []);
});

test("a review requesting changes during the check stops that PR, after the PRs before it merged", (t) => {
  const changes = 'state.prs["2"].reviews = [{ author: { login: "reviewer" }, state: "CHANGES_REQUESTED", submittedAt: "2026-01-03T00:00:00Z", commit: null, body: "" }]; writeFileSync(file, JSON.stringify(state));';
  const f = fixture(t, during(changes));
  f.commit("feat/a", "origin/dev", { "a.txt": "a\n" });
  f.commit("feat/c", "origin/dev", { "c.txt": "c\n" });
  f.open(1, "dev", "feat/a");
  f.open(2, "dev", "feat/c");
  const result = f.merge("1", "2");
  assert.equal(result.status, 1);
  assert.match(result.stderr, /#2 no longer may merge: reviewer requested changes on an unknown commit .*\nmerged: #1; not merged: #2/s);
  assert.deepEqual(
    f.calls().filter((call) => call.startsWith("pr merge")).map((call) => call.split(" ")[2]),
    ["1"],
  );
});
