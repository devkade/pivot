import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { DAG_SECTION } from "../src/index.ts";

const sha = (text: string): string => createHash("sha256").update(text).digest("hex");

test("the planning prompt is exactly the pinned wording", () => {
  assert.equal(sha(DAG_SECTION), "e86007433d059d199ec120342daec1ff58cbe3a144ee62b12aaaa46c1c81df8a");
});

test("the planning prompt keeps the rules that the code also enforces", () => {
  assert.match(DAG_SECTION, /Every item needs a node/);
  assert.match(DAG_SECTION, /ask the person once/);
  assert.match(DAG_SECTION, /with a\s+reason/);
});
