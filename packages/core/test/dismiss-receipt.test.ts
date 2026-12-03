import assert from "node:assert/strict";
import { test } from "node:test";
import { createFakeExecutor, createFakeMessenger } from "@pivot/extension-api/testing";
import { CoreError, type Receipt } from "../src/index.ts";
import { say, scripted, withPivot } from "./kit.ts";

const lostKey = (messageId: string): string => `core/answer-not-delivered:${messageId}`;

test("dismissReceipt closes a failed answer: it leaves the health board, the Receipt and its text stay, nothing is sent", async () => {
  const messenger = createFakeMessenger();
  let clock = Date.now();
  await withPivot({ main: scripted(() => say("ok")), executor: createFakeExecutor(), messenger, now: () => clock }, async ({ core, probe }) => {
    await messenger.emit({ text: "hi", addressed: false });
    messenger.failNextSends(1000);
    const lost = (await core.reply({ threadKey: messenger.channel, text: "never", idempotencyKey: "lost" })).receipt;
    const other = (await core.reply({ threadKey: messenger.channel, text: "also never", idempotencyKey: "other" })).receipt;
    for (let pass = 0; pass < 12; pass += 1) {
      clock += 3_600_000;
      await probe.sweepOutbox();
    }
    const before = (await core.read({ kind: "health" })).map((entry) => entry.key);
    assert.ok(before.includes(lostKey(lost.messageId)) && before.includes(lostKey(other.messageId)), "both are on the board");
    const sentBefore = messenger.sent.length;

    clock += 1_000;
    const closed = await core.dismissReceipt({ messageId: lost.messageId, by: "kade" });
    assert.equal(closed.status, "failed", "still the answer that never arrived");
    assert.equal(closed.text, "never");
    assert.equal(closed.dismissedAt, clock);
    assert.equal(closed.dismissedBy, "kade");

    const after = (await core.read({ kind: "health" })).map((entry) => entry.key);
    assert.deepEqual(after, before.filter((key) => key !== lostKey(lost.messageId)), "only that entry left the board");
    assert.deepEqual(await core.read({ kind: "receipt", messageId: lost.messageId }), closed, "the Receipt reads back with its text");

    clock += 1_000;
    assert.deepEqual(await core.dismissReceipt({ messageId: lost.messageId, by: "someone else" }), closed, "a repeat changes nothing");
    for (let pass = 0; pass < 3; pass += 1) {
      clock += 3_600_000;
      await probe.sweepOutbox();
    }
    assert.equal(messenger.sent.length, sentBefore, "nothing was sent");
    assert.equal((await core.read({ kind: "receipt", messageId: lost.messageId }))?.attempts, closed.attempts, "never attempted again");
  });
});

test("dismissReceipt refuses an unknown messageId and a Receipt that is not failed", async () => {
  await withPivot({ main: scripted(() => say("ok")), executor: createFakeExecutor() }, async ({ core, messenger }) => {
    await messenger.emit({ text: "hi", addressed: false });
    const sent: Receipt = (await core.reply({ threadKey: messenger.channel, text: "landed", idempotencyKey: "ok" })).receipt;
    assert.equal(sent.status, "sent");
    const refused = (error: unknown): boolean => error instanceof CoreError && error.code === "invalid_input";
    await assert.rejects(core.dismissReceipt({ messageId: "r_nothing", by: "kade" }), refused);
    await assert.rejects(core.dismissReceipt({ messageId: sent.messageId, by: "kade" }), refused);
    await assert.rejects(core.dismissReceipt({ messageId: sent.messageId, by: " " }), refused, "who closes it is required");
    assert.equal((await core.read({ kind: "receipt", messageId: sent.messageId }))?.dismissedAt, undefined);
  });
});
