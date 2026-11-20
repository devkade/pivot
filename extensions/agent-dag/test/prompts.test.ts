import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { DAG_SECTION } from "../src/index.ts";

const sha = (text: string): string => createHash("sha256").update(text).digest("hex");

test("the planning prompt is exactly the pinned wording", () => {
  assert.equal(sha(DAG_SECTION), "125ede363582645433bfc7df45c8f1671061ad014e6dbfda463afd8cb61594f4");
});

test("the planning prompt says when not to plan, and that a child returning is not a node finishing", () => {
  assert.match(DAG_SECTION, /A short one-file change is not that/);
  assert.match(DAG_SECTION, /A child returning is not a node finishing; its verify command passing is/);
});

test("the planning prompt keeps the two rules that the code also enforces", () => {
  assert.match(DAG_SECTION, /one replacement/);
  assert.match(DAG_SECTION, /Call `review` before you report ready/);
});
