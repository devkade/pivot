import assert from "node:assert/strict";
import { after, test } from "node:test";
import { previousRelease } from "./check-release.ts";
import { checkRelease, isLinkedPin } from "./check-release.ts";
import { changelog, fixtureRepo, rootManifest, workspaceManifest, type Fixture } from "../release-fixture.ts";
import { versionOfTag } from "../release-git.ts";

// A real repository per test: the check reads the tag's own files, so a mocked `git show` would only test the mock.

const fixtures: Fixture[] = [];
after(() => {
  for (const fixture of fixtures) fixture.remove();
});

function repo(): Fixture {
  const fixture = fixtureRepo();
  fixtures.push(fixture);
  return fixture;
}

const CHANGELOG_0_1 = changelog([{ heading: "## 0.1.0 — 2026-11-17", body: "### Added\n\n- the first release" }]);
const CHANGELOG_0_2 = changelog([
  { heading: "## Unreleased", body: "" },
  { heading: "## 0.2.0 — 2026-11-30", body: "### Added\n\n- the second release" },
  { heading: "## 0.1.0 — 2026-11-17", body: "### Added\n\n- the first release" },
]);

/** The tree a release commit leaves: every version raised, the `@pivot/*` pins pointing into it, the section added above the last. */
function releaseFiles(version: string, changelogText: string): Record<string, string> {
  return {
    "package.json": rootManifest(version),
    "packages/core/package.json": workspaceManifest("@pivot/core", version),
    "packages/host/package.json": workspaceManifest("@pivot/host", version, { "@pivot/core": "workspace:*" }),
    "CHANGELOG.md": changelogText,
  };
}

function releasedFirst(): Fixture {
  const fixture = repo();
  fixture.commit("Release v0.1.0", releaseFiles("0.1.0", CHANGELOG_0_1));
  fixture.tag("v0.1.0");
  return fixture;
}

test("a proper release tag passes every check", () => {
  const fixture = releasedFirst();
  fixture.commit("Release v0.2.0", releaseFiles("0.2.0", CHANGELOG_0_2));
  fixture.tag("v0.2.0");
  const result = checkRelease(fixture.root, "v0.2.0");
  assert.deepEqual(result.problems, []);
  assert.equal(result.tag, "v0.2.0");
});

test("a tag cut from a tree that still says 0.0.0 fails: v0.1.0 and v0.2.0's shape", () => {
  const fixture = repo();
  fixture.commit("Release v0.2.0", releaseFiles("0.0.0", CHANGELOG_0_2));
  fixture.tag("v0.2.0");
  const problems = checkRelease(fixture.root, "v0.2.0").problems.join("\n");
  assert.match(problems, /package\.json at v0\.2\.0 says 0\.0\.0, the tag says 0\.2\.0/);
  assert.match(problems, /packages\/host\/package\.json at v0\.2\.0 says 0\.0\.0/);
});

