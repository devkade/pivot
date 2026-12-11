import assert from "node:assert/strict";
import { test } from "node:test";
import { MemoryStorage } from "@earendil-works/pi-durable/storage/memory";
import { createFakeMessenger } from "@pivot/extension-api/testing";
import { CoreError } from "../src/errors.ts";
import { deliverInput, execForFollowUps, mainForFollowUps, newTicket, periodsSettled, post, withFollow } from "./follow-kit.ts";
import { parseCandidates } from "./follow-format.ts";
import { deferred, observedTelemetry, SOURCE, startPivot, withTimeout, type Started } from "./kit.ts";
import { profileExecutor, shield, TEST_OPTIONS } from "./recovery-kit.ts";

const OTHER = "fake:thread:other";

const invalid = (promise: Promise<unknown>) =>
  assert.rejects(promise, (error: unknown) => error instanceof CoreError && error.code === "invalid_input" && !error.retryable);

const subscribers = async (pivot: Started, thread: string) =>
  (await pivot.core.read({ kind: "thread", threadKey: thread as never }))?.tickets;

const deliveredOf = async (pivot: Started, triggerId: string) => {
  const disposition = await pivot.core.read({ kind: "disposition", source: SOURCE, triggerId });
  return disposition?.kind === "main-session" ? disposition.delivered : undefined;
};

test("AT1: a message that links a ticket is delivered and its thread attached; later messages there reach Main with the ticket", TEST_OPTIONS, async () => {
  const hold = deferred();
  await withFollow({ gates: { 0: hold.promise } }, async ({ pivot, main, executor, telemetry }) => {
    const { ticketId, startThread } = await newTicket(pivot, () => executor.whenStarted(1));
    const link = await post(pivot, OTHER, `LINK: change this {thread:${startThread}}`);
    // Main's calls: the message (deliver with attachThread), the tool result (reply), the reply's result.
    await withTimeout(main.whenCalls(3), "Main to deliver the linked message");
    await telemetry.waitEnded("pivot.deliver");

    assert.match(main.calls[1]!.text, /follow-up recorded for delivery; this thread now follows the ticket$/);
    assert.deepEqual(await subscribers(pivot, OTHER), [ticketId]);
    assert.deepEqual((await pivot.core.read({ kind: "ticket", ticketId }))?.threads, [startThread, OTHER]);
    assert.deepEqual(await deliveredOf(pivot, link.triggerId), [ticketId]);
    await withTimeout(executor.whenDelivered(1), "the linked message handoff");
    assert.equal(executor.deliveries.length, 1);

    const before = main.calls.length;
    await pivot.messenger.emit({ text: "btw, some chat", inThread: OTHER as never, addressed: false });
    await withTimeout(main.whenCalls(before + 1), "the unaddressed message to reach Main");
    const cards = parseCandidates(main.calls[before]!.text).cards;
    assert.deepEqual(
      cards.map((card) => [card.ticketId, card.stage, card.via, card.delivery]),
      [[ticketId, "open", ["attached-thread"], "continue"]],
    );
    hold.resolve();
  });
});

test("AT2: attaching to a ticket the message does not point at is refused and nothing is recorded", TEST_OPTIONS, async () => {
  const hold = deferred();
  await withFollow({ gates: { 0: hold.promise } }, async ({ pivot, executor }) => {
    const { ticketId, startThread } = await newTicket(pivot, () => executor.whenStarted(1));
    const trigger = await post(pivot, OTHER, "something else entirely");

    await invalid(pivot.core.deliver(deliverInput(ticketId, trigger, true)));
    assert.equal(executor.deliveries.length, 0, "the delivery and the attach are one commit");
    assert.deepEqual(await subscribers(pivot, OTHER), []);
    assert.deepEqual(await deliveredOf(pivot, trigger.triggerId), []);
    assert.deepEqual((await pivot.core.read({ kind: "ticket", ticketId }))?.threads, [startThread]);
    hold.resolve();
  });
});

test("AT3: a thread that is a channel stream cannot be attached", TEST_OPTIONS, async () => {
  const hold = deferred();
  await withFollow({ gates: { 0: hold.promise } }, async ({ pivot, main, executor }) => {
    const { ticketId, startThread } = await newTicket(pivot, () => executor.whenStarted(1));
    const trigger = await post(pivot, pivot.messenger.channel, `see {thread:${startThread}}`);
    await withTimeout(main.whenCalls(1), "the message to reach Main");
    assert.equal(parseCandidates(main.calls[0]!.text).cards[0]?.attach, "not-possible");

    await invalid(pivot.core.deliver(deliverInput(ticketId, trigger, true)));
    assert.equal(executor.deliveries.length, 0);
    assert.deepEqual(await subscribers(pivot, pivot.messenger.channel), []);
    assert.deepEqual(await deliveredOf(pivot, trigger.triggerId), []);
    hold.resolve();
  });
});

