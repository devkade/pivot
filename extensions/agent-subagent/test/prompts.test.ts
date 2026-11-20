import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { DELEGATION_TEXT, REVIEWER_TEXT } from "../src/index.ts";

const sha = (text: string): string => createHash("sha256").update(text).digest("hex");

test("the delegation prompt is exactly the pinned wording", () => {
  assert.equal(sha(DELEGATION_TEXT), "7902b2d759dee72b62048c98705d269ac2c959239235ab820a82502db1ea415d");
});

test("the reviewer prompt is exactly the pinned wording", () => {
  assert.equal(sha(REVIEWER_TEXT), "e30e0b8a0ba2ed0a7b6b73e17ec666e654f698ab3ad5f91baeac61a3d9671cfc");
});

test("the delegation prompt states all four conditions, and the cost test", () => {
  for (const phrase of ["limited enough to state in one assignment", "independent of what you are still holding", "checked by a command", "costs less than doing it here"]) {
    assert.ok(DELEGATION_TEXT.includes(phrase), `missing: ${phrase}`);
  }
});

test("the delegation prompt names the tool the gate wants, and says the worker passes no criteria", () => {
  assert.match(DELEGATION_TEXT, /call `review`/);
  assert.match(DELEGATION_TEXT, /You do not\s+pass it criteria/);
});

test("the reviewer prompt keeps its checklist out of its findings and leaves the work untouched", () => {
  assert.match(REVIEWER_TEXT, /never your checklist/);
  assert.match(REVIEWER_TEXT, /a review that touches the work is void/);
});