test("a workspace raised without the pin that names it fails: the 404 a deploy would stop on", () => {
  const fixture = repo();
  fixture.commit("Release v0.2.0", {
    ...releaseFiles("0.2.0", CHANGELOG_0_2),
    "packages/host/package.json": workspaceManifest("@pivot/host", "0.2.0", { "@pivot/core": "0.0.0" }),
  });
  fixture.tag("v0.2.0");
  assert.match(checkRelease(fixture.root, "v0.2.0").problems.join("\n"), /pins @pivot\/core@0\.0\.0; the tag's version is 0\.2\.0/);
});

test("an exact pin still passes at an npm-era tag, which carries no workspace file", () => {
  const fixture = repo();
  fixture.commit("Release v0.2.0", {
    ...releaseFiles("0.2.0", CHANGELOG_0_2),
    "packages/host/package.json": workspaceManifest("@pivot/host", "0.2.0", { "@pivot/core": "0.2.0" }),
  });
  fixture.tag("v0.2.0");
  const result = checkRelease(fixture.root, "v0.2.0");
  assert.deepEqual(result.problems, []);
});

test("an exact pin still passes at a tag that set linkWorkspacePackages: the v0.3.0 and v0.3.1 shape", () => {
  const fixture = repo();
  fixture.commit("Release v0.2.0", {
    ...releaseFiles("0.2.0", CHANGELOG_0_2),
    "pnpm-workspace.yaml": "linkWorkspacePackages: true\npackages:\n  - packages/*\n",
    "packages/host/package.json": workspaceManifest("@pivot/host", "0.2.0", { "@pivot/core": "0.2.0" }),
  });
  fixture.tag("v0.2.0");
  assert.deepEqual(checkRelease(fixture.root, "v0.2.0").problems, []);
});

test("an exact pin fails once the workspace no longer sets linkWorkspacePackages: the pnpm contract", () => {
  const fixture = repo();
  fixture.commit("Release v0.2.0", {
    ...releaseFiles("0.2.0", CHANGELOG_0_2),
    "pnpm-workspace.yaml": "packages:\n  - packages/*\n",
    "packages/host/package.json": workspaceManifest("@pivot/host", "0.2.0", { "@pivot/core": "0.2.0" }),
  });
  fixture.tag("v0.2.0");
  assert.match(checkRelease(fixture.root, "v0.2.0").problems.join("\n"), /pins @pivot\/core@0\.2\.0; this pnpm workspace links internal packages with workspace:\*/);
});

test("a `workspace:` pin that names no version passes at any tag: pnpm links the workspace, so it cannot go stale", () => {
  const fixture = repo();
  fixture.commit("Release v0.2.0", {
    ...releaseFiles("0.2.0", CHANGELOG_0_2),
    "packages/host/package.json": workspaceManifest("@pivot/host", "0.2.0", { "@pivot/core": "workspace:*" }),
  });
  fixture.tag("v0.2.0");
  // The workspace sits at a different version than the tag and the release still holds: the pin carries no number.
  assert.deepEqual(checkRelease(fixture.root, "v0.2.0").problems, []);
});

test("a `workspace:` pin that names another version fails: it is a stale pin wearing the protocol", () => {
  const fixture = repo();
  fixture.commit("Release v0.2.0", {
    ...releaseFiles("0.2.0", CHANGELOG_0_2),
    "packages/host/package.json": workspaceManifest("@pivot/host", "0.2.0", { "@pivot/core": "workspace:0.1.0" }),
  });
  fixture.tag("v0.2.0");
  assert.match(checkRelease(fixture.root, "v0.2.0").problems.join("\n"), /pins @pivot\/core@workspace:0\.1\.0; the tag's version is 0\.2\.0/);
});

test("a `*` pin fails: pnpm asks the registry for a private package and stops", () => {
  // Measured on pnpm 11.8.0 with no `linkWorkspacePackages`: `@pivot/core@*` is looked up on npm and the install stops
  // with ERR_PNPM_NO_OFFLINE_META. Only the `workspace:` protocol links a package this tree holds.
  const fixture = repo();
  fixture.commit("Release v0.2.0", {
    ...releaseFiles("0.2.0", CHANGELOG_0_2),
    "packages/host/package.json": workspaceManifest("@pivot/host", "0.2.0", { "@pivot/core": "*" }),
  });
  fixture.tag("v0.2.0");
  assert.match(checkRelease(fixture.root, "v0.2.0").problems.join("\n"), /pins @pivot\/core@\*; the tag's version is 0\.2\.0/);
});

test("the root's own pins are checked like any workspace's: it carries two of them", () => {
  const fixture = repo();
  const root = JSON.parse(rootManifest("0.2.0")) as Record<string, unknown>;
  fixture.commit("Release v0.2.0", {
    ...releaseFiles("0.2.0", CHANGELOG_0_2),
    "package.json": `${JSON.stringify({ ...root, devDependencies: { "@pivot/core": "0.1.0" } }, null, 2)}\n`,
  });
  fixture.tag("v0.2.0");
  assert.match(checkRelease(fixture.root, "v0.2.0").problems.join("\n"), /package\.json at v0\.2\.0 pins @pivot\/core@0\.1\.0/);
});

test("a @pivot/* dependency this tree does not hold is reported, not skipped", () => {
  const fixture = repo();
  fixture.commit("Release v0.2.0", {
    ...releaseFiles("0.2.0", CHANGELOG_0_2),
    "packages/host/package.json": workspaceManifest("@pivot/host", "0.2.0", { "@pivot/extension-ap": "workspace:*" }),
  });
  fixture.tag("v0.2.0");
  assert.match(checkRelease(fixture.root, "v0.2.0").problems.join("\n"), /depends on @pivot\/extension-ap, which is not a package in this tree/);
});

test("a tag whose CHANGELOG has no section for its own version fails: v0.2.0's accident", () => {
  const fixture = repo();
  const noHeading = changelog([
    { heading: "## Unreleased", body: "### Added\n\n- what 0.2.0 shipped" },
    { heading: "## 0.1.0 — 2026-11-17", body: "### Added\n\n- the first release" },
  ]);
  fixture.commit("Release v0.2.0", releaseFiles("0.2.0", noHeading));
  fixture.tag("v0.2.0");
  assert.match(checkRelease(fixture.root, "v0.2.0").problems.join("\n"), /has no "## 0\.2\.0 — <date>" section/);
});

test("an empty release section fails: a heading with nothing under it says nothing", () => {
  const fixture = repo();
  fixture.commit("Release v0.2.0", releaseFiles("0.2.0", changelog([{ heading: "## 0.2.0 — 2026-11-30", body: "" }])));
  fixture.tag("v0.2.0");
  assert.match(checkRelease(fixture.root, "v0.2.0").problems.join("\n"), /the 0\.2\.0 section at v0\.2\.0 is empty/);
});

test("a release that edited the section before it fails", () => {
  const fixture = releasedFirst();
  const edited = changelog([
    { heading: "## 0.2.0 — 2026-11-30", body: "### Added\n\n- the second release" },
    { heading: "## 0.1.0 — 2026-11-17", body: "### Added\n\n- the first release, reworded" },
  ]);
  fixture.commit("Release v0.2.0", releaseFiles("0.2.0", edited));
  fixture.tag("v0.2.0");
  assert.match(checkRelease(fixture.root, "v0.2.0").problems.join("\n"), /the 0\.1\.0 section differs from v0\.1\.0/);
});

test("a heading in another form fails here too, because a machine reads the tag's notes", () => {
  const fixture = repo();
  fixture.commit("Release v0.2.0", releaseFiles("0.2.0", changelog([{ heading: "## [0.2.0] - 2026-11-30", body: "- two" }])));
  fixture.tag("v0.2.0");
  assert.match(checkRelease(fixture.root, "v0.2.0").problems.join("\n"), /em dash U\+2014/);
});

test("a tag that is not vX.Y.Z is refused by name", () => {
  const fixture = repo();
  fixture.commit("a working tag", { "package.json": rootManifest("0.2.0") });
  fixture.git(["tag", "v0.2"]);
  fixture.git(["tag", "release-0.2.0"]);
  assert.match(checkRelease(fixture.root, "v0.2").problems.join("\n"), /not a release tag/);
  assert.match(checkRelease(fixture.root, "release-0.2.0").problems.join("\n"), /not a release tag/);
});

test("a tag that is not in the checkout is a missing tag, not a failing release", () => {
  const fixture = releasedFirst();
  const result = checkRelease(fixture.root, "v9.9.9");
  assert.equal(result.missingTag, true);
  assert.deepEqual(result.problems, []);
});

test("a tag whose commit subject is not the rule is reported as a note, never as a failure", () => {
  const fixture = releasedFirst();
  // v0.1.0 and v0.2.0 were cut from ordinary commits; a tag cannot be renamed, so this is advice, not a gate.
  fixture.commit("Keep live verification on the release candidate", releaseFiles("0.2.0", CHANGELOG_0_2));
  fixture.tag("v0.2.0");
  const result = checkRelease(fixture.root, "v0.2.0");
  assert.match(result.notes.join("\n"), /the rule is "Release v0\.2\.0"/);
  assert.deepEqual(result.problems, []);
});

test("with no --tag the checkout's own tag is checked: a detached deploy checkout has exactly one", () => {
  const fixture = releasedFirst();
  fixture.commit("Release v0.2.0", releaseFiles("0.2.0", CHANGELOG_0_2));
  fixture.tag("v0.2.0");
  assert.equal(checkRelease(fixture.root).tag, "v0.2.0");
});

test("the previous release is the next version down, not the tag that happens to sort next in the ref list", () => {
  const fixture = repo();
  for (const version of ["0.9.0", "0.10.0"]) {
    fixture.commit(`Release v${version}`, releaseFiles(version, changelog([{ heading: `## ${version} — 2026-11-01`, body: `- ${version}` }])));
    fixture.tag(`v${version}`);
  }
  assert.equal(previousRelease(fixture.root, "v0.10.0"), "v0.9.0");
  assert.equal(previousRelease(fixture.root, "v0.9.0"), undefined, "the first release has no predecessor");
});

test("isLinkedPin reads the specs pnpm resolves from this tree, and only those", () => {
  for (const pin of ["workspace:*", "workspace:^", "workspace:~", "workspace:0.2.0"]) assert.equal(isLinkedPin(pin, "0.2.0"), true, pin);
  for (const pin of ["workspace:0.1.0", "0.1.0", "*", "^0.2.0"]) assert.equal(isLinkedPin(pin, "0.2.0"), false, pin);
});

test("versionOfTag reads only the release shape", () => {
  assert.equal(versionOfTag("v1.2.3"), "1.2.3");
  assert.equal(versionOfTag("v1.2"), undefined);
  assert.equal(versionOfTag("v1.2.3-rc1"), undefined);
  assert.equal(versionOfTag("adr-archive"), undefined);
});
