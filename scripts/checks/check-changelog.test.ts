import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { checkChangelog } from "./check-changelog.ts";
import { changelog, fixtureRepo, rootManifest, type Fixture } from "../release-fixture.ts";

// The gate is a git read, so these run against a real repository with real tags: a mocked `git show` would only test
// the mock. Each test builds its own, and every one is removed afterwards.

const fixtures: Fixture[] = [];
after(() => {
  for (const fixture of fixtures) fixture.remove();
});

function repo(): Fixture {
  const fixture = fixtureRepo();
  fixtures.push(fixture);
  return fixture;
}

const RELEASED = changelog([
  { heading: "## 0.2.0 — 2026-11-30", body: "### Added\n\n- the second release" },
  { heading: "## 0.1.0 — 2026-11-17", body: "### Added\n\n- the first release" },
]);

/** A repository released at `v0.2.0`, with CHANGELOG.md as the tag holds it. */
function released(): Fixture {
  const fixture = repo();
  fixture.commit("Release v0.2.0", { "package.json": rootManifest("0.2.0"), "CHANGELOG.md": RELEASED });
  fixture.tag("v0.2.0");
  return fixture;
}

test("the released file unchanged passes: the green case a merge has to keep", () => {
  const fixture = released();
  const result = checkChangelog(fixture.root);
  assert.deepEqual(result.problems, []);
  assert.equal(result.tag, "v0.2.0");
});

test("a line added under a released heading fails: the accident the gate exists for", () => {
  const fixture = released();
  // The line lands at the end of the file, which is inside the last released section: exactly what a merge does.
  writeFileSync(join(fixture.root, "CHANGELOG.md"), `${RELEASED}\n### Fixed\n\n- a line that landed under a release\n`);
  const problems = checkChangelog(fixture.root).problems.join("\n");
  assert.match(problems, /the 0\.1\.0 section differs from v0\.2\.0/);
  assert.match(problems, /\+ 0\.1\.0: - a line that landed under a release/);
});

test("a released heading's date changed fails", () => {
  const fixture = released();
  writeFileSync(join(fixture.root, "CHANGELOG.md"), RELEASED.replace("## 0.2.0 — 2026-11-30", "## 0.2.0 — 2026-12-01"));
  const problems = checkChangelog(fixture.root).problems.join("\n");
  assert.match(problems, /the 0\.2\.0 section differs from v0\.2\.0/);
});

test("a heading written in another form fails as a heading no gate can read", () => {
  const fixture = released();
  // The pi form: bracket and hyphen. A file that adopts it must do so everywhere, and this is what says so.
  writeFileSync(join(fixture.root, "CHANGELOG.md"), RELEASED.replace("## 0.2.0 — 2026-11-30", "## [0.2.0] - 2026-11-30"));
  const problems = checkChangelog(fixture.root).problems.join("\n");
  assert.match(problems, /em dash U\+2014/);
});

test("a new section above the released ones passes: preparing a release is the normal change", () => {
  const fixture = released();
  const next = changelog([
    { heading: "## Unreleased", body: "### Added\n\n- the next release" },
    { heading: "## 0.3.0 — 2026-12-15", body: "### Added\n\n- two new things" },
    { heading: "## 0.2.0 — 2026-11-30", body: "### Added\n\n- the second release" },
    { heading: "## 0.1.0 — 2026-11-17", body: "### Added\n\n- the first release" },
  ]);
  writeFileSync(join(fixture.root, "CHANGELOG.md"), next);
  assert.deepEqual(checkChangelog(fixture.root).problems, []);
});

test("a checkout with no release tag says so instead of passing: a missing tag is not a green run", () => {
  const fixture = repo();
  fixture.commit("a commit with no tag", { "package.json": rootManifest("0.0.0"), "CHANGELOG.md": "# Changelog\n" });
  const result = checkChangelog(fixture.root);
  assert.equal(result.missingTag, true);
  assert.match(result.problems.length === 0 ? "missing" : "", /missing/, "a missing tag is its own exit code, not a problem list");
});

