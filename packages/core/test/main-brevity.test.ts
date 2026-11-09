import assert from "node:assert/strict";
import { test } from "node:test";
import { builtinExecutorInstructions } from "../src/builtin-executor.ts";
import { MAIN_INSTRUCTIONS } from "../src/messages.ts";

// The operator asked Main to answer briefly (2026-11-09): the rule lives in the core Main text, so it reaches every
// instance without a MAIN.md, and it stays out of the Executor's text (an Executor reports through `report`).
test("Main's core instructions say to keep answers short and to the point", () => {
  assert.match(MAIN_INSTRUCTIONS, /^- Keep every answer short:/m);
  assert.match(MAIN_INSTRUCTIONS, /essentials first/);
});

test("the brevity rule is Main's, not the Executor's", () => {
  assert.ok(!builtinExecutorInstructions(false).includes("Keep every answer short"));
  assert.ok(!builtinExecutorInstructions(true).includes("Keep every answer short"));
});
