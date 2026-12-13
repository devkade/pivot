import assert from "node:assert/strict";
import { test } from "node:test";
import type { CompactionResult, LiveState, TaskId } from "@earendil-works/pi-durable";
import { conversationActivityOf } from "../src/entries.ts";

const run = { taskId: 1 as TaskId, inputs: [], turns: 0 };
const tool = { callId: "call-1", taskId: 2 as TaskId, name: "bash", status: "running" as const };

test("conversation activity follows the run and top-level tool, never nested-call churn", () => {
  assert.equal(conversationActivityOf(undefined), undefined);
  assert.equal(conversationActivityOf({ tools: [tool] }), undefined, "stale presentation without a run is idle");
  assert.deepEqual(conversationActivityOf({ run }), { kind: "model", id: "1" });
  for (const status of ["running", "waiting", "sleeping"] as const) {
    assert.deepEqual(conversationActivityOf({ run, tools: [{ ...tool, status }] }), { kind: status === "running" ? "tool" : "waiting", id: "2", name: "bash" });
  }
  for (const status of ["pending", "done"] as const) assert.equal(conversationActivityOf({ run, tools: [{ ...tool, status }] })?.kind, "model");
  const live: LiveState = { run, tools: [tool], nestedTools: [{ ...tool, callId: "call-1/nested", name: "read", parentCallId: "call-1", parentTaskId: tool.taskId, arguments: {} }] };
  assert.deepEqual(conversationActivityOf(live), conversationActivityOf({ run, tools: [tool] }));
});

test("post-run work, blocking compaction and model retries are waiting, not thinking", () => {
  assert.equal(conversationActivityOf({ run: { ...run, afterRun: {} } })?.kind, "waiting");
  assert.equal(conversationActivityOf({ run, compactions: [{ taskId: 3 as TaskId<CompactionResult>, trigger: "manual", blocking: true, attempt: 1 }] })?.kind, "waiting");
  assert.equal(conversationActivityOf({ run, generation: { attempt: 1, retry: { from: 1, at: 1000, error: "retry" } } })?.kind, "waiting");
});
