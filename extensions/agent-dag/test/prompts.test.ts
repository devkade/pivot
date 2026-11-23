import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { DAG_SECTION } from "../src/tool.ts";

const sha = (text: string): string => createHash("sha256").update(text).digest("hex");

test("the planning prompt is exactly the pinned wording", () => {
  assert.equal(sha(DAG_SECTION), "8f31149703569936d5830241caf17481bae480e371bda7548178f6316c231be1");
});

test("the planning prompt keeps the rules it gives", () => {
  assert.match(DAG_SECTION, /Every item needs a node\./);
  assert.match(DAG_SECTION, /ask the person once/);
  assert.match(DAG_SECTION, /with a\s+reason/);
});
