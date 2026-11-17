import assert from "node:assert/strict";
import { test } from "node:test";
import { createFakeExecutor } from "@pivot/extension-api/testing";
import { call, parseTrigger, say, scripted, withPivot } from "./kit.ts";

// The reply tool used to key its Receipt on the run (`tool:<taskId>`), so a second reply in the same run committed
// nothing and printed the first Receipt's id: two answers collapsed into one message. One Receipt per call now.

const OPTIONS = { timeout: 30_000 };

test("RT1: two reply calls in one run post two messages, each with its own Receipt", OPTIONS, async () => {
  let thread = "";
  let results = 0;
  const main = scripted((last) => {
    if (last.role === "toolResult") {
      results += 1;
      if (results === 1) return call("reply", { threadKey: thread, text: "and the second thing" });
      return say("");
    }
    const trigger = parseTrigger(last.text);
    if (!trigger) return say("");
    thread = trigger.thread;
    return call("reply", { threadKey: trigger.thread, text: "the first thing" });
  });

  await withPivot({ main, executor: createFakeExecutor() }, async ({ messenger, probe, core }) => {
    await messenger.emit({ text: "two questions, please" });
    await probe.mainIdle();

    assert.deepEqual(messenger.sent.map((message) => message.text), ["the first thing", "and the second thing"], "both replies were sent");
    const ids = messenger.sent.map((message) => message.messageId);
    assert.equal(new Set(ids).size, 2, "two Receipts, not one Receipt reported twice");
    for (const id of ids) {
      const receipt = await core.read({ kind: "receipt", messageId: id! });
      assert.equal(receipt?.status, "sent");
    }
    assert.deepEqual(await probe.pendingReceipts(), []);
  });
});

test("RT2: two identical replies in one run are still two Receipts, because the key is the call and not the text", OPTIONS, async () => {
  // The key is `taskId` plus `callId`, which Durable keeps stable across a rerun: a replay of one call lands on one
  // Receipt, while a second call that happens to say the same thing is a second message.
  let thread = "";
  let results = 0;
  const main = scripted((last) => {
    if (last.role === "toolResult") {
      results += 1;
      if (results === 1) return call("reply", { threadKey: thread, text: "same words" });
      return say("");
    }
    const trigger = parseTrigger(last.text);
    if (!trigger) return say("");
    thread = trigger.thread;
    return call("reply", { threadKey: trigger.thread, text: "same words" });
  });

  await withPivot({ main, executor: createFakeExecutor() }, async ({ messenger, probe, core }) => {
    await messenger.emit({ text: "say it twice" });
    await probe.mainIdle();
    assert.deepEqual(messenger.sent.map((message) => message.text), ["same words", "same words"]);
    const ids = new Set(messenger.sent.map((message) => message.messageId));
    assert.equal(ids.size, 2);
    for (const id of ids) assert.equal((await core.read({ kind: "receipt", messageId: id! }))?.status, "sent");
  });
});
