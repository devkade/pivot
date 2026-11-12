import assert from "node:assert/strict";
import { test } from "node:test";
import type { SendAttempt } from "@pivot/extension-api";
import { createFakeExecutor, createFakeMessenger } from "@pivot/extension-api/testing";
import { say, scripted, withPivot } from "../kit.ts";
import { TEST_OPTIONS } from "../recovery-kit.ts";

function spied() {
  const messenger = createFakeMessenger();
  const attempts: (SendAttempt | undefined)[] = [];
  const original = messenger.send.bind(messenger);
  messenger.send = async (thread, text, messageId, attempt) => {
    attempts.push(attempt);
    return original(thread, text, messageId, attempt);
  };
  return { messenger, attempts };
}

test("deliverReceipt counts an attempt before the send: the first goes out plain, a retry carries earlierAttemptAt", TEST_OPTIONS, async () => {
  const { messenger, attempts } = spied();
  let clock = Date.now();
  await withPivot({ main: scripted(() => say("ok")), executor: createFakeExecutor(), messenger, now: () => clock }, async ({ core, probe }) => {
    await messenger.emit({ text: "hi", addressed: false });

    const first = await core.reply({ threadKey: messenger.channel, text: "one", idempotencyKey: "k1" });
    assert.equal(first.receipt.status, "sent");
    assert.equal(first.receipt.attempts, 1);
    assert.equal(attempts[0], undefined, "attempts = 0 sends without an attempt");

    messenger.failNextSends(1);
    clock += 1000;
    const failedAt = clock;
    const failed = await core.reply({ threadKey: messenger.channel, text: "two", idempotencyKey: "k2" });
    assert.equal(failed.receipt.status, "pending", "a throwing send keeps the Receipt pending");
    assert.equal(failed.receipt.attempts, 1, "and counts the attempt");
    assert.equal(attempts[1], undefined);
    assert.deepEqual(await probe.pendingReceipts(), [failed.receipt.messageId], "a pending Receipt stays in the outbox index");

    clock += 1000;
    const retried = await core.reply({ threadKey: messenger.channel, text: "two", idempotencyKey: "k2" });
    assert.equal(retried.receipt.status, "sent");
    assert.equal(retried.receipt.attempts, 2);
    assert.deepEqual(attempts[2], { earlierAttemptAt: failedAt }, "attempts > 0 is in doubt: the extension is told when the earlier one began");
    assert.deepEqual(await probe.pendingReceipts(), [], "a sent Receipt leaves the index");
    assert.equal(messenger.sent.length, 2);
  });
});

test("gone is final and leaves the outbox index", TEST_OPTIONS, async () => {
  const { messenger, attempts } = spied();
  await withPivot({ main: scripted(() => say("ok")), executor: createFakeExecutor(), messenger }, async ({ core, probe }) => {
    const other = (await messenger.emit({ text: "elsewhere", addressed: false })).threadKeys[0];
    messenger.deleteThread(other);
    const gone = await core.reply({ threadKey: other, text: "three", idempotencyKey: "k3" });
    assert.equal(gone.receipt.status, "gone");
    assert.deepEqual(await probe.pendingReceipts(), []);
    const again = await core.reply({ threadKey: other, text: "three", idempotencyKey: "k3" });
    assert.deepEqual(again.receipt, gone.receipt);
    assert.equal(attempts.length, 1, "a final Receipt is never sent again");
  });
});

test("the sweeper skips Receipts inside their backoff, retries after it, and stops at 8 attempts", TEST_OPTIONS, async () => {
  const { messenger, attempts } = spied();
  let clock = Date.now();
  await withPivot({ main: scripted(() => say("ok")), executor: createFakeExecutor(), messenger, now: () => clock }, async ({ core, probe }) => {
    await messenger.emit({ text: "hi", addressed: false });
    messenger.failNextSends(1000);
    const start = clock;
    const stuck = (await core.reply({ threadKey: messenger.channel, text: "never", idempotencyKey: "k4" })).receipt;
    const attemptsNow = async () => (await core.read({ kind: "receipt", messageId: stuck.messageId }))?.attempts;
    assert.equal(stuck.attempts, 1);

    clock = start + 9_999;
    await probe.sweepOutbox();
    assert.equal(await attemptsNow(), 1, "inside the backoff of 5 s * 2^1");
    clock = start + 10_000;
    await probe.sweepOutbox();
    assert.equal(await attemptsNow(), 2, "at the end of it");
    clock = start + 10_000 + 19_999;
    await probe.sweepOutbox();
    assert.equal(await attemptsNow(), 2, "inside 5 s * 2^2");
    clock = start + 10_000 + 20_000;
    await probe.sweepOutbox();
    assert.equal(await attemptsNow(), 3);

    for (let pass = 0; pass < 12; pass += 1) {
      clock += 3_600_000;
      await probe.sweepOutbox();
    }
    assert.equal(await attemptsNow(), 8, "the sweeper stops at the 8th attempt");
    assert.equal(attempts.length, 8, "one send per attempt");
    assert.deepEqual(await probe.pendingReceipts(), [stuck.messageId], "a stuck Receipt stays pending and visible, never dropped");
    assert.equal(messenger.sent.length, 0, "and nothing was posted blind");
  });
});