test("the newest release tag is chosen by version, not by creation: a later patch still sorts last", () => {
  const fixture = repo();
  fixture.commit("Release v0.9.0", { "package.json": rootManifest("0.9.0"), "CHANGELOG.md": changelog([{ heading: "## 0.9.0 — 2026-11-01", body: "- nine" }]) });
  fixture.tag("v0.9.0");
  fixture.commit("Release v0.10.0", { "package.json": rootManifest("0.10.0"), "CHANGELOG.md": changelog([{ heading: "## 0.10.0 — 2026-11-10", body: "- ten" }, { heading: "## 0.9.0 — 2026-11-01", body: "- nine" }]) });
  fixture.tag("v0.10.0");
  // An older version tagged afterwards (a patch cut from an old branch) must not become "the newest".
  fixture.git(["tag", "v0.8.1", "HEAD~1"]);
  const result = checkChangelog(fixture.root);
  assert.equal(result.tag, "v0.10.0");
  assert.deepEqual(result.problems, []);
});

test("a tag that published no CHANGELOG.md passes with a note: there is no released text to hold", () => {
  const fixture = repo();
  fixture.commit("Release v0.1.0", { "package.json": rootManifest("0.1.0") });
  fixture.tag("v0.1.0");
  const result = checkChangelog(fixture.root);
  assert.deepEqual(result.problems, []);
  assert.match(result.notes.join("\n"), /carries no CHANGELOG\.md/);
});

test("an explicit missing release tag fails even when a branch has that name (#110)", () => {
  const fixture = released();
  fixture.git(["branch", "v0.3.0"]);
  const cli = fileURLToPath(new URL("./check-changelog.ts", import.meta.url));
  for (const tag of ["v0.3.0", "v0.4.0"]) {
    const result = spawnSync(process.execPath, [cli, "--root", fixture.root, "--tag", tag], { encoding: "utf8" });
    assert.equal(result.status, 1, `${result.stdout}${result.stderr}`);
    assert.ok(result.stderr.includes(`${tag} is not in this checkout`), result.stderr);
  }
});

test("a tag whose own version heading is missing passes but says so: v0.2.0's shape", () => {
  const fixture = repo();
  const noHeading = changelog([{ heading: "## Unreleased", body: "### Added\n\n- what 0.2.0 shipped" }]);
  fixture.commit("a tag cut before its notes were recorded", { "package.json": rootManifest("0.0.0"), "CHANGELOG.md": noHeading });
  fixture.tag("v0.2.0");
  const result = checkChangelog(fixture.root);
  assert.deepEqual(result.problems, []);
  assert.match(result.notes.join("\n"), /no "## 0\.2\.0" heading/);
});

test("a working tag in the repository is not a release and is never compared", () => {
  const fixture = released();
  fixture.git(["tag", "adr-archive"]);
  fixture.git(["tag", "roles-r-3daef0f"]);
  assert.equal(checkChangelog(fixture.root).tag, "v0.2.0");
});

test("a specific tag can be checked: --tag is how a re-check of one release runs", () => {
  const fixture = repo();
  fixture.commit("Release v0.1.0", { "package.json": rootManifest("0.1.0"), "CHANGELOG.md": changelog([{ heading: "## 0.1.0 — 2026-11-17", body: "- one" }]) });
  fixture.tag("v0.1.0");
  const newer = changelog([{ heading: "## 0.2.0 — 2026-11-30", body: "- two" }, { heading: "## 0.1.0 — 2026-11-17", body: "- one, edited" }]);
  fixture.commit("Release v0.2.0", { "package.json": rootManifest("0.2.0"), "CHANGELOG.md": newer });
  fixture.tag("v0.2.0");
  // Against the newest tag nothing is wrong: 0.1.0 changed before 0.2.0 was cut, and v0.2.0 published it that way.
  assert.deepEqual(checkChangelog(fixture.root).problems, []);
  // Against v0.1.0 the same text is an edit to what that release said.
  assert.match(checkChangelog(fixture.root, "v0.1.0").problems.join("\n"), /the 0\.1\.0 section differs from v0\.1\.0/);
});

