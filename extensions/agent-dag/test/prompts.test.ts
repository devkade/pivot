import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { DAG_SECTION } from "../src/index.ts";

const sha = (text: string): string => createHash("sha256").update(text).digest("hex");

test("the planning prompt is exactly the pinned wording", () => {
  assert.equal(sha(DAG_SECTION), "8acf81002bb00d075c1a543c2dab3d4f210fe59dc13918d4c56e86de2661eb73");
});

test("the planning prompt says when not to plan, and that a child returning is not a node finishing", () => {
  assert.match(DAG_SECTION, /A short one-file change is not that/);
  assert.match(DAG_SECTION, /A child returning is not a node finishing; its verify command passing is/);
});

test("the planning prompt keeps the two rules that the code also enforces", () => {
  assert.match(DAG_SECTION, /one replacement/);
  assert.match(DAG_SECTION, /Judge the whole brief against the person's request/);
});
