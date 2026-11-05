import assert from "node:assert/strict";
import { test } from "node:test";
import { deferred, SOURCE, withTimeout } from "./kit.ts";
import { FOLLOW_TEXT, newTicket, post, withFollow } from "./follow-kit.ts";
import { parseCandidates } from "./follow-format.ts";
import { TEST_OPTIONS } from "./recovery-kit.ts";

// F1: with `routing.fanout` on, a follow-up in a Thread exactly one live Ticket subscribes goes straight to that
// Ticket's Executor, with no Main Session turn; off (the default), today's behaviour is unchanged byte for byte.

test("F1-off: fan-out off, a follow-up still reaches the Main Session and nothing delivers without it", TEST_OPTIONS, async () => {
  const hold = deferred();
  await withFollow({ gates: { 0: hold.promise } }, async ({ pivot, main, executor }) => {
    const { ticketId, startThread } = await newTicket(pivot, () => executor.whenStarted(1));
    const trigger = await post(pivot, startThread, FOLLOW_TEXT);
    await withTimeout(main.whenCalls(1), "the follow-up to reach Main");

    const disposition = await pivot.core.read({ kind: "disposition", source: SOURCE, triggerId: trigger.triggerId });
    assert.equal(disposition?.kind, "main-session");
    assert.deepEqual(disposition?.kind === "main-session" ? disposition.candidates : [], [ticketId]);
    assert.equal(executor.deliveries.length, 0, "fan-out is off: the Executor takes nothing until Main calls deliver");
    hold.resolve();
  });
});

test("F1-on: fan-out hands a follow-up straight to the subscribed ticket's Executor, Main takes no turn", TEST_OPTIONS, async () => {
  const hold = deferred();
  await withFollow({ gates: { 0: hold.promise }, routing: { fanout: true } }, async ({ pivot, main, executor, telemetry }) => {
    const { ticketId, startThread } = await newTicket(pivot, () => executor.whenStarted(1));
    const callsBefore = main.calls.length;

    const trigger = await post(pivot, startThread, FOLLOW_TEXT);
    await withTimeout(executor.whenDelivered(1), "the follow-up to reach the Executor");
    await telemetry.waitEnded("pivot.deliver");

    const disposition = await pivot.core.read({ kind: "disposition", source: SOURCE, triggerId: trigger.triggerId });
    assert.deepEqual(disposition, { kind: "ticket", ticketId });
    assert.equal(main.calls.length, callsBefore, "Main saw no turn for the follow-up");
    assert.equal(executor.deliveries.length, 1);
    assert.ok(executor.deliveries[0]!.input.includes(FOLLOW_TEXT), "the Executor's delivery carries the follow-up text");
    hold.resolve();
  });
});

test("F1-duplicate: a repeated Trigger delivers to the Executor once", TEST_OPTIONS, async () => {
  const hold = deferred();
  await withFollow({ gates: { 0: hold.promise }, routing: { fanout: true } }, async ({ pivot, executor, telemetry }) => {
    const { ticketId, startThread } = await newTicket(pivot, () => executor.whenStarted(1));
    const trigger = await post(pivot, startThread, FOLLOW_TEXT);
    await withTimeout(executor.whenDelivered(1), "the first delivery");
    await telemetry.waitEnded("pivot.deliver");

    const replay = await pivot.core.receive(trigger);
    assert.equal(replay.result, "duplicate");
    assert.deepEqual(replay.disposition, { kind: "ticket", ticketId });
    assert.equal(executor.deliveries.length, 1, "the duplicate recorded nothing new and delivered nothing new");
    hold.resolve();
  });
});

test("F1-stopped: a stopped ticket is not fan-out's to take; the follow-up falls back to the Main Session", TEST_OPTIONS, async () => {
  const hold = deferred();
  await withFollow({ gates: { 0: hold.promise }, routing: { fanout: true } }, async ({ pivot, main, executor, telemetry }) => {
    const { ticketId, startThread } = await newTicket(pivot, () => executor.whenStarted(1));
    // Stops the still-gated first period; the gate is released so the task can actually observe the abort and settle.
    await pivot.probe.abortTicket(ticketId);
    hold.resolve();
    await telemetry.waitFor(async () => (await pivot.probe.periods(ticketId)).at(-1)?.status === "stopped", "the ticket to stop");

    const callsBefore = main.calls.length;
    const trigger = await post(pivot, startThread, FOLLOW_TEXT);
    await withTimeout(main.whenCalls(callsBefore + 1), "the follow-up to reach Main instead of a dead Ticket");

    const disposition = await pivot.core.read({ kind: "disposition", source: SOURCE, triggerId: trigger.triggerId });
    assert.equal(disposition?.kind, "main-session");
    const cards = parseCandidates(main.calls[callsBefore]!.text).cards;
    assert.deepEqual(
      cards.map((card) => [card.ticketId, card.stage, card.delivery]),
      [[ticketId, "stopped", "refused"]],
    );
    assert.equal(executor.deliveries.length, 0, "the stopped ticket's Executor took nothing");
  });
});