test("a section recorded after its tag passes: a missing release section can still be added, honestly", () => {
  // v0.2.0's shape: its notes stayed under Unreleased and no heading for it exists. A later commit that records the
  // section adds a heading the tag did not publish, which the gate permits — that is also why `check-release.ts` can
  // still refuse the tag, which is unchanged by the commit.
  const fixture = repo();
  const asReleased = changelog([
    { heading: "## Unreleased", body: "### Added\n\n- what 0.2.0 shipped" },
    { heading: "## 0.1.0 — 2026-11-17", body: "### Added\n\n- the first release" },
  ]);
  fixture.commit("the v0.2.0 commit", { "package.json": rootManifest("0.0.0"), "CHANGELOG.md": asReleased });
  fixture.tag("v0.2.0");
  assert.deepEqual(checkChangelog(fixture.root).problems, []);
  const recorded = changelog([
    { heading: "## Unreleased", body: "### Added\n\n- what 0.3.0 will ship" },
    { heading: "## 0.2.0 — 2026-11-30", body: "### Added\n\n- what 0.2.0 shipped" },
    { heading: "## 0.1.0 — 2026-11-17", body: "### Added\n\n- the first release" },
  ]);
  fixture.commit("record the 0.2.0 section", { "CHANGELOG.md": recorded });
  assert.deepEqual(checkChangelog(fixture.root).problems, []);
});

test("run from a git hook, the fixture and the gate touch only the fixture: GIT_DIR is not followed", () => {
  // The pre-commit hook exports GIT_DIR; a fixture that followed it would commit and tag into the real repository.
  const outer = repo();
  outer.commit("the repository a hook runs for", { "README.md": "outer\n" });
  const before = outer.git(["rev-parse", "HEAD"]);
  const saved = { dir: process.env.GIT_DIR, index: process.env.GIT_INDEX_FILE };
  process.env.GIT_DIR = join(outer.root, ".git");
  process.env.GIT_INDEX_FILE = join(outer.root, ".git", "index");
  try {
    const inner = released();
    assert.equal(checkChangelog(inner.root).tag, "v0.2.0");
  } finally {
    if (saved.dir === undefined) delete process.env.GIT_DIR;
    else process.env.GIT_DIR = saved.dir;
    if (saved.index === undefined) delete process.env.GIT_INDEX_FILE;
    else process.env.GIT_INDEX_FILE = saved.index;
  }
  assert.equal(outer.git(["rev-parse", "HEAD"]), before, "the outer repository gained no commit");
  assert.equal(outer.git(["tag", "-l"]), "", "the outer repository gained no tag");
});

/** v0.2.0's real shape: the tag has no 0.2.0 section, and main recorded one after it (#96). */
function recordedAfterTag(): Fixture {
  const fixture = repo();
  const atTag = changelog([
    { heading: "## Unreleased", body: "### Added\n\n- what 0.2.0 shipped" },
    { heading: "## 0.1.0 — 2026-11-17", body: "### Added\n\n- the first release" },
  ]);
  fixture.commit("the v0.2.0 commit", { "package.json": rootManifest("0.0.0"), "CHANGELOG.md": atTag });
  fixture.tag("v0.2.0");
  const recorded = changelog([
    { heading: "## Unreleased", body: "" },
    { heading: "## 0.2.0 — 2026-11-30", body: "### Changed\n\n- what 0.2.0 shipped" },
    { heading: "## 0.1.0 — 2026-11-17", body: "### Added\n\n- the first release" },
  ]);
  fixture.commit("Record the v0.2.0 release in the changelog", { "CHANGELOG.md": recorded });
  fixture.git(["branch", "base"]);
  return fixture;
}

