// The update check against real git: a clone and a bare remote beside it, so the parsing, the hourly fetch, the layers
// an update needs and the two things a checkout owes are the ones git and the file system really report.

import assert from "node:assert/strict";
import { addedBullets } from "../src/update/versions.ts";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { planUpdate } from "../src/update/plan.ts";
import {
  channelOf,
  classifyPaths,
  createUpdateWatch,
  FETCH_EVERY_MS,
  installedRelease,
  parseCommits,
  parseCounts,
  readUpdateState,
  runningVersion,
  takeUpdateLock,
  type Git,
} from "../src/panels/update-check.ts";

const dir = realpathSync(mkdtempSync(join(tmpdir(), "pivot-update-")));
after(() => rmSync(dir, { recursive: true, force: true }));

test("a heartbeat keeps a long apply exclusive beyond the original expiry", async (t) => {
  const path = join(dir, "long.lock");
  const start = Date.now();
  t.mock.timers.enable({ apis: ["Date"], now: start });
  const writer = await takeUpdateLock(path, start);
  assert.ok(writer.taken);
  t.mock.timers.tick(590_000);
  await writer.refresh();
  t.mock.timers.tick(11_000);
  assert.equal((await takeUpdateLock(path, Date.now())).taken, false);
  await writer.release();
});

test("only one contender takes an expired lock and its predecessor cannot renew or release it", async () => {
  const path = join(dir, "expired.lock");
  const start = Date.now();
  const old = await takeUpdateLock(path, start);
  assert.ok(old.taken);
  const at = start + 601_000;
  const contenders = await Promise.all(Array.from({ length: 8 }, () => takeUpdateLock(path, at)));
  assert.equal(contenders.filter((lock) => lock.taken).length, 1);
  await old.refresh(at + 590_000);
  assert.equal((await takeUpdateLock(path, at + 1)).taken, false);
  await old.release();
  assert.equal((await takeUpdateLock(path, at + 2)).taken, false);
  const next = await takeUpdateLock(path, at + 601_000);
  assert.ok(next.taken, "the former owner did not extend the replacement lease");
  await Promise.all(contenders.map((lock) => lock.release()));
  await next.release();
});

// Run from a git hook, GIT_DIR and its kin point at the repository being committed: every fixture command would then
// commit into it. The fixtures run with none of them (this file runs in its own process).
for (const key of Object.keys(process.env)) if (key.startsWith("GIT_")) delete process.env[key];
// Keep non-repository fixtures isolated even when TMPDIR is inside a checkout.
process.env.GIT_CEILING_DIRECTORIES = dir;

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
    "package.json": `${JSON.stringify({ name: "pivot", version: "0.4.3" }, null, 2)}\n`,
    "pnpm-lock.yaml": LOCK,
    "CHANGELOG.md": "# Changelog\n\n## Unreleased\n\n- 기존 항목\n",
    // What the checkout's own files leave out of `git status`, as Pivot's `.gitignore` does: an install and a page build
    // write untracked files, and neither makes the tree dirty.
    ".gitignore": "node_modules/\npackages/console/dist/\n",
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
  // The channel is what an update follows, not the branch the checkout happens to sit on: `auto` would follow dev here.
  const state = await readUpdateState({ root: clone, channel: "main", now: () => Date.now() + FETCH_EVERY_MS + 1_000 });
  assert.equal(state.channel, "main");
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

