import assert from "node:assert/strict";
import { test } from "node:test";
import { builtinExecutorPrompt } from "../src/builtin-executor.ts";
import { MAIN_PROMPT } from "../src/messages.ts";

// The operator asked Main to answer briefly (2026-11-09): the rule lives in the core Main text, so it reaches every
// instance without a MAIN.md, and it stays out of the Executor's text (an Executor reports through `report`).
test("Main's core prompt says to keep answers short and to the point", () => {
  assert.match(MAIN_PROMPT, /^- Keep every answer short:/m);
  assert.match(MAIN_PROMPT, /essentials first/);
});

test("the brevity rule is Main's, not the Executor's", () => {
  assert.ok(!builtinExecutorPrompt(false).includes("Keep every answer short"));
  assert.ok(!builtinExecutorPrompt(true).includes("Keep every answer short"));
});
