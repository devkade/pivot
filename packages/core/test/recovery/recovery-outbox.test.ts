import assert from "node:assert/strict";
import { test } from "node:test";
import { MemoryStorage } from "@earendil-works/pi-durable/storage/memory";
import type { SendAttempt } from "@pivot/extension-api";
import { createFakeExecutor, createFakeMessenger, type FakeMessenger } from "@pivot/extension-api/testing";
import fc from "fast-check";
import { CTX } from "../../src/ctx.ts";
import type { PivotEvent } from "../../src/index.ts";
import { deferred, observedTelemetry, say, scripted, startPivot, withPivot, withTimeout } from "../kit.ts";
import { crashAt, fell, shield, TEST_OPTIONS } from "../recovery-kit.ts";

function spied(messenger: FakeMessenger = createFakeMessenger()) {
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

// A retry that posts nothing (its in-doubt lookup failed) must not move the time the Channel measures its doubt from:
// a piece of the first attempt may be on the platform, and its dedupe there ages from when it landed. The Discord
// messenger trusts its nonces for 120 s after earlierAttemptAt; attempt 5 starts 150 s after attempt 1.
test("every retry carries the first attempt's time, not the last one's, while lookups keep failing", TEST_OPTIONS, async () => {
  const { messenger, attempts } = spied();
  let clock = Date.now();
  await withPivot({ main: scripted(() => say("ok")), executor: createFakeExecutor(), messenger, now: () => clock }, async ({ core, probe }) => {
    await messenger.emit({ text: "hi", addressed: false });
    messenger.failNextSends(1);
    const start = clock;
    const stuck = (await core.reply({ threadKey: messenger.channel, text: "in doubt", idempotencyKey: "k7" })).receipt;
    messenger.failNextLookups(3);
    for (const at of [10_000, 30_000, 70_000, 150_000]) {
      clock = start + at;
      await probe.sweepOutbox();
    }
    const landed = await core.read({ kind: "receipt", messageId: stuck.messageId });
    assert.equal(landed?.attempts, 5, "one attempt per sweep, each at the end of its backoff");
    assert.equal(landed?.status, "sent");
    assert.deepEqual(attempts.slice(1), Array(4).fill({ earlierAttemptAt: start }), "attempts 2 to 5 all measure from attempt 1");
  });
});

test("a2bbad4c: retries preserve the first attempt time, including after opening a legacy Receipt", TEST_OPTIONS, async () => {
  const gaps = (minLength: number, maxLength: number) => fc.array(fc.integer({ min: 1, max: 180_000 }), { minLength, maxLength });
  const property = fc.asyncProperty(fc.boolean(), gaps(1, 2), gaps(2, 4), async (legacy, priorGaps, retryGaps) => {
    const base = new MemoryStorage();
    const storage = shield(base);
    const { messenger, attempts } = spied();
    const firstAt = 1_000_000;
    let clock = firstAt;
    const config = { main: scripted(() => say("ok")), executor: createFakeExecutor(), messenger, storage, now: () => clock };
    const reply = { threadKey: messenger.channel, text: "in doubt", idempotencyKey: "anchor" };
    const messageId = await withPivot(config, async ({ core }) => {
      await messenger.emit({ text: "hi", addressed: false });
      messenger.failNextSends(priorGaps.length + 1);
      const first = (await core.reply(reply)).receipt;
      assert.equal(first.status, "pending");
      assert.equal(attempts[0], undefined);
      for (const gap of priorGaps) {
        clock += gap;
        assert.equal((await core.reply(reply)).receipt.status, "pending");
      }
      return first.messageId;
    });

    const lastPriorAt = clock;
    if (legacy) {
      const record = await base.findDocument({ kind: "pivot.receipt", scope: { kind: "session" }, key: messageId }, "current", CTX);
      assert.ok(record);
      const doc = await base.document(record.id, "current", CTX);
      assert.ok(doc);
      const { firstAttemptAt: _firstAttemptAt, ...value } = doc.value;
      const change = { type: "document.change", id: record.id, content: { kind: "base", version: doc.version, value } } as const;
      assert.equal((await base.commit([[change]], () => {}, CTX)).kind, "stored");
    }

    attempts.length = 0;
    messenger.failNextLookups(retryGaps.length);
    clock += retryGaps[0]!;
    const telemetry = observedTelemetry();
    await withPivot({ ...config, telemetry }, async ({ core }) => {
      await telemetry.waitEnded("pivot.recovery.outbox");
      const opening = await core.read({ kind: "receipt", messageId });
      assert.equal(opening?.status, "pending");
      assert.equal(opening?.attempts, priorGaps.length + 2);
      for (const [i, gap] of retryGaps.slice(1).entries()) {
        clock += gap;
        const receipt = (await core.reply(reply)).receipt;
        assert.equal(receipt.attempts, priorGaps.length + i + 3);
        assert.equal(receipt.status, "pending");
      }
      clock++;
      const sent = (await core.reply(reply)).receipt;
      assert.equal(sent.status, "sent");
      assert.equal(sent.attempts, priorGaps.length + retryGaps.length + 2);
      assert.deepEqual(attempts, Array.from({ length: retryGaps.length + 1 }, () => ({ earlierAttemptAt: legacy ? lastPriorAt : firstAt })));
      assert.deepEqual(messenger.posts(messenger.channel).map((post) => post.text), [reply.text]);
    });
  });
  await fc.assert(property, { seed: 0x22bbad4c, numRuns: 20, examples: [[true, [1], [1, 1]], [false, [1], [1, 1]]] });
});

// Attempt 1 posts and the process dies before recording it. After the restart attempt 2's lookup fails; attempt 3 must
// still look back to attempt 1, or it misses the post and sends the answer a second time.
test("after a restart and a failed lookup, the next retry still finds the post the crashed attempt made", TEST_OPTIONS, async () => {
  let clock = Date.now();
  const base = new MemoryStorage();
  const messenger = createFakeMessenger({ now: () => clock });
  const crash = crashAt("outbox.after-send");
  const config = { main: scripted(() => say("ok")), executor: createFakeExecutor(), now: () => clock };
  const first = await startPivot({ ...config, messenger, storage: crash.wrap(base), testHooks: crash.hooks });
  await messenger.emit({ text: "hi", addressed: false });
  const start = clock;
  void first.core.reply({ threadKey: messenger.channel, text: "landed", idempotencyKey: "k8" }).catch(() => undefined);
  await fell(first, crash);
  assert.deepEqual(messenger.posts(messenger.channel).map((post) => post.text), ["landed"], "attempt 1 posted before the crash");

  clock = start + 600_000;
  const { messenger: platform, attempts } = spied(messenger.restart());
  platform.failNextLookups(1);
  const afterOpen = deferred();
  const onEvent = (event: PivotEvent) => {
    if (event.kind === "receipt" && event.attempts === 2) afterOpen.resolve();
  };
  await withPivot({ ...config, messenger: platform, storage: shield(base), onEvent }, async ({ core, probe }) => {
    await withTimeout(afterOpen.promise, "the attempt of the pass after open");
    const [messageId] = await probe.pendingReceipts();
    assert.ok(messageId, "the failed lookup left the Receipt pending");
    clock += 30_000;
    await probe.sweepOutbox();
    const receipt = await core.read({ kind: "receipt", messageId });
    assert.equal(receipt?.status, "sent");
    assert.equal(receipt?.attempts, 3);
    assert.deepEqual(platform.posts(platform.channel).map((post) => post.text), ["landed"], "the answer is in the thread once");
    assert.deepEqual(attempts, [{ earlierAttemptAt: start }, { earlierAttemptAt: start }], "both retries measure from attempt 1");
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

test("the sweeper skips Receipts inside their backoff, retries after it, and ends an unsendable one as failed at 8 attempts", TEST_OPTIONS, async () => {
  const { messenger, attempts } = spied();
  let clock = Date.now();
  const events: PivotEvent[] = [];
  await withPivot(
    { main: scripted(() => say("ok")), executor: createFakeExecutor(), messenger, now: () => clock, onEvent: (event) => events.push(event) },
    async ({ core, probe }) => {
      await messenger.emit({ text: "hi", addressed: false });
      messenger.failNextSends(1000);
      const start = clock;
      const stuck = (await core.reply({ threadKey: messenger.channel, text: "never", idempotencyKey: "k4" })).receipt;
      const view = async () => core.read({ kind: "receipt", messageId: stuck.messageId });
      assert.equal(stuck.attempts, 1);

      clock = start + 9_999;
      await probe.sweepOutbox();
      assert.equal((await view())?.attempts, 1, "inside the backoff of 5 s * 2^1");
      clock = start + 10_000;
      await probe.sweepOutbox();
      assert.equal((await view())?.attempts, 2, "at the end of it");
      clock = start + 10_000 + 19_999;
      await probe.sweepOutbox();
      assert.equal((await view())?.attempts, 2, "inside 5 s * 2^2");
      clock = start + 10_000 + 20_000;
      await probe.sweepOutbox();
      assert.equal((await view())?.attempts, 3);

      // A failed send keeps the Channel's own words, so the reason survives in the state and not only in a span.
      assert.equal((await view())?.lastError, "fake messenger: send failed");

      for (let pass = 0; pass < 12; pass += 1) {
        clock += 3_600_000;
        await probe.sweepOutbox();
      }
      const ended = await view();
      assert.equal(ended?.attempts, 8, "the sweeper stops at the 8th attempt");
      assert.equal(ended?.status, "failed", "out of attempts: a terminal failed, not a Receipt pending for ever");
      assert.equal(ended?.lastError, "fake messenger: send failed");
      assert.equal(attempts.length, 8, "one send per attempt");
      assert.deepEqual(await probe.pendingReceipts(), [], "a failed Receipt leaves the outbox index: it is never retried");
      assert.equal(messenger.sent.length, 0, "nothing was posted blind");

      const final = events.filter((event) => event.kind === "receipt" && event.messageId === stuck.messageId && event.final === true);
      assert.deepEqual(final, [
        { kind: "receipt", messageId: stuck.messageId, threadKey: messenger.channel, result: "failed", attempts: 8, error: "fake messenger: send failed", final: true },
      ]);
      assert.ok(
        events.filter((event) => event.kind === "receipt").every((event) => event.kind !== "receipt" || event.error === "fake messenger: send failed"),
        "every attempt that failed carries the reason",
      );

      // The lost answer is visible to Main, with the thread, the size and the reason, so it can be sent again.
      const board = await core.read({ kind: "health" });
      const lost = board.find((entry) => entry.key === `core/answer-not-delivered:${stuck.messageId}`);
      assert.equal(lost?.status, "degraded");
      assert.match(lost?.detail ?? "", /^answer not delivered: thread fake:channel, 5 chars, last error fake messenger: send failed$/);
    },
  );
});

test("a Receipt that lands on its last attempt is sent, not failed", TEST_OPTIONS, async () => {
  const { messenger } = spied();
  let clock = Date.now();
  await withPivot({ main: scripted(() => say("ok")), executor: createFakeExecutor(), messenger, now: () => clock }, async ({ core, probe }) => {
    await messenger.emit({ text: "hi", addressed: false });
    messenger.failNextSends(7);
    const start = clock;
    const slow = (await core.reply({ threadKey: messenger.channel, text: "late", idempotencyKey: "k5" })).receipt;
    for (let pass = 0; pass < 8; pass += 1) {
      clock = start + 3_600_000 * (pass + 1);
      await probe.sweepOutbox();
    }
    const landed = await core.read({ kind: "receipt", messageId: slow.messageId });
    assert.equal(landed?.attempts, 8);
    assert.equal(landed?.status, "sent");
    assert.equal(landed?.lastError, undefined, "a landed Receipt keeps no error");
    assert.deepEqual(await probe.pendingReceipts(), []);
    const board = await core.read({ kind: "health" });
    assert.deepEqual(board.filter((entry) => entry.key.startsWith("core/answer-not-delivered")), [], "nothing is lost");
  });
});

// The sweeper runs every few seconds for the life of the process. A pass over an empty outbox did nothing and stored a
// span saying so; on the dev instance those were 20,151 of 30,953 spans in a week. Only the first pass of a process and
// a pass with something queued are recorded now, for the pass's own span and the opening sweep's below it.
test("an outbox sweep pass with nothing queued records no span; the first pass and a pass with a queued answer do", TEST_OPTIONS, async () => {
  const messenger = createFakeMessenger();
  const telemetry = observedTelemetry();
  let clock = Date.now();
  await withPivot({ main: scripted(() => say("ok")), executor: createFakeExecutor(), messenger, telemetry, outboxSweepMs: 5, now: () => clock }, async ({ core }) => {
    await telemetry.waitEnded("pivot.recovery.outbox");
    // About a dozen 5 ms passes over an empty outbox. The answer below is sent by one of these passes, which shows the
    // timer kept running while nothing was recorded.
    await new Promise((resolve) => setTimeout(resolve, 60));
    assert.equal(telemetry.endedCount("pivot.recovery.outbox"), 1, "idle passes after the first record no pass span");
    assert.equal(telemetry.endedCount("pivot.outbox.opening"), 1, "nor an opening-sweep span");

    await messenger.emit({ text: "hi", addressed: false });
    messenger.failNextSends(1);
    const stuck = (await core.reply({ threadKey: messenger.channel, text: "late", idempotencyKey: "k-idle" })).receipt;
    assert.equal(stuck.status, "pending");
    clock += 10 * 60_000;
    await telemetry.waitFor(async () => (await core.read({ kind: "receipt", messageId: stuck.messageId }))?.status === "sent", "a pass to send the queued answer");
    // The Receipt is committed `sent` inside the pass, before its span ends.
    await withTimeout(telemetry.waitEnded("pivot.recovery.outbox", 2), "the span of the pass that had an answer queued");
  });
});
