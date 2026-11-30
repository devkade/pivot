import assert from "node:assert/strict";
import { test } from "node:test";
import { compareVersions, changedLines, headingProblems, notesFor, parseSections, releasedProblems, releasedSections, sectionFor } from "./changelog.ts";

const RELEASED = releasedProblems;

test("a heading is read only in the released form: version, em dash, ISO date", () => {
  const text = ["# Changelog", "", "## Unreleased", "", "- next", "", "## 0.2.0 — 2026-11-30", "", "- shipped", ""].join("\n");
  const sections = parseSections(text);
  assert.deepEqual(sections.map((section) => section.version), [undefined, "0.2.0"]);
  const released = releasedSections(text);
  assert.equal(released.length, 1);
  assert.equal(released[0]?.date, "2026-11-30");
  assert.equal(released[0]?.line, 7);
});

test("a hyphen, a bracket or an en dash is a heading no gate reads, and the message names the form", () => {
  for (const heading of ["## 0.2.0 - 2026-11-30", "## [0.2.0] - 2026-11-30", "## 0.2.0 – 2026-11-30", "## v0.2.0 — 2026-11-30"]) {
    const problems = headingProblems(`${heading}\n\n- x\n`);
    assert.equal(problems.length, 1, heading);
    assert.match(problems[0]!, /em dash U\+2014/);
  }
});

test("Unreleased and the released form are the only headings a file may carry", () => {
  assert.deepEqual(headingProblems("# Changelog\n\n## Unreleased\n\n## 0.1.0 — 2026-11-17\n"), []);
});

test("a released section compared with itself has no problem: that is the green case", () => {
  const text = "# Changelog\n\n## Unreleased\n\n- next\n\n## 0.1.0 — 2026-11-17\n\n- shipped\n";
  assert.deepEqual(RELEASED("v0.1.0", text, text), []);
});

test("a line added under a released heading fails, and the report quotes the line and the heading", () => {
  const before = "# Changelog\n\n## 0.1.0 — 2026-11-17\n\n- shipped\n";
  const after = "# Changelog\n\n## 0.1.0 — 2026-11-17\n\n- shipped\n- added after the tag\n";
  const problems = RELEASED("v0.1.0", before, after).join("\n");
  assert.match(problems, /the 0\.1\.0 section differs from v0\.1\.0/);
  assert.match(problems, /\+ 0\.1\.0: - added after the tag/);
});

test("a line removed from a released section fails too, so quieting a release is not a way through", () => {
  const before = "# Changelog\n\n## 0.1.0 — 2026-11-17\n\n- shipped\n- also shipped\n";
  const after = "# Changelog\n\n## 0.1.0 — 2026-11-17\n\n- shipped\n";
  assert.match(RELEASED("v0.1.0", before, after).join("\n"), /- 0\.1\.0: - also shipped/);
});

test("a whole released section removed fails", () => {
  const before = "# Changelog\n\n## 0.2.0 — 2026-11-30\n\n- two\n\n## 0.1.0 — 2026-11-17\n\n- one\n";
  const after = "# Changelog\n\n## 0.2.0 — 2026-11-30\n\n- two\n";
  const problems = RELEASED("v0.2.0", before, after).join("\n");
  assert.match(problems, /the released section "## 0\.1\.0 — 2026-11-17" is gone/);
  assert.doesNotMatch(problems, /out of order/, "a missing section is reported once, as missing");
});

test("adding a new section above the published ones passes: that is what a release does", () => {
  const before = "# Changelog\n\n## Unreleased\n\n- next\n\n## 0.1.0 — 2026-11-17\n\n- one\n";
  const after = "# Changelog\n\n## Unreleased\n\n\n## 0.2.0 — 2026-11-30\n\n- two\n\n## 0.1.0 — 2026-11-17\n\n- one\n";
  assert.deepEqual(RELEASED("v0.1.0", before, after), []);
});

test("a line moved from Unreleased into the released section passes: the released text is what is compared", () => {
  const before = "# Changelog\n\n## Unreleased\n\n- next\n\n## 0.1.0 — 2026-11-17\n\n- one\n";
  const after = "# Changelog\n\n## Unreleased\n\n\n## 0.1.0 — 2026-11-17\n\n- one\n";
  assert.deepEqual(RELEASED("v0.1.0", before, after), []);
});

test("the blank line between sections is layout: adding or removing one does not fail", () => {
  const before = "# Changelog\n\n## 0.1.0 — 2026-11-17\n\n- one\n";
  const after = "# Changelog\n\n\n## 0.1.0 — 2026-11-17\n\n\n- one\n\n\n";
  assert.deepEqual(RELEASED("v0.1.0", before, after), []);
});

test("reordering released sections fails: newest first is part of the record", () => {
  const before = "# Changelog\n\n## 0.2.0 — 2026-11-30\n\n- two\n\n## 0.1.0 — 2026-11-17\n\n- one\n";
  const after = "# Changelog\n\n## 0.1.0 — 2026-11-17\n\n- one\n\n## 0.2.0 — 2026-11-30\n\n- two\n";
  const problems = RELEASED("v0.2.0", before, after);
  assert.equal(problems.length, 1, problems.join("\n"));
  assert.match(problems[0]!, /out of order/);
});

test("one version recorded twice fails", () => {
  const before = "# Changelog\n\n## 0.1.0 — 2026-11-17\n\n- one\n";
  const after = "# Changelog\n\n## 0.1.0 — 2026-11-17\n\n- one\n\n## 0.1.0 — 2026-11-18\n\n- again\n";
  const problems = RELEASED("v0.1.0", before, after);
  assert.ok(problems.some((problem) => /has 2 released sections/.test(problem)), problems.join("\n"));
});

test("subsections stay inside their release: a line added under a released ### fails", () => {
  const before = "# Changelog\n\n## 0.1.0 — 2026-11-17\n\n### Added\n\n- one\n";
  const after = "# Changelog\n\n## 0.1.0 — 2026-11-17\n\n### Added\n\n- one\n- two\n";
  assert.match(RELEASED("v0.1.0", before, after).join("\n"), /\+ 0\.1\.0: - two/);
});

test("versions sort numerically, not as text", () => {
  assert.ok(compareVersions("0.10.0", "0.9.0") > 0);
  assert.ok(compareVersions("0.9.0", "0.10.0") < 0);
  assert.equal(compareVersions("1.0.0", "1.0.0"), 0);
});

test("the changed lines are shown with their section and their sign", () => {
  const before = "## 0.1.0 — 2026-11-17\n- one";
  const after = "## 0.1.0 — 2026-11-17\n- one\n- two";
  const lines = changedLines(before, after, "0.1.0");
  assert.deepEqual(lines, ["    + 0.1.0: - two"]);
});

test("a long diff is cut, and says how many lines it did not show", () => {
  const before = "## 0.1.0 — 2026-11-17";
  const after = `## 0.1.0 — 2026-11-17\n${Array.from({ length: 60 }, (_, index) => `- ${index}`).join("\n")}`;
  const lines = changedLines(before, after, "0.1.0");
  assert.equal(lines.length, 41);
  assert.match(lines.at(-1)!, /and 20 more changed line/);
});

test("notes for a version drop the heading: an announcement reads the body", () => {
  const text = "# Changelog\n\n## 0.2.0 — 2026-11-30\n\n### Added\n\n- two\n\n## 0.1.0 — 2026-11-17\n\n- one\n";
  assert.equal(notesFor(text, "0.2.0"), "### Added\n\n- two");
  assert.equal(notesFor(text, "0.9.9"), undefined);
  assert.equal(sectionFor(text, "0.1.0")?.version, "0.1.0");
});
