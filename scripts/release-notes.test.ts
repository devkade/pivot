import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { changelog, fixtureRepo, rootManifest, type Fixture } from "./release-fixture.ts";
import { releaseNotes } from "./release-notes.ts";

const fixtures: Fixture[] = [];
after(() => {
  for (const fixture of fixtures) fixture.remove();
});

function repo(): Fixture {
  const fixture = fixtureRepo();
  fixtures.push(fixture);
  return fixture;
}

const CHANGELOG = changelog([
  { heading: "## Unreleased", body: "" },
  { heading: "## 0.2.0 — 2026-11-30", body: "### Added\n\n- the second release\n\n### Fixed\n\n- one fix" },
  { heading: "## 0.1.0 — 2026-11-17", body: "### Added\n\n- the first release" },
]);

/** A repository released at v0.2.0 with the file above. */
function released(): Fixture {
  const fixture = repo();
  fixture.commit("Release v0.2.0", { "package.json": rootManifest("0.2.0"), "CHANGELOG.md": CHANGELOG });
  fixture.tag("v0.2.0");
  return fixture;
}

test("one version's section is printed whole, heading and body, and nothing of its neighbours", () => {
  const fixture = released();
  const notes = releaseNotes(fixture.root, { version: "0.2.0" });
  assert.equal(notes.version, "0.2.0");
  assert.equal(notes.text, "## 0.2.0 — 2026-11-30\n\n### Added\n\n- the second release\n\n### Fixed\n\n- one fix");
  assert.doesNotMatch(notes.text ?? "", /0\.1\.0/);
});

test("--body drops the heading: what a Discord post reads", () => {
  const fixture = released();
  const notes = releaseNotes(fixture.root, { version: "0.2.0", body: true });
  assert.equal(notes.text, "### Added\n\n- the second release\n\n### Fixed\n\n- one fix");
});

test("reading from a tag prints what that release published, not what the tree says now", () => {
  const fixture = released();
  // A later edit to the released section (the accident the changelog gate catches) must not change the notes the tag
  // stands for: a release announcement describes the release, not the working tree.
  fixture.commit("an edit nobody should have made", { "CHANGELOG.md": CHANGELOG.replace("- one fix", "- one fix, reworded") });
  const fromTag = releaseNotes(fixture.root, { tag: "v0.2.0" });
  assert.match(fromTag.text ?? "", /- one fix$/);
  const fromTree = releaseNotes(fixture.root, { version: "0.2.0" });
  assert.match(fromTree.text ?? "", /- one fix, reworded/);
});

test("--tag with no --version takes the version from the tag name", () => {
  const fixture = released();
  assert.equal(releaseNotes(fixture.root, { tag: "v0.2.0" }).version, "0.2.0");
});

test("the newest release tag is the default when nothing names a version", () => {
  const fixture = released();
  assert.equal(releaseNotes(fixture.root).version, "0.2.0");
});

test("a version the file does not have fails with the ones it does: a typo is not an empty announcement", () => {
  const fixture = released();
  const notes = releaseNotes(fixture.root, { version: "0.9.9" });
  assert.equal(notes.text, undefined);
  assert.match(notes.failure ?? "", /has no "## 0\.9\.9 — <date>" section; it has 0\.2\.0, 0\.1\.0/);
});

test("a tag that is not in the checkout is its own failure: the notes would be silently empty otherwise", () => {
  const fixture = released();
  const notes = releaseNotes(fixture.root, { tag: "v9.9.9" });
  assert.equal(notes.missingTag, true);
  assert.match(notes.failure ?? "", /carries no CHANGELOG\.md/);
});

test("a working tag is refused by name", () => {
  const fixture = released();
  fixture.git(["tag", "adr-archive"]);
  assert.match(releaseNotes(fixture.root, { tag: "adr-archive" }).failure ?? "", /not a release tag/);
});

test("the CLI writes the file when --out is given, and the file holds the section", () => {
  const fixture = released();
  const out = join(fixture.root, "notes.md");
  execFileSync(process.execPath, ["./scripts/release-notes.ts", "--root", fixture.root, "--tag", "v0.2.0", "--out", out], { encoding: "utf8" });
  assert.match(readFileSync(out, "utf8"), /^## 0\.2\.0 — 2026-11-30\n/);
});
