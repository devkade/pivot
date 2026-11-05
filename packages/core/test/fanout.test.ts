import assert from "node:assert/strict";
import { test } from "node:test";
import type { Trigger } from "@pivot/plugin-sdk";
import { threadKey } from "@pivot/plugin-sdk";
import { CoreError } from "../src/errors.ts";
import { call, deferred, observedTelemetry, say, scripted, SOURCE, startPivot, withTimeout } from "./kit.ts";
import { deliverInput, FOLLOW_TEXT, mainForFollowUps, newTicket, post, withFollow } from "./follow-kit.ts";
import { parseCandidates } from "./follow-format.ts";
import { profileExecutor, TEST_OPTIONS } from "./recovery-kit.ts";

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

test("F1-crash: a Trigger whose hand-over never ran is completed by the next receive", TEST_OPTIONS, async () => {
  const hold = deferred();
  let killed = false;
  const failpoint = (name: string) => {
    if (name === "receive.after-fanout-commit" && !killed) {
      killed = true;
      throw new Error("killed between the fan-out commit and the hand-over");
    }
  };
  await withFollow({ gates: { 0: hold.promise }, routing: { fanout: true }, testHooks: { failpoint } }, async ({ pivot, executor }) => {
    const { ticketId, startThread } = await newTicket(pivot, () => executor.whenStarted(1));
    const trigger: Trigger = {
      source: SOURCE,
      triggerId: "follow-crash",
      threadKeys: [threadKey(startThread)],
      author: { id: "person" },
      text: FOLLOW_TEXT,
      addressed: true,
      receivedAt: 1_000,
      raw: {},
    };

    await assert.rejects(pivot.core.receive(trigger), /killed between/);
    assert.equal(executor.deliveries.length, 0, "the hand-over did not run before the crash");

    const replay = await pivot.core.receive(trigger);
    assert.equal(replay.result, "duplicate");
    assert.deepEqual(replay.disposition, { kind: "ticket", ticketId });
    await withTimeout(executor.whenDelivered(1), "the replay to complete the hand-over");
    assert.equal(executor.deliveries.length, 1, "the replay delivers the stuck Trigger once");
    hold.resolve();
  });
});

// F2: an Executor that fan-out handed a Trigger outside its Ticket's work returns it with `handback`; the core records
// the reason beside the delivery it cancels, refuses a second handback for that Ticket, and makes the Trigger Main's
// candidate again. F0 found `deliver`'s own delivery record already refuses a second hand-over to that Ticket, so
// handback needs no guard of its own for that: this test proves it instead of adding one.

const HANDBACK_REASON = "this follow-up is unrelated work, not this ticket's";
// deliver.ts's deliveryText always contains this, the plain assignment brief never does: it tells the follow-up apart
// from the brief that started the ticket, so the first turn never reports and the ticket stays open for the follow-up.
const FOLLOW_MARKER = "wrote in thread";

// Reads the triggerRef out of deliver.ts's deliveryText format: "... (message plugin:instance:triggerId): ...".
const refOf = (text: string): string => /\(message (\S+)\):/.exec(text)?.[1] ?? "";

test("F2-handback: an Executor hands a follow-up back with a reason; Main gets it as a candidate, a second handback is refused, and deliver to that ticket replays the record it already kept", TEST_OPTIONS, async () => {
  const main = mainForFollowUps();
  const exec = scripted((last) => {
    if (last.role === "toolResult") return say("ok");
    if (last.text.includes(FOLLOW_MARKER)) return call("handback", { triggerRef: refOf(last.text), reason: HANDBACK_REASON });
    return say("working on it");
  });
  const executor = profileExecutor({ submit: true });
  const telemetry = observedTelemetry();
  const pivot = await startPivot({ main, exec, executor: executor.plugin, telemetry, routing: { fanout: true } });
  try {
    const { ticketId, startThread } = await newTicket(pivot, () => executor.whenStarted(1));
    const callsBefore = main.calls.length;

    const trigger = await post(pivot, startThread, FOLLOW_TEXT);
    await withTimeout(executor.whenDelivered(1), "the follow-up to reach the Executor");
    await telemetry.waitEnded("pivot.deliver");
    await withTimeout(main.whenCalls(callsBefore + 1), "the handback to reach Main as a candidate");

    const relay = main.calls[callsBefore]!.text;
    assert.ok(relay.includes(`handed back by ticket ${ticketId}: ${HANDBACK_REASON}`), "the reason is on the relay Main reads");
    const cards = parseCandidates(relay).cards;
    assert.ok(cards.some((card) => card.ticketId === ticketId), "the handed-back ticket is a Main Session candidate again");

    const disposition = await pivot.core.read({ kind: "disposition", source: SOURCE, triggerId: trigger.triggerId });
    assert.equal(disposition?.kind, "main-session", "the Trigger is Main's to decide again, not lost");
    assert.ok(disposition?.kind === "main-session" && disposition.candidates.includes(ticketId));

    await assert.rejects(
      pivot.core.handback({ ticketId, source: SOURCE, triggerId: trigger.triggerId, reason: "again" }),
      (error: unknown) => error instanceof CoreError && error.code === "already_handed_back",
      "a second handback for the same ticket is refused",
    );

    const deliveriesBefore = executor.deliveries.length;
    const redelivered = await pivot.core.deliver(deliverInput(ticketId, trigger));
    assert.equal(redelivered.result, "delivered", "deliver replays the record it already kept, rather than erroring");
    assert.equal(executor.deliveries.length, deliveriesBefore, "the record already kept refused a second hand-over: nothing new reached the Executor");
  } finally {
    await pivot.stop();
  }
});
