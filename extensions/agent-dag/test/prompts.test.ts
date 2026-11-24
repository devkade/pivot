import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { DAG_SECTION } from "../src/tool.ts";

const sha = (text: string): string => createHash("sha256").update(text).digest("hex");

test("the planning prompt is exactly the pinned wording", () => {
  assert.equal(sha(DAG_SECTION), "b9d8555498c1451e96cfaf4454d3277581cef9dfc3ee90ba23ce90db30d652d4");
});

test("the planning prompt keeps the rules it gives", () => {
  assert.match(DAG_SECTION, /Every item needs a node\./);
  assert.match(DAG_SECTION, /ask the person once/);
  assert.match(DAG_SECTION, /with a\s+reason/);
  assert.match(DAG_SECTION, /two or more independently checkable deliverables/);
  assert.match(DAG_SECTION, /no other unfinished node writes the same\s+paths/);
  assert.match(DAG_SECTION, /not a verdict/);
});

test("the planning prompt makes a node own its deliverable and its proof, with no separate test node", () => {
  assert.match(DAG_SECTION, /A node owns its deliverable together with the test or check that proves it/);
  assert.match(DAG_SECTION, /do not make a separate node for the tests of another node/);
});
