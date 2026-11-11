import assert from "node:assert/strict";
import { test } from "node:test";
import { threadKey } from "@pivot/extension-api";
import { createFakeExecutor } from "@pivot/extension-api/testing";
import { CoreError } from "../src/index.ts";
import { say, scripted, withPivot } from "./kit.ts";

test("reply sends once per idempotencyKey, rejects unknown threads, keeps failed sends pending and gone final", { timeout: 30_000 }, async () => {
  await withPivot({ main: scripted(() => say("ok")), executor: createFakeExecutor() }, async ({ core, messenger }) => {
    await messenger.emit({ text: "hi", addressed: false });

    const first = await core.reply({ threadKey: messenger.channel, text: "one", idempotencyKey: "k1" });
    const repeat = await core.reply({ threadKey: messenger.channel, text: "one", idempotencyKey: "k1" });
    assert.equal(first.receipt.status, "sent");
    assert.equal(first.receipt.attempts, 1);
    assert.deepEqual(repeat, first);
    assert.equal(messenger.sent.length, 1);
    assert.deepEqual(await core.read({ kind: "receipt", messageId: first.receipt.messageId }), first.receipt);

    await assert.rejects(
      core.reply({ threadKey: threadKey("fake:nowhere"), text: "lost", idempotencyKey: "k0" }),
      (error: unknown) => error instanceof CoreError && error.code === "unknown_thread" && !error.retryable,
    );

    messenger.failNextSends(1);
    const failed = await core.reply({ threadKey: messenger.channel, text: "two", idempotencyKey: "k2" });
    assert.equal(failed.receipt.status, "pending");
    assert.equal(failed.receipt.attempts, 1);
    assert.equal(messenger.sent.length, 1, "the failed send posted nothing");
    const retried = (await core.reply({ threadKey: messenger.channel, text: "two", idempotencyKey: "k2" })).receipt;
    assert.equal(retried.status, "sent", "a repeated reply delivers a Receipt that is still pending");
    assert.equal(retried.attempts, 2);
    assert.equal(messenger.sent.length, 2);
    assert.deepEqual((await core.reply({ threadKey: messenger.channel, text: "two", idempotencyKey: "k2" })).receipt, retried);
    assert.equal(messenger.sent.length, 2, "a sent Receipt is final");

    const other = threadKey("fake:other");
    await messenger.emit({ text: "elsewhere", addressed: false, inThread: other });
    messenger.deleteThread(other);
    const gone = await core.reply({ threadKey: other, text: "three", idempotencyKey: "k3" });
    assert.equal(gone.receipt.status, "gone");
    assert.deepEqual((await core.reply({ threadKey: other, text: "three", idempotencyKey: "k3" })).receipt, gone.receipt);
    assert.equal((await core.read({ kind: "receipt", messageId: gone.receipt.messageId }))?.status, "gone");
    assert.equal(messenger.sent.length, 2);
  });
});
