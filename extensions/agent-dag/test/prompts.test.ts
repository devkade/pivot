import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { DAG_SECTION } from "../src/tool.ts";

const sha = (text: string): string => createHash("sha256").update(text).digest("hex");

test("the planning prompt is exactly the pinned wording", () => {
  assert.equal(sha(DAG_SECTION), "deff73a1043f497e3c3ee4a9f12776a3968cc76b0e596be2015bee9a44bbc255");
});

test("the planning prompt keeps the rules it gives", () => {
  assert.match(DAG_SECTION, /Every item needs a node\./);
  assert.match(DAG_SECTION, /ask the person once/);
  assert.match(DAG_SECTION, /with a\s+reason/);
  assert.match(DAG_SECTION, /two or more independently checkable deliverables/);
  assert.match(DAG_SECTION, /no other unfinished node writes the same\s+paths/);
  assert.match(DAG_SECTION, /not a verdict/);
});
