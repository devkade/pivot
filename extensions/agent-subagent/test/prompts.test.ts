import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { DELEGATION_TEXT, REVIEWER_TEXT } from "../src/index.ts";

const sha = (text: string): string => createHash("sha256").update(text).digest("hex");

test("the delegation prompt is exactly the pinned wording", () => {
  assert.equal(sha(DELEGATION_TEXT), "57a4f6cc473cf9f249f08704b7c7af9e0d6b5a36690e89ef04d64cfc76c72478");
});

test("the reviewer prompt is exactly the pinned wording", () => {
  assert.equal(sha(REVIEWER_TEXT), "98c09044bf70ba0ab3ca970110c34b0ef4ebd11890610a8415e00dd94e6e153e");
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

test("the reviewer prompt checks coverage, blocks only on a witnessed defect, and asks for a copy when a check writes", () => {
  assert.ok(REVIEWER_TEXT.includes("Coverage."));
  assert.ok(REVIEWER_TEXT.includes("only with a witness"));
  assert.ok(REVIEWER_TEXT.includes("it does not block"));
  assert.ok(REVIEWER_TEXT.includes("run it on a copy"));
});