test("a catalog newer than the published page leaves a build owed", async () => {
  const { clone, page } = world();
  utimesSync(page, new Date(HOUR_AGO), new Date(HOUR_AGO));
  commit(clone, "catalog", { "packages/a2ui/src/catalogs.ts": "export const catalog = 2;\n" });
  assert.equal((await readUpdateState({ root: clone })).buildOwed, true);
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
  assert.equal(release.channel, "main", "a release installation follows main, whatever a checkout would");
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

test("deletions and both sides of renames contribute even with unusual filenames", async () => {
  const { seed, clone } = world();
  commit(seed, "baseline", { "extensions/x/src/old.ts": "same", "packages/console/src/gone.ts": "gone" });
  git(seed, "push", "-q", "origin", "dev");
  git(clone, "pull", "--ff-only");
  git(seed, "mv", "extensions/x/src/old.ts", "한글\nunknown");
  git(seed, "rm", "packages/console/src/gone.ts");
  git(seed, "commit", "-qm", "move and delete");
  git(seed, "push", "-q", "origin", "dev");
  git(clone, "fetch", "-q", "origin");
  const state = await readUpdateState({ root: clone });
  assert.deepEqual(state.needs, ["console", "reload"]);
  assert.equal(state.block, "unknown");
  assert.deepEqual(state.planHolds, [{ block: "unknown", paths: ["한글\nunknown"] }]);
});

test("both inputs accumulate compatibility blocks and plan install independently of activation", () => {
  for (const source of ["checkout", "watcher"] as const) {
    const input = { source, active: { installOwed: false }, target: { runtimeDependenciesChanged: false } };
    const paths = ["packages/host/src/storage.ts", "packages/host/src/supervisor.ts", "packages/host/src/supervisor-protocol.ts", "new/runtime", "pnpm-lock.yaml"];
    const plan = planUpdate({ ...input, paths });
    assert.deepEqual(plan.blocks, ["schema", "supervisor", "protocol", "unknown"]);
    assert.deepEqual(plan.needs, ["deps"]);
    const mixed = ["extensions/x/src/index.ts", "packages/console/src/app.tsx"];
    assert.deepEqual(planUpdate({ ...input, paths: mixed }).needs, ["console", "reload"]);
    for (const target of [{ extensionContractChanged: true }, { runtimeDependenciesChanged: true }]) {
      assert.deepEqual(planUpdate({ ...input, target, paths: mixed }).needs, ["console", "restart"]);
    }
  }
});

test("editing the schema of a report body or the settings file is a core change, not a database hold", () => {
  for (const path of ["packages/core/src/report-parts-schema.ts", "packages/core/src/surface-schema.ts", "packages/host/src/config-schema.ts"]) {
    const plan = planUpdate({ source: "checkout", paths: [path], active: { installOwed: false }, target: {} });
    assert.deepEqual(plan.blocks, [], path);
    assert.deepEqual(plan.holds, [], path);
    assert.deepEqual(plan.needs, ["restart"], path);
  }
});

test("no file named for a validation schema is ever a database hold, wherever it sits", () => {
  for (const path of ["packages/core/src/schema.ts", "packages/core/src/report-surface-schema.ts", "packages/host/src/new-schema.ts", "extensions/x/src/settings-schema.ts"]) {
    const plan = planUpdate({ source: "watcher", paths: [path], active: { installOwed: false }, target: {} });
    assert.deepEqual(plan.blocks, [], path);
  }
});

test("a storage or migration change is still held as a database change", () => {
  for (const path of ["packages/host/src/storage.ts", "packages/host/src/migrate.ts", "packages/host/src/cli/migrate-cli.ts", "packages/core/src/migrate-inbox.ts"]) {
    const plan = planUpdate({ source: "watcher", paths: [path], active: { installOwed: false }, target: {} });
    assert.deepEqual(plan.blocks, ["schema"], path);
    assert.deepEqual(plan.holds, [{ block: "schema", paths: [path] }], path);
  }
});

test("a dev branch without its origin tracking ref cannot be updated", async () => {
  const { clone } = world();
  git(clone, "branch", "--unset-upstream");
  assert.equal((await readUpdateState({ root: clone })).block, "not-tracking");
});

test("a detached HEAD, and a branch that is not the channel's, each say what stops an update", async () => {
  const { clone } = world();
  git(clone, "checkout", "-q", "--detach");
  const detached = await readUpdateState({ root: clone });
  assert.equal(detached.problem, "detached", "nothing to compare this tree's own branch with");
  assert.equal(detached.block, "detached", "and nothing to merge into");
  assert.equal(detached.behind, 0);
  // A Ticket's worktree sits on its own branch: the count against the channel is still what the popover shows, while an
  // in-place update would move a branch nobody asked it to.
  git(clone, "checkout", "-q", "-b", "지역-브랜치");
  const elsewhere = await readUpdateState({ root: clone });
  assert.equal(elsewhere.problem, undefined, "the channel branch is what is compared, so the count is read");
  assert.equal(elsewhere.branch, "지역-브랜치");
  assert.equal(elsewhere.block, "other-branch");
});

test("local changes and commits of the checkout's own each stop an in-place update", async () => {
  const { seed, clone } = world();
  commit(seed, "저쪽", { "packages/core/src/api.ts": "export const api = 1;\n" });
  git(seed, "push", "-q", "origin", "dev");
  writeFileSync(join(clone, "README.md"), "edited by hand\n");
  const dirty = await readUpdateState({ root: clone });
  assert.equal(dirty.block, "dirty", "a fast-forward over an edited file is not what a person asked for");
  assert.equal(dirty.behind, 1, "the count is still read, so the popover can say what is coming");
  writeFileSync(join(clone, "README.md"), "v1\n");
  assert.equal((await readUpdateState({ root: clone })).block, undefined, "the edit is gone, so only origin is ahead");
  commit(clone, "이쪽", { "packages/host/src/y.ts": "export const y = 1;\n" });
  const diverged = await readUpdateState({ root: clone });
  assert.equal(diverged.block, "diverged");
});

test("a fetch that cannot reach origin keeps the last fetch's counts and carries git's words", async () => {
  const { clone } = world();
  git(clone, "remote", "set-url", "origin", join(clone, "없는-원격"));
  const state = await readUpdateState({ root: clone });
  assert.equal(state.problem, undefined, "the refs its last fetch wrote still describe the branch");
  assert.equal(state.block, "git-failed");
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
    [["pnpm-lock.yaml"], ["deps", "restart"]],
    [["pnpm-workspace.yaml"], ["deps", "restart"]],
    [["package.json"], ["deps", "restart"]],
    [["packages/console/package.json"], ["deps", "console"]],
    [["extensions/messenger/package.json"], ["deps", "restart"]],
    [["packages/console/src/app.tsx"], ["console"]],
    [["packages/core/src/api.ts"], ["restart"]],
    [["packages/host/src/main.ts"], ["restart"]],
    [["packages/extension-api/src/text.ts"], ["restart"]],
    [["extensions/messenger/src/index.ts"], ["reload"]],
    [["packages/console/src/app.tsx", "extensions/x/src/index.ts"], ["console", "reload"]],
    [["packages/console/test/ui.ts", "extensions/x/test/a.ts", "packages/core/src/a.test.ts", "packages/e2e/src/world.ts"], []],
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
  assert.equal(first.block, "other-branch", "a worktree on its own branch is not where an update lands");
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

test("the three versions are told apart, so a current checkout that runs older code says a restart is what it needs", async () => {
  const { seed, clone } = world();
  commit(seed, "두 번째", { "package.json": `${JSON.stringify({ name: "pivot", version: "0.5.0" }, null, 2)}\n` });
  git(seed, "push", "-q", "origin", "dev");
  const booted = await runningVersion(clone);
  assert.equal(booted.version, "0.4.3");
  assert.match(booted.commit ?? "", /^[0-9a-f]{40}$/);
  // The pull a person made by hand: the files are current, and the process that runs them was started before it.
  git(clone, "pull", "-q", "--ff-only");
  const state = await readUpdateState({ root: clone, running: booted });
  assert.equal(state.behind, 0);
  assert.deepEqual(
    { local: state.versions.installed?.version, remote: state.versions.newest?.version, running: state.versions.running?.version },
    { local: "0.5.0", remote: "0.5.0", running: "0.4.3" },
    "what the channel holds, what is here, and what this process runs",
  );
  assert.equal(state.restartNeeded, true, "an update is not what this needs: the code on disk is not what runs");
  // A process started from the same commit needs no restart.
  const head = git(clone, "rev-parse", "HEAD");
  const fresh = await readUpdateState({ root: clone, running: { version: "0.5.0", commit: head, startedAt: 0 } });
  assert.equal(fresh.restartNeeded, false);
});

test("a channel follows the installation's form unless a person names one", async () => {
  assert.equal(channelOf("release"), "main", "a release installation ships from main");
  assert.equal(channelOf("checkout"), "dev", "a checkout follows dev");
  assert.equal(channelOf("checkout", "main"), "main", "update.channel names one outright");
  assert.equal(channelOf("none"), "dev");
});

test("a channel origin does not carry says so instead of counting nothing", async () => {
  const { clone } = world();
  const state = await readUpdateState({ root: clone, channel: "main" });
  assert.equal(state.problem, "no-channel", "no origin/main, so there is nothing to compare with");
  assert.equal(state.block, "no-channel");
  assert.equal(state.commits.length, 0);
});

test("a release installation compares its installed tag with the newest published release", async () => {
  const { root, clone } = world();
  writeFileSync(join(clone, "pivot-release.json"), `${JSON.stringify({ format: 1, tag: "v0.4.3", oid: "a".repeat(40), commit: "b".repeat(40), sha256: "c".repeat(64) }, null, 2)}\n`);
  const installed = await installedRelease(clone);
  assert.deepEqual({ version: installed?.version, tag: installed?.tag }, { version: "0.4.3", tag: "v0.4.3" });
  const newer = await readUpdateState({ root: clone, channel: "auto", newest: async () => ({ version: "0.4.5", tag: "v0.4.5" }) });
  assert.equal(newer.kind, "release");
  assert.equal(newer.channel, "main");
  assert.equal(newer.versions.newest?.tag, "v0.4.5", "the main channel's published release");
  assert.equal(newer.versions.installed?.tag, "v0.4.3");
  // A boot from the installed tag needs no restart; one from an older tag does.
  const fromInstalled = await readUpdateState({ root: clone, running: { tag: "v0.4.3", version: "0.4.3", commit: "b".repeat(40), startedAt: 0 } });
  assert.equal(fromInstalled.restartNeeded, false);
  const fromOlder = await readUpdateState({ root: clone, running: { tag: "v0.4.2", version: "0.4.2", commit: "d".repeat(40), startedAt: 0 } });
  assert.equal(fromOlder.restartNeeded, true);
  const unknown = await readUpdateState({ root: join(root, "clone") });
  assert.equal(unknown.versions.newest, undefined, "with no read of the published set, nothing is claimed");
});
