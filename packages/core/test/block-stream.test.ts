// The block stream: snapshots become open, delta and close events once, and a watch that starts mid-answer replays
// only what is still open.
import assert from "node:assert/strict";
import { test } from "node:test";
import { fauxAssistantMessage, fauxText, fauxThinking, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import type { LiveState } from "@earendil-works/pi-durable";
import { BlockStream, outputSnapshotOf, type OutputPart, type OutputSnapshot } from "../src/block-stream.ts";

const part = (index: number, kind: OutputPart["kind"], text: string, closed: boolean, meta?: OutputPart["meta"]): OutputPart => ({ index, kind, text, closed, ...(meta === undefined ? {} : { meta }) });
const snapshot = (gen: string, parts: readonly OutputPart[], at = 1_000): OutputSnapshot => ({ gen, at, parts });

test("a snapshot opens its blocks and grows the last one by deltas", () => {
  const stream = new BlockStream("main");
  assert.deepEqual(stream.update(snapshot("g", [part(0, "text", "one", false)])), [
    { type: "block.open", conversation: "main", gen: "g", id: "g#0.0", index: 0, kind: "text", at: 1_000 },
    { type: "block.delta", conversation: "main", gen: "g", id: "g#0.0", text: "one" },
  ]);
  // A new Markdown block closes the first with the blank line already sent, then opens the second.
  assert.deepEqual(stream.update(snapshot("g", [part(0, "text", "one\n\ntwo", false)])), [
    { type: "block.delta", conversation: "main", gen: "g", id: "g#0.0", text: "\n\n" },
    { type: "block.close", conversation: "main", gen: "g", id: "g#0.0" },
    { type: "block.open", conversation: "main", gen: "g", id: "g#0.1", index: 0, kind: "text", at: 1_000 },
    { type: "block.delta", conversation: "main", gen: "g", id: "g#0.1", text: "two" },
  ]);
  assert.deepEqual(stream.update(snapshot("g", [part(0, "text", "one\n\ntwo", false)])), [], "the same snapshot sends nothing");
});

test("a text part that closes closes its last block", () => {
  const stream = new BlockStream("main");
  stream.update(snapshot("g", [part(0, "text", "one", false)]));
  assert.deepEqual(stream.update(snapshot("g", [part(0, "text", "one", true)])), [{ type: "block.close", conversation: "main", gen: "g", id: "g#0.0" }]);
});

test("a watch that starts mid-answer sends only the open blocks, once", () => {
  const stream = new BlockStream("main");
  const inFlight = snapshot("g", [part(0, "text", "settled\n\n", true), part(1, "text", "tail", false)]);
  assert.deepEqual(stream.initial(inFlight), [
    { type: "block.open", conversation: "main", gen: "g", id: "g#1.0", index: 1, kind: "text", at: 1_000 },
    { type: "block.delta", conversation: "main", gen: "g", id: "g#1.0", text: "tail" },
  ]);
  // The closed block never reappears; only the open tail grows.
  assert.deepEqual(stream.update(snapshot("g", [part(0, "text", "settled\n\n", true), part(1, "text", "tail grows", false)])), [
    { type: "block.delta", conversation: "main", gen: "g", id: "g#1.0", text: " grows" },
  ]);
});

test("the generation's end closes what is open and names the entries that replace it", () => {
  const stream = new BlockStream("main");
  stream.update(snapshot("g", [part(0, "text", "one", false)]));
  stream.commit(["2.0", "2.1"]);
  assert.deepEqual(stream.update(undefined), [
    { type: "block.close", conversation: "main", gen: "g", id: "g#0.0" },
    { type: "generation.end", conversation: "main", gen: "g", entryIds: ["2.0", "2.1"] },
  ]);
  assert.deepEqual(stream.update(undefined), [], "an end with no generation open sends nothing");
});

test("a new generation ends the old one before it opens", () => {
  const stream = new BlockStream("main");
  stream.update(snapshot("g1", [part(0, "text", "one", false)]));
  stream.commit(["2.0"]);
  assert.deepEqual(stream.update(snapshot("g2", [part(0, "text", "two", false)])), [
    { type: "block.close", conversation: "main", gen: "g1", id: "g1#0.0" },
    { type: "generation.end", conversation: "main", gen: "g1", entryIds: ["2.0"] },
    { type: "block.open", conversation: "main", gen: "g2", id: "g2#0.0", index: 0, kind: "text", at: 1_000 },
    { type: "block.delta", conversation: "main", gen: "g2", id: "g2#0.0", text: "two" },
  ]);
});

test("a tool call carries its name and call id, never its arguments", () => {
  const stream = new BlockStream("main");
  assert.deepEqual(stream.update(snapshot("g", [part(0, "tool_call", "read", false, { tool: "read", callId: "call-1" })])), [
    { type: "block.open", conversation: "main", gen: "g", id: "g#0", index: 0, kind: "tool_call", at: 1_000, meta: { tool: "read", callId: "call-1" } },
    { type: "block.delta", conversation: "main", gen: "g", id: "g#0", text: "read" },
  ]);
});

test("a report tool call is a report block", () => {
  const stream = new BlockStream("main");
  const opened = stream.update(snapshot("g", [part(0, "report", "report", false, { tool: "report", callId: "call-2" })]))[0];
  assert.equal(opened?.type, "block.open");
  assert.equal(opened?.type === "block.open" ? opened.kind : undefined, "report");
  const message = fauxAssistantMessage([fauxToolCall("report", { state: "ready" })], { timestamp: 7 });
  const live = { run: { taskId: "task-1", inputs: [], turns: 0 }, generation: { attempt: 1, message } } as unknown as LiveState;
  assert.equal(outputSnapshotOf(live)?.parts[0]?.kind, "report");
});

// The built-in agent's live message, as the snapshot the stream consumes.
test("the live message becomes the generation's parts by content index, its last still open", () => {
  const tool = fauxToolCall("read", { path: "x" });
  const message: AssistantMessage = fauxAssistantMessage([fauxText("half"), fauxThinking("plan"), tool], { timestamp: 1_234 });
  const live = { run: { taskId: "task-1", inputs: [], turns: 2 }, generation: { attempt: 3, message } } as unknown as LiveState;
  assert.deepEqual(outputSnapshotOf(live), {
    gen: "task-1:2:3",
    at: 1_234,
    parts: [
      { index: 0, kind: "text", text: "half", closed: true },
      { index: 1, kind: "thinking", text: "plan", closed: true },
      { index: 2, kind: "tool_call", text: "read", closed: false, meta: { tool: "read", callId: tool.id } },
    ],
  });
  assert.equal(outputSnapshotOf({ generation: { attempt: 1, retry: { at: 1, error: "rate limited" } } } as unknown as LiveState), undefined);
  assert.equal(outputSnapshotOf({ run: { taskId: "t", inputs: [], turns: 0 }, generation: { attempt: 1, message: fauxAssistantMessage([fauxText("")]) } } as unknown as LiveState), undefined);
});
