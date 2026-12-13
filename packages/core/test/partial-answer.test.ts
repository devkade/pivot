// What the follow stream says a conversation is writing now, before the answer is an entry.
import assert from "node:assert/strict";
import { test } from "node:test";
import { fauxAssistantMessage, fauxText, fauxThinking, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import type { LiveState } from "@earendil-works/pi-durable";
import { partialAnswerOf, samePartialAnswer } from "../src/partial-answer.ts";

// A live document as Durable stores it: the fixtures fill only what the derivation reads.
const live = (message: AssistantMessage | undefined, over: Partial<LiveState> = {}): LiveState =>
  ({
    run: { taskId: "task-1", inputs: [], turns: 2 },
    generation: { attempt: 3, ...(message === undefined ? {} : { message }) },
    ...over,
  }) as LiveState;

test("a message's parts become blocks by content index, the last still open", () => {
  const message = fauxAssistantMessage([fauxText("half"), fauxThinking("plan"), fauxToolCall("read", { path: "x" })], { timestamp: 1_234 });
  assert.deepEqual(partialAnswerOf(live(message)), {
    gen: "task-1:2:3",
    since: 1_234,
    blocks: [
      { index: 0, kind: "text", text: "half", closed: true },
      { index: 1, kind: "thinking", text: "plan", closed: true },
      { index: 2, kind: "tool_call", text: "read", closed: false },
    ],
  });
});

test("a growing last text part is open; a message with no text is no partial answer", () => {
  const growing = fauxAssistantMessage([fauxText("one"), fauxText("two")], { timestamp: 5 });
  assert.deepEqual(partialAnswerOf(live(growing))?.blocks.at(-1), { index: 1, kind: "text", text: "two", closed: false });
  assert.equal(partialAnswerOf(live(fauxAssistantMessage([fauxText("")], { timestamp: 5 }))), undefined);
});

test("a retry or a finished generation has no partial answer", () => {
  assert.equal(partialAnswerOf(undefined), undefined);
  assert.equal(partialAnswerOf(live(undefined)), undefined);
  assert.equal(partialAnswerOf(live(undefined, { generation: { attempt: 2, retry: { from: 1, at: 10, error: "rate limited" } } })), undefined);
  // A generation without run control is not an answer either; the minimal document stands in for the shape Durable allows.
  const noRun = { generation: { attempt: 1, message: fauxAssistantMessage([fauxText("half")]) } } as unknown as LiveState;
  assert.equal(partialAnswerOf(noRun), undefined);
});

test("the same answer is skipped; a changed text, closed flag or generation is sent", () => {
  const one = partialAnswerOf(live(fauxAssistantMessage([fauxText("half")], { timestamp: 5 })));
  const same = partialAnswerOf(live(fauxAssistantMessage([fauxText("half")], { timestamp: 5 })));
  assert.equal(samePartialAnswer(one, same), true);
  const longer = partialAnswerOf(live(fauxAssistantMessage([fauxText("half a")], { timestamp: 5 })));
  assert.equal(samePartialAnswer(one, longer), false);
  const closed = one === undefined ? undefined : { ...one, blocks: one.blocks.map((block) => ({ ...block, closed: true })) };
  assert.equal(samePartialAnswer(one, closed), false);
  const otherGen = one === undefined ? undefined : { ...one, gen: "task-2:0:1" };
  assert.equal(samePartialAnswer(one, otherGen), false);
  assert.equal(samePartialAnswer(one, undefined), false);
  assert.equal(samePartialAnswer(undefined, undefined), true);
});
