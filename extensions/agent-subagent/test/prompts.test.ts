import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { DELEGATION_TEXT, REVIEWER_TEXT } from "../src/index.ts";

const sha = (text: string): string => createHash("sha256").update(text).digest("hex");

test("the delegation prompt is exactly the pinned wording", () => {
  assert.equal(sha(DELEGATION_TEXT), "57a4f6cc473cf9f249f08704b7c7af9e0d6b5a36690e89ef04d64cfc76c72478");
});

test("the reviewer prompt is exactly the pinned wording", () => {
  assert.equal(sha(REVIEWER_TEXT), "a10b0982c5ea055a4c1cac56d8c031e1ca27d93ad0e7fec675ff36397c252239");
});

test("the delegation prompt states all four conditions, and the cost test", () => {
  for (const phrase of ["limited enough to state in one assignment", "independent of what you are still holding", "checked by a command", "costs less than doing it here"]) {
    assert.ok(DELEGATION_TEXT.includes(phrase), `missing: ${phrase}`);
  }
});

test("the delegation prompt names the tool the gate wants and the rebuttal channel", () => {
  assert.match(DELEGATION_TEXT, /call `review`/);
  assert.ok(DELEGATION_TEXT.includes("`rebuttals`"));
  assert.ok(DELEGATION_TEXT.includes("notes you"));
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

test("the reviewer prompt asks for every open defect to be accounted for and for the earlier criteria to be reused", () => {
  assert.ok(REVIEWER_TEXT.includes("Account for every one"));
  assert.match(REVIEWER_TEXT, /do not write a new\s+list/);
});