test("a section recorded after its tag is held by --base: a merge that lands a line under it fails", () => {
  // What happened while rebasing this very change: git's merge put new Unreleased lines under `## 0.2.0`.
  const fixture = recordedAfterTag();
  const text = readFileSync(join(fixture.root, "CHANGELOG.md"), "utf8");
  writeFileSync(join(fixture.root, "CHANGELOG.md"), text.replace("- what 0.2.0 shipped", "- what 0.2.0 shipped\n- a new line landed here by a merge"));
  assert.deepEqual(checkChangelog(fixture.root).problems, [], "the tag alone cannot see it: v0.2.0 published no 0.2.0 section");
  const problems = checkChangelog(fixture.root, undefined, "base").problems.join("\n");
  assert.match(problems, /the 0\.2\.0 section differs from base/);
  assert.match(problems, /\+ 0\.2\.0: - a new line landed here by a merge/);
});

test("--base passes when the base's released sections are intact, and says which sections it held", () => {
  const fixture = recordedAfterTag();
  const result = checkChangelog(fixture.root, undefined, "base");
  assert.deepEqual(result.problems, []);
  assert.match(result.notes.join("\n"), /held by base as well, recorded after their tag: 0\.2\.0/);
});

test("--base lets a section recorded after its tag give up lines the tag never carried, moved to a newer section", () => {
  // #66 and #67 landed their lines under `## 0.2.0` after v0.2.0, which never shipped them; the record is corrected by
  // moving them to the next release, and only that move passes.
  const fixture = recordedAfterTag();
  const path = join(fixture.root, "CHANGELOG.md");
  const recorded = readFileSync(path, "utf8").replace("- what 0.2.0 shipped", "- what 0.2.0 shipped\n- a later fix that landed here");
  fixture.commit("a later fix lands under 0.2.0", { "CHANGELOG.md": recorded });
  fixture.git(["branch", "--force", "base"]);
  const moved = recorded
    .replace("\n- a later fix that landed here", "")
    .replace("## 0.2.0 —", "## 0.3.0 — 2026-12-01\n\n### Fixed\n\n- a later fix that landed here\n\n## 0.2.0 —");
  writeFileSync(path, moved);
  const result = checkChangelog(fixture.root, undefined, "base");
  assert.deepEqual(result.problems, []);
  assert.match(result.notes.join("\n"), /0\.2\.0 gives up 1 line\(s\) its tag never carried.*a later fix that landed here/);
  writeFileSync(path, recorded.replace("\n- a later fix that landed here", ""));
  assert.match(checkChangelog(fixture.root, undefined, "base").problems.join("\n"), /- 0\.2\.0: - a later fix that landed here/, "deleted, not moved: still a change");
  writeFileSync(path, moved.replace("- what 0.2.0 shipped\n", "").replace("- a later fix that landed here", "- a later fix that landed here\n- what 0.2.0 shipped"));
  assert.match(checkChangelog(fixture.root, undefined, "base").problems.join("\n"), /the 0\.2\.0 section differs from base/, "a line the tag carried stays");
});

test("--base reports a section the tag already published once, not twice", () => {
  const fixture = recordedAfterTag();
  const text = readFileSync(join(fixture.root, "CHANGELOG.md"), "utf8");
  writeFileSync(join(fixture.root, "CHANGELOG.md"), text.replace("- the first release", "- the first release, reworded"));
  const problems = checkChangelog(fixture.root, undefined, "base").problems;
  assert.equal(problems.filter((line) => /the 0\.1\.0 section differs/.test(line)).length, 1, problems.join("\n"));
});

test("--base that is not in the checkout fails, and a new branch's all-zero base is a note", () => {
  const fixture = recordedAfterTag();
  assert.match(checkChangelog(fixture.root, undefined, "origin/nowhere").problems.join("\n"), /is not in this checkout/);
  const fresh = checkChangelog(fixture.root, undefined, "0".repeat(40));
  assert.deepEqual(fresh.problems, []);
  assert.match(fresh.notes.join("\n"), /no base commit/);
});

test("a directory that is not a git repository fails loudly rather than reading as clean", () => {
  const fixture = repo();
  const bare = join(fixture.root, "not-a-repository");
  mkdirSync(bare, { recursive: true });
  const result = checkChangelog(bare);
  assert.equal(result.missingTag, true, "no tag is the only honest answer there");
});