test("AT4: attach and Resume in one call; both survive a reopen", TEST_OPTIONS, async () => {
  const main = mainForFollowUps();
  const exec = execForFollowUps();
  const executor = profileExecutor({ submit: true });
  const base = new MemoryStorage();
  const messenger = createFakeMessenger();
  const telemetry = observedTelemetry();
  const first = await startPivot({ main, exec, executor: executor.extension, messenger, storage: shield(base), telemetry });
  let second: Started | undefined;
  try {
    const { ticketId, startThread } = await newTicket(first, () => executor.whenStarted(1));
    await telemetry.waitFor(periodsSettled(first, ticketId, 1), "the first period to end and seal");
    await post(first, OTHER, `LINK: continue {thread:${startThread}}`);
    await telemetry.waitEnded("pivot.deliver");
    await telemetry.waitFor(periodsSettled(first, ticketId, 2), "the resumed period to end and seal");
    await first.stop();

    second = await startPivot({ main, exec, executor: executor.extension, messenger: messenger.restart(), storage: shield(base) });
    assert.deepEqual(await second.probe.periods(ticketId), [
      { reason: "start", hasPrev: false, status: "completed" },
      { reason: "resume", hasPrev: true, status: "completed" },
    ]);
    assert.deepEqual(await subscribers(second, OTHER), [ticketId]);
    assert.deepEqual((await second.core.read({ kind: "ticket", ticketId }))?.threads, [startThread, OTHER]);
    assert.equal(executor.starts.length, 2, "the reopen started nothing again");
  } finally {
    await second?.stop();
    await first.stop().catch(() => undefined);
  }
});

test("AT5: repeating an attaching delivery returns the recorded result, whatever the repeat asks", TEST_OPTIONS, async () => {
  const hold = deferred();
  await withFollow({ gates: { 0: hold.promise } }, async ({ pivot, executor }) => {
    const { ticketId, startThread } = await newTicket(pivot, () => executor.whenStarted(1));
    const trigger = await post(pivot, OTHER, `see {thread:${startThread}}`);

    const attached = { result: "delivered", ticketId, attached: true };
    assert.deepEqual(await pivot.core.deliver(deliverInput(ticketId, trigger, true)), attached);
    assert.deepEqual(await pivot.core.deliver(deliverInput(ticketId, trigger, true)), attached);
    assert.deepEqual(await pivot.core.deliver(deliverInput(ticketId, trigger, false)), attached);
    assert.deepEqual(await pivot.core.deliver(deliverInput(ticketId, trigger)), attached);
    assert.deepEqual(await subscribers(pivot, OTHER), [ticketId]);
    assert.equal((await pivot.core.read({ kind: "ticket", ticketId }))?.threads.length, 2);
    assert.equal(executor.deliveries.length, 1);
    hold.resolve();
  });
});

test("AT6: a thread that already follows the ticket is not attached again", TEST_OPTIONS, async () => {
  const hold = deferred();
  await withFollow({ gates: { 0: hold.promise } }, async ({ pivot, executor }) => {
    const { ticketId, startThread } = await newTicket(pivot, () => executor.whenStarted(1));

    const inStart = await post(pivot, startThread, "a message in the Start Thread");
    assert.deepEqual(await pivot.core.deliver(deliverInput(ticketId, inStart, true)), { result: "delivered", ticketId, attached: false });
    assert.deepEqual(await subscribers(pivot, startThread), [ticketId]);

    const link = await post(pivot, OTHER, `see {thread:${startThread}}`);
    assert.equal((await pivot.core.deliver(deliverInput(ticketId, link, true))).attached, true);
    const again = await post(pivot, OTHER, "another message in the Attached Thread");
    assert.deepEqual(await pivot.core.deliver(deliverInput(ticketId, again, true)), { result: "delivered", ticketId, attached: false });
    assert.deepEqual(await subscribers(pivot, OTHER), [ticketId]);
    assert.deepEqual((await pivot.core.read({ kind: "ticket", ticketId }))?.threads, [startThread, OTHER]);
    hold.resolve();
  });
});

test("AT7: a similar topic without a link is not attached, however Main asks", TEST_OPTIONS, async () => {
  const hold = deferred();
  await withFollow({ gates: { 0: hold.promise } }, async ({ pivot, main, executor }) => {
    const { ticketId } = await newTicket(pivot, () => executor.whenStarted(1));
    const trigger = await post(pivot, OTHER, `ASKLINK:${ticketId} the login page again`);
    // Main's calls: the message (deliver with attachThread), the tool result (reply), the reply's result.
    await withTimeout(main.whenCalls(3), "Main to try the deliver tool");

    assert.match(main.calls[1]!.text, /^invalid_input: /);
    assert.deepEqual(await subscribers(pivot, OTHER), []);
    assert.deepEqual(await deliveredOf(pivot, trigger.triggerId), []);
    assert.equal(executor.deliveries.length, 0);
    hold.resolve();
  });
});

test("AT8: attaching is Main's decision: a link from another ticket's thread attaches only when asked", TEST_OPTIONS, async () => {
  const hold = deferred();
  await withFollow({ gates: { 0: hold.promise, 1: hold.promise } }, async ({ pivot, main, exec, executor }) => {
    const a = await newTicket(pivot, () => executor.whenStarted(1), "first piece of work");
    const b = await newTicket(pivot, () => executor.whenStarted(2), "second piece of work");
    await withTimeout(exec.whenCalls(2), "both runs, held at the gate");

    await post(pivot, a.startThread, `ASK:${b.ticketId} B has a typo {thread:${b.startThread}}`);
    await withTimeout(main.whenCalls(3), "Main to deliver without attaching");
    assert.deepEqual(await subscribers(pivot, a.startThread), [a.ticketId], "asked without attachThread: the thread stays with A");

    await post(pivot, a.startThread, `ASKLINK:${b.ticketId} B has a typo {thread:${b.startThread}}`);
    await withTimeout(main.whenCalls(6), "Main to deliver and attach");
    assert.deepEqual(await subscribers(pivot, a.startThread), [a.ticketId, b.ticketId]);

    await post(pivot, a.startThread, "btw, some chat");
    await withTimeout(main.whenCalls(7), "the next message to reach Main");
    const cards = parseCandidates(main.calls[6]!.text).cards;
    assert.deepEqual(cards.map((card) => card.ticketId).sort(), [a.ticketId, b.ticketId].sort());
    hold.resolve();
  });
});
