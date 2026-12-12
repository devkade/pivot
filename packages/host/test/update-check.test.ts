// The update check against real git: a clone and a bare remote beside it, so the parsing, the hourly fetch, the layers
// an update needs and the two things a checkout owes are the ones git and the file system really report.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { addedBullets, createUpdateWatch, classifyPaths, FETCH_EVERY_MS, parseCommits, parseCounts, readUpdateState, type Git } from "../src/panels/update-check.ts";

const dir = realpathSync(mkdtempSync(join(tmpdir(), "pivot-update-")));
after(() => rmSync(dir, { recursive: true, force: true }));

// Run from a git hook, GIT_DIR and its kin point at the repository being committed: every fixture command would then
// commit into it. The fixtures run with none of them (this file runs in its own process).
for (const key of Object.keys(process.env)) if (key.startsWith("GIT_")) delete process.env[key];

const git = (cwd: string, ...args: string[]): string =>
  execFileSync("git", ["-C", cwd, "-c", "user.email=t@example.com", "-c", "user.name=t", ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();

const HOUR_AGO = Date.now() - FETCH_EVERY_MS - 60_000;
/** The lock pnpm installs from, and the copy it writes into node_modules: the two are the same bytes. */
const LOCK = ["lockfileVersion: '9.0'", "", "importers:", "", "  .:", "", "    dependencies:", "", "      fast-check:", "        specifier: 4.11.0", "        version: 4.11.0", ""].join("\n");
/** The same lock after a dependency was added: what a pull across a lock change leaves, and no install has read it. */
const LOCK_WITH_ONE_MORE = `${LOCK}      zod:\n        specifier: 4.0.0\n        version: 4.0.0\n`;

/** A commit in `cwd` with `files` written, its own moment for a build or an install to be older than. */
function commit(cwd: string, subject: string, files: Readonly<Record<string, string>>): void {
  for (const [path, body] of Object.entries(files)) {
    mkdirSync(dirname(join(cwd, path)), { recursive: true });
    writeFileSync(join(cwd, path), body);
  }
  // Only what the test wrote: `add -A` would also commit the node_modules and the page a checkout owes nothing for.
  git(cwd, "add", "--", ...Object.keys(files));
  git(cwd, "commit", "-qm", subject);
}

let counter = 0;
/**
 * A bare remote with a seed checkout pushing to it, and a clone that has fetched once. The clone is built as a checkout
 * that owes nothing: node_modules holds the lock it was installed from, and the page is newer than any commit.
 */
function world() {
  const root = join(dir, `w${counter++}`);
  const seed = join(root, "seed");
  const remote = join(root, "remote.git");
  const clone = join(root, "clone");
  mkdirSync(seed, { recursive: true });
  git(seed, "init", "-q", "-b", "dev");
  commit(seed, "one", {
    "README.md": "v1\n",
    "pnpm-lock.yaml": LOCK,
    "CHANGELOG.md": "# Changelog\n\n## Unreleased\n\n- 기존 항목\n",
  });
  execFileSync("git", ["clone", "-q", "--bare", seed, remote], { stdio: "ignore" });
  execFileSync("git", ["clone", "-q", remote, clone], { stdio: "ignore" });
  git(seed, "remote", "add", "origin", remote);
  // What pnpm and a build leave behind, neither of them committed: pnpm installs from a byte-identical copy of the
  // lock it finds, at node_modules/.pnpm/lock.yaml.
  mkdirSync(join(clone, "node_modules/.pnpm"), { recursive: true });
  writeFileSync(join(clone, "node_modules/.pnpm/lock.yaml"), LOCK);
  const page = join(clone, "packages/console/dist/app.js");
  mkdirSync(dirname(page), { recursive: true });
  writeFileSync(page, "console.log('page')\n");
  return { root, seed, remote, clone, page };
}

test("a clone that matches its origin is not behind, and owes neither an install nor a build", async () => {
  const { clone } = world();
  const state = await readUpdateState({ root: clone });
  assert.equal(state.kind, "checkout");
  assert.equal(state.branch, "dev");
  assert.deepEqual({ behind: state.behind, ahead: state.ahead }, { behind: 0, ahead: 0 });
  assert.deepEqual(state.commits, []);
  assert.deepEqual(state.notes, []);
  assert.deepEqual(state.needs, []);
  assert.equal(state.installOwed, false, "node_modules holds the lock it was installed from");
  assert.equal(state.buildOwed, false, "the page is newer than every commit touching packages/console");
  assert.equal(state.problem, undefined);
  assert.equal(state.fetchError, undefined);
  assert.ok((state.fetchedAt ?? 0) > 0, "the first read fetched, and says when");
});

test("a remote that moved: the count, the newest subjects, the Unreleased bullets and what an update needs", async () => {
  const { seed, clone } = world();
  commit(seed, "두 번째", {
    "packages/console/src/app.tsx": "export const app = 2;\n",
    "pnpm-lock.yaml": LOCK_WITH_ONE_MORE,
    "CHANGELOG.md": "# Changelog\n\n## Unreleased\n\n- 새 항목\n- 기존 항목\n",
  });
  commit(seed, "세 번째", { "packages/core/src/api.ts": "export const api = 3;\n" });
  git(seed, "push", "-q", "origin", "dev");
  const state = await readUpdateState({ root: clone });
  assert.equal(state.behind, 2);
  assert.equal(state.ahead, 0);
  assert.deepEqual(
    state.commits.map((entry) => entry.subject),
    ["세 번째", "두 번째"],
    "newest first, the commits this clone lacks",
  );
  assert.deepEqual(state.notes, ["새 항목"], "the Unreleased bullet the range gained, and not the one already there");
  assert.deepEqual(state.needs, ["deps", "console", "restart"], "the install, then the page's build, then the swap");
});

test("a main checkout gets newly released bullets with an empty Unreleased section", async () => {
  const { seed, clone } = world();
  const previous = "# Changelog\n\n## Unreleased\n\n## 0.1.0 — 2026-12-01\n\n- Previous release\n";
  commit(seed, "previous release", { "CHANGELOG.md": previous });
  git(seed, "push", "-q", "origin", "dev");
  git(clone, "pull", "-q", "--ff-only");
  git(seed, "branch", "-m", "main");
  git(seed, "push", "-q", "-u", "origin", "main");
  git(clone, "fetch", "-q", "origin");
  git(clone, "checkout", "-q", "-b", "main", "origin/main");
  commit(seed, "Release v0.2.0", {
    "CHANGELOG.md": previous.replace("## 0.1.0", "## 0.2.0 — 2026-12-12\n\n- Newly released behaviour\n\n## 0.1.0"),
  });
  git(seed, "push", "-q", "origin", "main");
  const state = await readUpdateState({ root: clone, now: () => Date.now() + FETCH_EVERY_MS + 1_000 });
  assert.deepEqual(state.notes, ["Newly released behaviour"]);
});

test("commits only here are ahead: an update would not be a fast-forward", async () => {
  const { seed, clone } = world();
  commit(seed, "저쪽", { "packages/host/src/x.ts": "export const x = 1;\n" });
  git(seed, "push", "-q", "origin", "dev");
  commit(clone, "이쪽", { "packages/host/src/y.ts": "export const y = 1;\n" });
  const state = await readUpdateState({ root: clone });
  assert.deepEqual({ behind: state.behind, ahead: state.ahead }, { behind: 1, ahead: 1 });
  assert.deepEqual(state.needs, ["restart"]);
});

test("the fetch is hourly per clone: a read inside the hour refreshes nothing, and a fetch by hand counts", async () => {
  const { seed, clone } = world();
  await readUpdateState({ root: clone });
  commit(seed, "방금 올라간 커밋", { "docs/x.md": "x\n" });
  git(seed, "push", "-q", "origin", "dev");
  const inside = await readUpdateState({ root: clone });
  assert.equal(inside.behind, 0, "FETCH_HEAD is fresh, so nothing was fetched and the refs are the last fetch's");
  // The shared clock is FETCH_HEAD's mtime, so an hour-old one is what a fetch by hand or a later hour leaves.
  utimesSync(join(clone, ".git/FETCH_HEAD"), new Date(HOUR_AGO), new Date(HOUR_AGO));
  const after = await readUpdateState({ root: clone });
  assert.equal(after.behind, 1);
  assert.ok((after.fetchedAt ?? 0) > HOUR_AGO, "the read that was due fetched");
});

test("identical bytes are not owed an install, whatever the two files' dates say", async () => {
  const { clone } = world();
  // The install is older than the lock it came from, which by mtime alone would read as an install nobody made.
  utimesSync(join(clone, "node_modules/.pnpm/lock.yaml"), new Date(HOUR_AGO), new Date(HOUR_AGO));
  assert.equal((await readUpdateState({ root: clone })).installOwed, false, "content decides, not when each file was written");
});

test("a checkout whose node_modules holds no copy of the lock owes the install", async () => {
  const { clone } = world();
  rmSync(join(clone, "node_modules/.pnpm/lock.yaml"));
  assert.equal((await readUpdateState({ root: clone })).installOwed, true, "nothing was installed from the lock on disk");
});

test("a lock nothing can be read from is owed, rather than read as installed", async () => {
  const { clone } = world();
  rmSync(join(clone, "pnpm-lock.yaml"));
  mkdirSync(join(clone, "pnpm-lock.yaml"));
  // A lock that exists and cannot be read proves nothing about the tree, so the chip says an install is owed instead of
  // claiming the checkout is current.
  assert.equal((await readUpdateState({ root: clone })).installOwed, true);
});

test("a checkout that owes an install and a build says so, whatever origin says", async () => {
  const { clone, page } = world();
  // What a pull across a lock change leaves: a lock the bytes of which no install has been made from yet.
  writeFileSync(join(clone, "pnpm-lock.yaml"), `${LOCK_WITH_ONE_MORE}      left-pad:\n        specifier: 1.3.0\n        version: 1.3.0\n`);
  utimesSync(page, new Date(HOUR_AGO), new Date(HOUR_AGO));
  const owed = await readUpdateState({ root: clone });
  assert.equal(owed.installOwed, true, "pnpm-lock.yaml is not the lock node_modules was installed from");
  assert.equal(owed.buildOwed, false, "no commit has touched packages/console, so an old page still matches it");

  commit(clone, "페이지 변경", { "packages/console/src/app.tsx": "export const app = 2;\n" });
  const rebuilt = await readUpdateState({ root: clone });
  assert.equal(rebuilt.buildOwed, true, "the page is older than the commit that changed packages/console");

  rmSync(join(clone, "packages/console/dist"), { recursive: true, force: true });
  assert.equal((await readUpdateState({ root: clone })).buildOwed, true, "a checkout with no page owes the build");
});

test("an installed release and a tree that is neither git nor release are named as such, and nothing is compared", async () => {
  const { root, clone } = world();
  writeFileSync(join(clone, "pivot-release.json"), '{"format":1}\n');
  const release = await readUpdateState({ root: clone });
  assert.equal(release.kind, "release");
  assert.equal(release.behind, 0);
  const empty = join(root, "empty");
  mkdirSync(empty);
  const none = await readUpdateState({ root: empty });
  assert.equal(none.kind, "none");
  assert.match(none.detail ?? "", /not a git repository/);
});

test("a checkout whose git cannot be read is still a checkout, and says it could not be compared", async () => {
  const { clone } = world();
  const failing: Git = async (...args) => {
    if (args[0] === "rev-parse") throw new Error("fatal: not a git repository");
    return git(clone, ...args);
  };
  const state = await readUpdateState({ root: clone, git: failing });
  assert.equal(state.kind, "checkout", "the header says unknown instead of drawing nothing");
  assert.equal(state.problem, "git-failed");
  assert.match(state.detail ?? "", /not a git repository/);
});

test("a detached HEAD and a branch with no origin counterpart say why they cannot be compared", async () => {
  const { clone } = world();
  git(clone, "checkout", "-q", "--detach");
  const detached = await readUpdateState({ root: clone });
  assert.equal(detached.problem, "detached");
  assert.equal(detached.behind, 0);
  git(clone, "checkout", "-q", "-b", "지역-브랜치");
  const untracked = await readUpdateState({ root: clone });
  assert.equal(untracked.problem, "no-upstream");
  assert.equal(untracked.branch, "지역-브랜치");
});

test("a fetch that cannot reach origin keeps the last fetch's counts and carries git's words", async () => {
  const { clone } = world();
  git(clone, "remote", "set-url", "origin", join(clone, "없는-원격"));
  const state = await readUpdateState({ root: clone });
  assert.equal(state.problem, undefined, "the refs its last fetch wrote still describe the branch");
  assert.match(state.fetchError ?? "", /없는-원격/, "the message a person reads instead of a silent zero");
});

test("one count stands for the interval, and readers asking at once share one run of git", async () => {
  const { clone } = world();
  const calls: string[] = [];
  let counted = 0;
  const slow: Git = async (...args) => {
    calls.push(args[0]!);
    await new Promise((done) => setTimeout(done, 5));
    return git(clone, ...args);
  };
  const held = createUpdateWatch({ root: clone, git: slow, everyMs: 0 });
  const both = await Promise.all([held.read(), held.read()]);
  assert.equal(both[0], both[1], "one state for both readers");
  assert.equal(calls.filter((call) => call === "rev-list").length, 1, "one count, not one a reader");
  counted = calls.length;
  await held.read();
  assert.ok(calls.length > counted, "with no interval a read counts again");

  const standing = createUpdateWatch({ root: clone, git: slow, everyMs: 60_000 });
  await standing.read();
  const settled = calls.length;
  await standing.read();
  assert.equal(calls.length, settled, "inside the interval a read runs no git at all");
});

test("the parsers read git's own words, and the layers name what an update needs in the order it is done", () => {
  // `rev-list --left-right --count HEAD...origin/dev` prints commits only on HEAD first: that side is ahead.
  assert.deepEqual(parseCounts("0\t3\n"), { ahead: 0, behind: 3 });
  assert.deepEqual(parseCounts("2\t3\n"), { ahead: 2, behind: 3 });
  assert.throws(() => parseCounts(""), /rev-list/);

  assert.deepEqual(parseCommits("abc1234\tfix(core): one\n9abcdef\tfeat: two\n"), [
    { sha: "abc1234", subject: "fix(core): one" },
    { sha: "9abcdef", subject: "feat: two" },
  ]);
  assert.equal(parseCommits(Array.from({ length: 9 }, (_, i) => `s${i}\tsubject ${i}`).join("\n")).length, 5, "five at most");

  const cases: readonly (readonly [readonly string[], readonly string[]])[] = [
    [["pnpm-lock.yaml"], ["deps"]],
    [["pnpm-workspace.yaml"], ["deps"]],
    [["package.json"], ["deps"]],
    [["packages/console/package.json"], ["deps", "console"]],
    [["extensions/messenger/package.json"], ["deps", "restart"]],
    [["packages/console/src/app.tsx"], ["console"]],
    [["packages/core/src/api.ts"], ["restart"]],
    [["packages/host/src/main.ts"], ["restart"]],
    [["packages/extension-api/src/text.ts"], ["restart"]],
    [["extensions/messenger/src/index.ts"], ["restart"]],
    [["docs/examples/pnpm-lock.yaml"], []],
    [["scripts/fixture/pnpm-workspace.yaml"], []],
    [["docs/environments.md", "CHANGELOG.md", "README.md"], []],
    [["pnpm-lock.yaml", "packages/console/src/app.tsx", "packages/core/src/api.ts"], ["deps", "console", "restart"]],
  ];
  for (const [paths, needs] of cases) assert.deepEqual(classifyPaths(paths), needs, paths.join(", "));
});

test("the hour's clock is the checkout's own FETCH_HEAD, which git keeps per worktree", async () => {
  const { clone } = world();
  const worktree = join(clone, "..", "worktree");
  git(clone, "worktree", "add", "-q", worktree, "-b", "wt");
  const first = await readUpdateState({ root: worktree });
  assert.equal(first.problem, "no-upstream", "the new branch has no counterpart yet");
  assert.ok((first.fetchedAt ?? 0) > 0, "the first read in the worktree fetched");
  // A second read inside the hour must not fetch again, which it would if the clock were the clone's common FETCH_HEAD.
  const again = await readUpdateState({ root: worktree });
  assert.equal(again.fetchedAt, first.fetchedAt, "the same fetch's time, not a new one every recount");
});

test("notes include added bullets from any section, join wrapped additions and respect the limit", () => {
  const diff = [
    "--- a/CHANGELOG.md",
    "+++ b/CHANGELOG.md",
    "@@ -4,0 +5,5 @@",
    "+## 0.4.0 — 2026-12-12",
    "+",
    "+- Newly released behaviour",
    "+  with its continuation",
    "+- Another addition",
    "@@ -20,1 +25,1 @@",
    "-- A removed bullet",
    "+- A corrected historical bullet",
    " - Unchanged context",
  ].join("\n");
  assert.deepEqual(addedBullets(diff), ["Newly released behaviour with its continuation", "Another addition", "A corrected historical bullet"]);
  assert.deepEqual(addedBullets(diff, 1), ["Newly released behaviour with its continuation"]);
  assert.deepEqual(addedBullets(""), []);
});

test("an update's layers come from the merge base, so a local commit is not something the update brings", async () => {
  const { seed, clone } = world();
  commit(seed, "저쪽", { "packages/host/src/x.ts": "export const x = 1;\n" });
  git(seed, "push", "-q", "origin", "dev");
  commit(clone, "이쪽", { "packages/console/src/app.tsx": "export const app = 2;\n" });
  const state = await readUpdateState({ root: clone });
  assert.deepEqual(state.needs, ["restart"], "only the remote's own change counts, not this checkout's console work");
});

test("a page older than the packages/console it is built from is owed a build, whatever date the commit carries", async () => {
  const { clone, page } = world();
  const source = join(clone, "packages/console/src/app.tsx");
  mkdirSync(dirname(source), { recursive: true });
  writeFileSync(source, "export const app = 2;\n");
  // The pull rewrote the source now; the page was built before it. No commit of the tree is newer than the page.
  utimesSync(page, new Date(HOUR_AGO), new Date(HOUR_AGO));
  const state = await readUpdateState({ root: clone });
  assert.equal(state.buildOwed, true, "the source on disk is newer than the page on disk");
});

test("git that fails while counting ends the read with its words instead of throwing", async () => {
  const { clone } = world();
  const failing: Git = async (...args) => {
    if (args[0] === "rev-list") throw new Error("fatal: bad object HEAD...origin/dev");
    return git(clone, ...args);
  };
  const state = await readUpdateState({ root: clone, git: failing });
  assert.equal(state.problem, "git-failed");
  assert.match(state.detail ?? "", /bad object/);
  assert.equal(state.installOwed, false, "the local facts are still read");
});
