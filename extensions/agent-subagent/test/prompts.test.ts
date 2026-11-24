import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { DELEGATION_TEXT, REVIEWER_TEXT } from "../src/index.ts";

const sha = (text: string): string => createHash("sha256").update(text).digest("hex");

test("the delegation prompt is exactly the pinned wording", () => {
  assert.equal(sha(DELEGATION_TEXT), "fcdb13fc859b04ba1cc86c6202487ed9c56eaf59519e45c86ea3d602f72bd2db");
});

test("the reviewer prompt is exactly the pinned wording", () => {
  assert.equal(sha(REVIEWER_TEXT), "b8b609f18e13d925ac687ea5a60d058d1b6c11563311b751e5dea4c7988579b5");
});

test("the delegation prompt states all four conditions, and the cost test", () => {
  for (const phrase of ["limited enough to state in one assignment", "independent of what you are still holding", "checked by a command", "costs less than doing it here"]) {
    assert.ok(DELEGATION_TEXT.includes(phrase), `missing: ${phrase}`);
  }
});

test("the delegation prompt names the tool the gate wants and the rebuttal channel", () => {
  assert.match(DELEGATION_TEXT, /call `review`/);
  assert.ok(DELEGATION_TEXT.includes("`rebuttals`"));
  });

test("the delegation prompt sends a note after a pass to the report by default and prices a change after it", () => {
  const flat = DELEGATION_TEXT.replace(/\s+/g, " ");
  assert.ok(flat.includes("a note goes into your report for the person by default"));
  assert.ok(flat.includes("fix it only when it breaks something the person asked for"));
  assert.ok(flat.includes("any change after a pass needs another review"));
});

test("the reviewer prompt checks coverage, blocks only on a witnessed defect, runs checks in place without a copy, and removes its own tests", () => {
  assert.ok(REVIEWER_TEXT.includes("Coverage."));
  assert.ok(REVIEWER_TEXT.includes("only with a witness"));
  assert.ok(REVIEWER_TEXT.includes("it does not block"));
  assert.ok(REVIEWER_TEXT.includes("git diff"));
  assert.ok(REVIEWER_TEXT.includes("narrow test"));
  assert.ok(REVIEWER_TEXT.includes("Skip a check that plainly does not apply"));
  assert.ok(REVIEWER_TEXT.includes("you do not fix"));
  assert.ok(REVIEWER_TEXT.includes("do not copy it"));
  assert.ok(REVIEWER_TEXT.includes("delete it when you are done"));
  assert.ok(!REVIEWER_TEXT.includes("Copy the work"));
});

test("the reviewer prompt judges the work and not the process, and names a process instruction once as not judged", () => {
  assert.ok(REVIEWER_TEXT.includes("Judge the work, not how it was made"));
  assert.ok(REVIEWER_TEXT.includes("not judged"));
  assert.ok(REVIEWER_TEXT.includes("reporting happens\nafter your review"));
});

test("the reviewer prompt blocks only on input the request covers or a person would meet, and keeps the rest as notes", () => {
  assert.ok(REVIEWER_TEXT.includes("a node's scenario covers"));
  assert.ok(REVIEWER_TEXT.includes("plausibly meet"));
  assert.ok(REVIEWER_TEXT.includes("input nobody asked about"));
});

test("the reviewer prompt asks for every open defect to be accounted for and for the earlier criteria to be reused", () => {
  assert.ok(REVIEWER_TEXT.includes("Account for every one"));
  assert.match(REVIEWER_TEXT, /do not write a new\s+list/);
});
