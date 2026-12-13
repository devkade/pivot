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

test("retry windows use the configured clock and older live records keep their wait reason", () => {
  const retry = { from: 1000, at: 4000, error: "private provider detail" };
  const generation = { attempt: 1, retry };
  const blocking = { taskId: 3 as TaskId<CompactionResult>, trigger: "manual" as const, blocking: true, attempt: 1, retry };
  assert.deepEqual(conversationActivityOf({ run, generation }, "Asia/Seoul"), { kind: "waiting", id: "1", name: "모델 재시도 (09:00:01–09:00:04)" });
  assert.deepEqual(conversationActivityOf({ run, generation, compactions: [blocking] }), { kind: "waiting", id: "1", name: "대화 압축 (00:00:01–00:00:04)" });
  for (const old of [{ at: 4000, error: "retry" }, { error: "retry" }]) {
    const live = { run, generation: { attempt: 1, retry: old } } as unknown as LiveState;
    assert.deepEqual(conversationActivityOf(live), { kind: "waiting", id: "1", name: "모델 재시도" });
  }
});

test("post-run work, blocking compaction and model retries are waiting, not thinking", () => {
  assert.equal(conversationActivityOf({ run: { ...run, afterRun: {} } })?.kind, "waiting");
  assert.equal(conversationActivityOf({ run, compactions: [{ taskId: 3 as TaskId<CompactionResult>, trigger: "manual", blocking: true, attempt: 1 }] })?.kind, "waiting");
  assert.equal(conversationActivityOf({ run, generation: { attempt: 1, retry: { from: 1, at: 1000, error: "retry" } } })?.kind, "waiting");
});
