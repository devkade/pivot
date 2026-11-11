import assert from "node:assert/strict";
import { test } from "node:test";
import { MemoryStorage } from "@earendil-works/pi-durable/storage/memory";
import type { Trigger } from "@pivot/extension-api";
import { threadKey } from "@pivot/extension-api";
import { createFakeMessenger } from "@pivot/extension-api/testing";
import { CoreError } from "../src/errors.ts";
import { call, deferred, observedTelemetry, say, scripted, SOURCE, startPivot, withTimeout } from "./kit.ts";
import { deliverInput, execForFollowUps, FOLLOW_TEXT, mainForFollowUps, newTicket, periodsSettled, post, withFollow } from "./follow-kit.ts";
import { parseCandidates } from "./follow-format.ts";
import { profileExecutor, shield, TEST_OPTIONS } from "./recovery-kit.ts";
import { gatedExec, holdAt, hooksOf } from "./stop-kit.ts";
import { shownAs } from "./kit.ts";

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

// Reads the triggerRef out of deliver.ts's deliveryText format: "... (message extension:instance:triggerId): ...".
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
  const pivot = await startPivot({ main, exec, executor: executor.extension, telemetry, routing: { fanout: true } });
  try {
    const { ticketId, startThread } = await newTicket(pivot, () => executor.whenStarted(1));
    const callsBefore = main.calls.length;

    const trigger = await post(pivot, startThread, FOLLOW_TEXT);
    await withTimeout(executor.whenDelivered(1), "the follow-up to reach the Executor");
    await telemetry.waitEnded("pivot.deliver");
    await withTimeout(main.whenCalls(callsBefore + 1), "the handback to reach Main as a candidate");

    const relay = main.calls[callsBefore]!.text;
    assert.ok(relay.includes(`handed back by ticket ${shownAs(ticketId, "work")}: ${HANDBACK_REASON}`), "the reason is on the relay Main reads, named by the id a person sees");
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

// Gap 1 (review of 093062a): handback took no lock, so a deliver already driving its ledger for this Ticket could still
// run after a handback had requeued the Trigger to Main, leaving it held by both at once.

test("F2-lock: a handback racing a deliver's drive cannot leave the Trigger held by both Main and the Executor", TEST_OPTIONS, async () => {
  const drive = holdAt("deliver.after-commit");
  const hold = deferred();
  await withFollow({ gates: { 0: hold.promise }, routing: { fanout: true }, testHooks: hooksOf(drive) }, async ({ pivot, executor }) => {
    const { ticketId, startThread } = await newTicket(pivot, () => executor.whenStarted(1));

    // Built, not posted through the messenger: `emit` awaits the whole receive-to-deliver chain, which this failpoint
    // pauses mid-way, so the trigger's id must be known up front instead of read off the awaited result.
    const trigger: Trigger = {
      source: SOURCE,
      triggerId: "follow-race",
      threadKeys: [threadKey(startThread)],
      author: { id: "person" },
      text: FOLLOW_TEXT,
      addressed: true,
      receivedAt: 1_000,
      raw: {},
    };
    const receiving = pivot.core.receive(trigger);
    await withTimeout(drive.reached, "the automatic deliver, paused right after its commit, before it drives the ledger");
    assert.equal(executor.deliveries.length, 0, "the Executor has not taken the Trigger yet");

    const handback = pivot.core.handback({ ticketId, source: SOURCE, triggerId: trigger.triggerId, reason: "racing the drive" });
    drive.release();
    await withTimeout(receiving, "the auto-fanout receive, once the drive it started is free to finish");
    await withTimeout(handback, "the handback, once deliver's lock on the ticket is free");

    assert.equal(executor.deliveries.length, 1, "the same per-ticket lock made the drive finish before the handback could run");
    const disposition = await pivot.core.read({ kind: "disposition", source: SOURCE, triggerId: trigger.triggerId });
    assert.equal(disposition?.kind, "main-session", "the handback that followed made the Trigger Main's candidate again");
    hold.resolve();
  });
});

// Gap 2 (review of 093062a): the delivery ledger entry a handback cancels survived it, and `rt.driven` is empty after a
// reopen, so Recovery handed the same text to that Executor again (only the extension's own key dedupe hid it).

test("F2-recovery: a reopen never redrives a Trigger its Ticket already handed back", TEST_OPTIONS, async () => {
  const hold = deferred();
  const main = mainForFollowUps();
  const exec = execForFollowUps({ gates: { 0: hold.promise } });
  const executor = profileExecutor({ submit: true });
  const base = new MemoryStorage();
  const messenger = createFakeMessenger();
  const firstTelemetry = observedTelemetry();
  const first = await startPivot({ main, exec, executor: executor.extension, messenger, storage: shield(base), telemetry: firstTelemetry, routing: { fanout: true } });
  const { ticketId, startThread } = await newTicket(first, () => executor.whenStarted(1));
  const trigger = await post(first, startThread, FOLLOW_TEXT);
  await withTimeout(executor.whenDelivered(1), "the follow-up to reach the Executor");
  await firstTelemetry.waitEnded("pivot.deliver");
  assert.equal(executor.deliveries.length, 1);

  await first.core.handback({ ticketId, source: SOURCE, triggerId: trigger.triggerId, reason: "not this ticket's work" });
  await first.stop();

  const secondTelemetry = observedTelemetry();
  const second = await startPivot({
    main,
    exec,
    executor: executor.extension,
    messenger: messenger.restart(),
    storage: shield(base),
    telemetry: secondTelemetry,
    routing: { fanout: true },
  });
  try {
    // Recovery is awaited inside `startPivot`'s open, so by now it already ran: the reopened open Ticket's ledger no
    // longer has the entry the handback removed, and nothing new reached the Executor.
    assert.equal(executor.deliveries.length, 1, "the reopen did not hand the handed-back Trigger to the Executor again");
  } finally {
    hold.resolve();
    await second.stop();
  }
});

// F2-resume-gap (review of a later fan-out hand-over): a Trigger a crash left stuck can complete its hand-over only
// after the Ticket it targeted already ended; `deliver` then bakes the text into the next period's own
// `TicketInput.resume` instead of the delivery ledger. A handback on that period found nothing in the ledger to
// clear, so the immutable input re-handed the same text at the next start or Recovery.

test("F2-resume-recovery: a resumed period never re-hands a Trigger its Ticket already handed back", TEST_OPTIONS, async () => {
  const gate0 = deferred();
  const main = mainForFollowUps();
  const exec = scripted((last, index) => {
    if (index === 0) return gate0.promise.then(() => call("report", { state: "ready", text: "first brief done", evidence: "checked the first brief" }));
    if (last.role === "toolResult") return say("ok");
    if (last.text.includes(FOLLOW_MARKER)) return call("handback", { triggerRef: refOf(last.text), reason: HANDBACK_REASON });
    return say("working on it");
  });
  const executor = profileExecutor({ submit: true });
  const base = new MemoryStorage();
  const messenger = createFakeMessenger();
  let killed = false;
  const failpoint = (name: string) => {
    if (name === "receive.after-fanout-commit" && !killed) {
      killed = true;
      throw new Error("killed between the fan-out commit and the hand-over");
    }
  };
  const firstTelemetry = observedTelemetry();
  const first = await startPivot({
    main,
    exec,
    executor: executor.extension,
    messenger,
    storage: shield(base),
    telemetry: firstTelemetry,
    routing: { fanout: true },
    testHooks: { failpoint },
  });
  const { ticketId, startThread } = await newTicket(first, () => executor.whenStarted(1));

  const trigger: Trigger = {
    source: SOURCE,
    triggerId: "resumed-handback",
    threadKeys: [threadKey(startThread)],
    author: { id: "person" },
    text: FOLLOW_TEXT,
    addressed: true,
    receivedAt: 1_000,
    raw: {},
  };
  await assert.rejects(first.core.receive(trigger), /killed between/);
  assert.equal(executor.deliveries.length, 0, "the hand-over did not run before the crash");

  // Lets the first period finish and seal, so the trigger's own period has ended by the time the replay below
  // retries the hand-over: that is what sends `deliver` down the resumed branch instead of a live delivery.
  gate0.resolve();
  await firstTelemetry.waitFor(periodsSettled(first, ticketId, 1), "the first period to end and seal");

  const replay = await first.core.receive(trigger);
  assert.equal(replay.result, "duplicate");
  assert.deepEqual(replay.disposition, { kind: "ticket", ticketId });

  await withTimeout(executor.whenStarted(2), "the resumed period to start with the handed-back Trigger's text");
  assert.ok(executor.starts[1]!.brief.includes(FOLLOW_TEXT), "the resumed period's first Assignment carried the handed-back text, as today");
  await firstTelemetry.waitEnded("pivot.handback");

  const disposition = await first.core.read({ kind: "disposition", source: SOURCE, triggerId: trigger.triggerId });
  assert.equal(disposition?.kind, "main-session", "the handback made the Trigger Main's candidate again");
  assert.ok(disposition?.kind === "main-session" && disposition.candidates.includes(ticketId));

  const startsBeforeReopen = executor.starts.length;
  await first.stop();

  const secondTelemetry = observedTelemetry();
  const second = await startPivot({
    main,
    exec,
    executor: executor.extension,
    messenger: messenger.restart(),
    storage: shield(base),
    telemetry: secondTelemetry,
    routing: { fanout: true },
  });
  try {
    // Recovery is awaited inside `startPivot`'s open, so by now it already redrove the resumed period's start once.
    assert.equal(executor.starts.length, startsBeforeReopen + 1, "Recovery re-started the resumed period exactly once");
    const redelivered = executor.starts.at(-1)!;
    assert.equal(redelivered.brief, "work", "the handed-back Trigger's text did not come back through the resumed period's Assignment");
    assert.equal(redelivered.reason, "start", "the suppressed resume reads as an ordinary start, not a resume");
    assert.equal(executor.deliveries.length, 0, "the handed-back Trigger never reached the Executor's delivery ledger either");
    const after = await second.core.read({ kind: "disposition", source: SOURCE, triggerId: trigger.triggerId });
    assert.equal(after?.kind, "main-session", "Main still owns the Trigger once, after the reopen");
  } finally {
    await second.stop();
  }
});

// Gap 3 (review of 093062a): the tool is `replay: "safe"`, so an interrupted call reruns; a rerun with the same reason
// threw `already_handed_back` where the first call succeeded, instead of replaying the recorded result.

test("F2-replay: a repeated handback with the same reason returns the recorded result and relays nothing new", TEST_OPTIONS, async () => {
  const main = mainForFollowUps();
  const exec = scripted((last) => {
    if (last.role === "toolResult") return say("ok");
    if (last.text.includes(FOLLOW_MARKER)) return call("handback", { triggerRef: refOf(last.text), reason: HANDBACK_REASON });
    return say("working on it");
  });
  const executor = profileExecutor({ submit: true });
  const telemetry = observedTelemetry();
  const pivot = await startPivot({ main, exec, executor: executor.extension, telemetry, routing: { fanout: true } });
  try {
    const { ticketId, startThread } = await newTicket(pivot, () => executor.whenStarted(1));
    const callsBefore = main.calls.length;

    const trigger = await post(pivot, startThread, FOLLOW_TEXT);
    await withTimeout(executor.whenDelivered(1), "the follow-up to reach the Executor");
    await telemetry.waitEnded("pivot.deliver");
    await withTimeout(main.whenCalls(callsBefore + 1), "the Executor's own handback to reach Main as a candidate");

    const relaysBefore = main.calls.length;
    const first = await pivot.core.handback({ ticketId, source: SOURCE, triggerId: trigger.triggerId, reason: HANDBACK_REASON });
    const repeat = await pivot.core.handback({ ticketId, source: SOURCE, triggerId: trigger.triggerId, reason: HANDBACK_REASON });
    assert.deepEqual(repeat, first, "a rerun with the same reason returns the same result the first call did");
    assert.equal(main.calls.length, relaysBefore, "the rerun relayed nothing new to Main");
    assert.equal(executor.deliveries.length, 1, "the rerun delivered nothing new to the Executor");
  } finally {
    await pivot.stop();
  }
});

// Gap 4 (review of 093062a): the disposition overwrite discarded the started/delivered lists that said which other
// Tickets the Trigger reached, and handback ran even with `routing.fanout` off (off is unchanged).

test("F2-disposition: handback carries forward the Tickets the Trigger already reached, instead of resetting them", TEST_OPTIONS, async () => {
  await withFollow({ routing: { fanout: true } }, async ({ pivot }) => {
    const trigger = await pivot.messenger.emit({ text: "two things", addressed: true });
    const a = await pivot.core.createTicket({ source: SOURCE, triggerId: trigger.triggerId, brief: "part A", index: 0 });
    const b = await pivot.core.createTicket({ source: SOURCE, triggerId: trigger.triggerId, brief: "part B", index: 1 });
    await pivot.core.deliver({ ticketId: a.ticketId, source: SOURCE, triggerId: trigger.triggerId });

    const before = await pivot.core.read({ kind: "disposition", source: SOURCE, triggerId: trigger.triggerId });
    assert.equal(before?.kind, "main-session");
    assert.deepEqual(before?.kind === "main-session" ? before.started : [], [a.ticketId, b.ticketId]);
    assert.deepEqual(before?.kind === "main-session" ? before.delivered : [], [a.ticketId]);

    await pivot.core.handback({ ticketId: a.ticketId, source: SOURCE, triggerId: trigger.triggerId, reason: "not this ticket's part" });

    const after = await pivot.core.read({ kind: "disposition", source: SOURCE, triggerId: trigger.triggerId });
    assert.equal(after?.kind, "main-session");
    assert.deepEqual(after?.kind === "main-session" ? after.started : [], [a.ticketId, b.ticketId], "the Ticket the Trigger started is still named");
    assert.deepEqual(after?.kind === "main-session" ? after.delivered : [], [a.ticketId], "the delivery record is carried forward, not reset to empty");
  });
});

test("F2-off: with routing.fanout off, handback refuses and the Trigger keeps the ordinary path it already had", TEST_OPTIONS, async () => {
  await withFollow({}, async ({ pivot, executor, telemetry }) => {
    const { ticketId, startThread } = await newTicket(pivot, () => executor.whenStarted(1));
    const trigger = await post(pivot, startThread, `FOLLOW: ${FOLLOW_TEXT}`);
    await withTimeout(executor.whenDelivered(1), "the ordinary deliver (Main's own call) to reach the Executor");
    await telemetry.waitEnded("pivot.deliver");

    const before = await pivot.core.read({ kind: "disposition", source: SOURCE, triggerId: trigger.triggerId });
    assert.equal(before?.kind, "main-session");

    await assert.rejects(
      pivot.core.handback({ ticketId, source: SOURCE, triggerId: trigger.triggerId, reason: "off switch" }),
      (error: unknown) => error instanceof CoreError && error.code === "fanout_off",
      "handback is refused while routing.fanout is off",
    );

    const after = await pivot.core.read({ kind: "disposition", source: SOURCE, triggerId: trigger.triggerId });
    assert.deepEqual(after, before, "the refusal left the Trigger's ordinary-path Disposition untouched");
    assert.equal(executor.deliveries.length, 1, "nothing was requeued to the Executor");
  });
});

// F2b: with fan-out on, Main is told who holds a Trigger and may only stop the work; `create_ticket` and `deliver`
// refuse to hand it to anyone else. The Disposition `{ kind: "ticket" }` F1 already writes is the one record of who
// holds it; these tests prove the core reads it instead of needing a flag beside it.

test("F2b-notice: Main gets a write-only notice naming the ticket that took the Trigger, costing it no turn", TEST_OPTIONS, async () => {
  const hold = deferred();
  await withFollow({ gates: { 0: hold.promise }, routing: { fanout: true } }, async ({ pivot, main, executor, telemetry }) => {
    const { ticketId, startThread } = await newTicket(pivot, () => executor.whenStarted(1));
    const callsBefore = main.calls.length;

    const trigger = await post(pivot, startThread, FOLLOW_TEXT);
    await withTimeout(executor.whenDelivered(1), "the follow-up to reach the Executor");
    await telemetry.waitEnded("pivot.deliver");
    await telemetry.waitEnded("pivot.receive");

    assert.equal(main.calls.length, callsBefore, "the notice is a passive write, not a turn Main was woken for");
    const notice = (await pivot.probe.mainMessages()).find((item) => item.text.includes(`ticket ${ticketId} took it`));
    assert.ok(notice, "Main's context carries the notice");
    assert.ok(notice!.text.includes(trigger.triggerId), "the notice names the Trigger");
    assert.ok(notice!.text.includes("stop_ticket"), "the notice says the only action is stopping the work");
    hold.resolve();
  });
});

test("F2b-refuse: create_ticket and deliver refuse a Trigger a Ticket already holds, naming who holds it", TEST_OPTIONS, async () => {
  const hold = deferred();
  await withFollow({ gates: { 0: hold.promise }, routing: { fanout: true } }, async ({ pivot, executor, telemetry }) => {
    const { ticketId, startThread } = await newTicket(pivot, () => executor.whenStarted(1));
    const trigger = await post(pivot, startThread, FOLLOW_TEXT);
    await withTimeout(executor.whenDelivered(1), "the follow-up to reach the Executor");
    await telemetry.waitEnded("pivot.deliver");

    await assert.rejects(
      pivot.core.createTicket({ source: SOURCE, triggerId: trigger.triggerId, brief: "take it as new work" }),
      (error: unknown) => error instanceof CoreError && error.code === "trigger_owned" && error.message.includes(ticketId),
      "create_ticket refuses and names the owner",
    );
    await assert.rejects(
      pivot.core.deliver(deliverInput("not-the-owning-ticket", trigger)),
      (error: unknown) => error instanceof CoreError && error.code === "trigger_owned" && error.message.includes(ticketId),
      "deliver to a ticket other than the owner refuses and names the owner",
    );
    hold.resolve();
  });
});

test("F2b-stop: stop_ticket still stops the owning Ticket, and F3 releases the Trigger it held instead of losing it", TEST_OPTIONS, async () => {
  const hold = deferred();
  await withFollow({ gates: { 0: hold.promise }, routing: { fanout: true } }, async ({ pivot, executor, telemetry }) => {
    const { ticketId, startThread } = await newTicket(pivot, () => executor.whenStarted(1));
    const trigger = await post(pivot, startThread, FOLLOW_TEXT);
    await withTimeout(executor.whenDelivered(1), "the follow-up to reach the Executor");
    await telemetry.waitEnded("pivot.deliver");
    hold.resolve();

    const result = await pivot.core.stop({ ticketId });
    assert.equal(result.result, "stopped", "stop_ticket still works on a Ticket that holds a Trigger");

    // F2b found this stranded (the Trigger stayed `{kind: "ticket"}` on a ticket create_ticket/deliver refuse for ever
    // and handback cannot reach); F3's release makes it an ordinary Main candidate again, see F3-stop below.
    const disposition = await pivot.core.read({ kind: "disposition", source: SOURCE, triggerId: trigger.triggerId });
    assert.equal(disposition?.kind, "main-session", "the stop released the Trigger instead of leaving it stranded on the dead Ticket");
    assert.ok(disposition?.kind === "main-session" && disposition.candidates.includes(ticketId));
  });
});

test("F2b-off: with routing.fanout off, the Trigger is an ordinary Main candidate and nothing refuses it", TEST_OPTIONS, async () => {
  await withFollow({}, async ({ pivot, executor, telemetry }) => {
    const { ticketId, startThread } = await newTicket(pivot, () => executor.whenStarted(1));
    const trigger = await post(pivot, startThread, `FOLLOW: ${FOLLOW_TEXT}`);
    await withTimeout(executor.whenDelivered(1), "the ordinary deliver (Main's own call) to reach the Executor");
    await telemetry.waitEnded("pivot.deliver");

    const disposition = await pivot.core.read({ kind: "disposition", source: SOURCE, triggerId: trigger.triggerId });
    assert.equal(disposition?.kind, "main-session", "off the switch, the Trigger is Main's candidate, not a Ticket's");

    const second = await pivot.core.createTicket({ source: SOURCE, triggerId: trigger.triggerId, brief: "a second piece of work", index: 1 });
    assert.ok(second.created, "create_ticket is not refused while the switch is off");
    assert.equal((await pivot.core.deliver(deliverInput(ticketId, trigger))).result, "delivered", "deliver is not refused while the switch is off");
  });
});

// F3: a Trigger a Ticket was given must never be stranded when that Ticket ends, is stopped, or loses its Mandate on a
// Resume (today, a person's stop; GLOSSARY.md: only a stop withdraws a Mandate). End (ready/dropped) is covered by the
// Report that ends the period, so F3 leaves it alone (a second record of the same Trigger would be a duplicate, not a
// rescue); stop has no Report, so release is the only way home, through the same record-keeping `handback` already
// does (`releaseRecord`, extracted in handback.ts and called from `stop.ts`'s intent commit).

test("F3-off: with routing.fanout off, stopping a Ticket that still holds a delivered Trigger relays nothing new to Main", TEST_OPTIONS, async () => {
  await withFollow({}, async ({ pivot, main, executor, telemetry }) => {
    const { ticketId, startThread } = await newTicket(pivot, () => executor.whenStarted(1));
    const trigger = await post(pivot, startThread, `FOLLOW: ${FOLLOW_TEXT}`);
    await withTimeout(executor.whenDelivered(1), "the ordinary deliver (Main's own call) to reach the Executor");
    await telemetry.waitEnded("pivot.deliver");
    const callsBefore = main.calls.length;

    await pivot.core.stop({ ticketId });

    assert.equal(main.calls.length, callsBefore, "fan-out is off: stop relays nothing new, matching today's Pivot");
    const disposition = await pivot.core.read({ kind: "disposition", source: SOURCE, triggerId: trigger.triggerId });
    assert.equal(disposition?.kind, "main-session", "off the switch, the ordinary deliver's own Trigger stays a Main candidate, untouched by stop");
  });
});

test("F3-stop: stopping the Ticket releases the Trigger it held back to Main as an ordinary candidate, once", TEST_OPTIONS, async () => {
  const hold = deferred();
  await withFollow({ gates: { 0: hold.promise }, routing: { fanout: true } }, async ({ pivot, main, executor, telemetry }) => {
    const { ticketId, startThread } = await newTicket(pivot, () => executor.whenStarted(1));
    const trigger = await post(pivot, startThread, FOLLOW_TEXT);
    await withTimeout(executor.whenDelivered(1), "the follow-up to reach the Executor");
    await telemetry.waitEnded("pivot.deliver");
    const callsBefore = main.calls.length;
    hold.resolve();

    await pivot.core.stop({ ticketId });
    await withTimeout(main.whenCalls(callsBefore + 1), "the released Trigger to reach Main as a candidate");

    assert.equal(main.calls.length, callsBefore + 1, "exactly one relay for the released Trigger, no duplicate");
    const cards = parseCandidates(main.calls[callsBefore]!.text).cards;
    assert.equal(cards.filter((card) => card.ticketId === ticketId).length, 1, "one candidate card for the dead ticket, not two");

    const disposition = await pivot.core.read({ kind: "disposition", source: SOURCE, triggerId: trigger.triggerId });
    assert.equal(disposition?.kind, "main-session", "stop released the Trigger instead of leaving it on the dead Ticket");
    assert.ok(disposition?.kind === "main-session" && disposition.candidates.includes(ticketId));
  });
});

test("F3-refused-resume: after the release, a Resume attempt on the dead Ticket is refused and the already-released Trigger's record is untouched", TEST_OPTIONS, async () => {
  const hold = deferred();
  await withFollow({ gates: { 0: hold.promise }, routing: { fanout: true } }, async ({ pivot, main, executor, telemetry }) => {
    const { ticketId, startThread } = await newTicket(pivot, () => executor.whenStarted(1));
    const trigger = await post(pivot, startThread, FOLLOW_TEXT);
    await withTimeout(executor.whenDelivered(1), "the follow-up to reach the Executor");
    await telemetry.waitEnded("pivot.deliver");
    const callsBeforeStop = main.calls.length;
    hold.resolve();

    await pivot.core.stop({ ticketId });
    await withTimeout(main.whenCalls(callsBeforeStop + 1), "the released Trigger's relay");
    const dispositionAfterStop = await pivot.core.read({ kind: "disposition", source: SOURCE, triggerId: trigger.triggerId });
    const callsAfterStop = main.calls.length;

    // A second message in the dead Ticket's own Thread: fan-out does not pick a stopped Ticket as owner (F1-stopped), so
    // it falls back to Main like any other candidate; the Mandate (GLOSSARY.md: only a stop withdraws it) stays withdrawn.
    const again = await post(pivot, startThread, "are you still there");
    await withTimeout(main.whenCalls(callsAfterStop + 1), "the second message to reach Main instead of the dead Ticket");

    await assert.rejects(
      pivot.core.deliver(deliverInput(ticketId, again)),
      (error: unknown) => error instanceof CoreError && error.code === "ticket_stopped",
      "deliver (the Resume path) refuses the stopped ticket",
    );

    const dispositionAfterRefusal = await pivot.core.read({ kind: "disposition", source: SOURCE, triggerId: trigger.triggerId });
    assert.deepEqual(dispositionAfterRefusal, dispositionAfterStop, "the refused resume attempt left the already-released Trigger's record exactly as it was");
  });
});

test("F3-reopen: Main can hand the released Trigger to new work exactly once; the dead Ticket cannot take it a second time", TEST_OPTIONS, async () => {
  const hold = deferred();
  await withFollow({ gates: { 0: hold.promise }, routing: { fanout: true } }, async ({ pivot, main, executor, telemetry }) => {
    const { ticketId, startThread } = await newTicket(pivot, () => executor.whenStarted(1));
    const trigger = await post(pivot, startThread, FOLLOW_TEXT);
    await withTimeout(executor.whenDelivered(1), "the follow-up to reach the Executor");
    await telemetry.waitEnded("pivot.deliver");
    const callsBefore = main.calls.length;
    hold.resolve();

    await pivot.core.stop({ ticketId });
    await withTimeout(main.whenCalls(callsBefore + 1), "the released Trigger's relay");
    const deliveriesBefore = executor.deliveries.length;

    const second = await pivot.core.createTicket({ source: SOURCE, triggerId: trigger.triggerId, brief: "pick the released message back up", index: 1 });
    assert.ok(second.created, "Main can take the released Trigger as new work; create_ticket no longer sees it as owned");

    const disposition = await pivot.core.read({ kind: "disposition", source: SOURCE, triggerId: trigger.triggerId });
    assert.deepEqual(disposition?.kind === "main-session" ? disposition.started : [], [second.ticketId], "the new ticket is the only one this Trigger started");

    // The dead Ticket cannot take it a second time: redelivering the same Trigger to it just replays the record `deliver`
    // already kept (F2's once-only ledger), not a fresh hand-over to an Executor that no longer exists for this period.
    const replay = await pivot.core.deliver(deliverInput(ticketId, trigger));
    assert.equal(replay.result, "delivered", "the dead Ticket's own record of this Trigger is replayed, not re-driven");
    assert.equal(executor.deliveries.length, deliveriesBefore, "no second hand-over reached an Executor");
  });
});

test("F3-end: a ticket that ends with a ready Report leaves the Trigger it delivered on the record; the Report already covers it, so F3 releases nothing", TEST_OPTIONS, async () => {
  const hold = deferred();
  await withFollow({ gates: { 0: hold.promise }, routing: { fanout: true } }, async ({ pivot, executor, telemetry }) => {
    const { ticketId, startThread } = await newTicket(pivot, () => executor.whenStarted(1));

    const trigger = await post(pivot, startThread, FOLLOW_TEXT);
    await withTimeout(executor.whenDelivered(1), "the follow-up to reach the Executor");
    await telemetry.waitEnded("pivot.deliver");
    hold.resolve();

    await telemetry.waitFor(periodsSettled(pivot, ticketId, 1), "the period to end ready and seal");

    const disposition = await pivot.core.read({ kind: "disposition", source: SOURCE, triggerId: trigger.triggerId });
    assert.deepEqual(disposition, { kind: "ticket", ticketId }, "the ending Report already accounts for the Trigger it delivered; F3 leaves it be");
  });
});

test("F3-reported-stays-put: a dropped Report also accounts for the Trigger it delivered; F3 does not release it either", TEST_OPTIONS, async () => {
  const hold = deferred();
  const main = mainForFollowUps();
  const exec = scripted(async (last, index) => {
    if (index === 0) await hold.promise;
    if (last.role === "toolResult") return say("ok");
    return call("report", { state: "dropped", text: "not needed after all", evidence: "checked the request" });
  });
  const executor = profileExecutor({ submit: true });
  const telemetry = observedTelemetry();
  const pivot = await startPivot({ main, exec, executor: executor.extension, telemetry, routing: { fanout: true } });
  try {
    const { ticketId, startThread } = await newTicket(pivot, () => executor.whenStarted(1));

    const trigger = await post(pivot, startThread, FOLLOW_TEXT);
    await withTimeout(executor.whenDelivered(1), "the follow-up to reach the Executor");
    await telemetry.waitEnded("pivot.deliver");
    hold.resolve();

    await telemetry.waitFor(periodsSettled(pivot, ticketId, 1), "the period to end dropped and seal");

    const disposition = await pivot.core.read({ kind: "disposition", source: SOURCE, triggerId: trigger.triggerId });
    assert.deepEqual(disposition, { kind: "ticket", ticketId }, "a dropped-ending Report also covers the Trigger it delivered; F3 does not release it");
  } finally {
    await pivot.stop();
  }
});

// F4: kill-safety for the three boundaries fan-out moved into the crash surface. The hand-over (receive.ts's fan-out
// branch) already has its own point and kill test (receive.after-fanout-commit, F1-crash above): a crash between the
// fan-out commit and `deliver`'s hand-over is survived by the next receive of the same Trigger. The two below close the
// remaining gaps: handback had no failpoint at all (its commit and relay land atomically, but nothing marked the window
// right after for a kill test to use), and stop's release runs inside an existing point (stop.after-intent-commit) that
// the generic recovery sweep never exercises with a Trigger actually held.

test("F4-handback: a crash right after handback's commit lands still gets Main the released Trigger, once, after reopen", TEST_OPTIONS, async () => {
  const hold = deferred();
  const main = mainForFollowUps();
  // gatedExec, not execForFollowUps: its gate races an abort, so closing the first instance with the gate still
  // pending does not hang waiting for a run that would otherwise never notice the shutdown (stop-kit.ts's `untilAborted`).
  const exec = gatedExec({ gates: { 0: hold.promise } });
  const executor = profileExecutor({ submit: true });
  const base = new MemoryStorage();
  const messenger = createFakeMessenger();
  let killed = false;
  const failpoint = (name: string) => {
    if (name === "handback.after-commit" && !killed) {
      killed = true;
      throw new Error("killed right after handback's commit landed");
    }
  };
  const firstTelemetry = observedTelemetry();
  const first = await startPivot({
    main,
    exec,
    executor: executor.extension,
    messenger,
    storage: shield(base),
    telemetry: firstTelemetry,
    routing: { fanout: true },
    testHooks: { failpoint },
  });
  const { ticketId, startThread } = await newTicket(first, () => executor.whenStarted(1));
  const trigger = await post(first, startThread, FOLLOW_TEXT);
  await withTimeout(executor.whenDelivered(1), "the follow-up to reach the Executor");
  await firstTelemetry.waitEnded("pivot.deliver");

  await assert.rejects(
    first.core.handback({ ticketId, source: SOURCE, triggerId: trigger.triggerId, reason: HANDBACK_REASON }),
    /killed right after/,
    "the caller sees the crash even though the commit it triggered already landed",
  );
  await first.stop();

  const secondTelemetry = observedTelemetry();
  const second = await startPivot({
    main,
    exec,
    executor: executor.extension,
    messenger: messenger.restart(),
    storage: shield(base),
    telemetry: secondTelemetry,
    routing: { fanout: true },
  });
  try {
    // Recovery is awaited inside startPivot's open; the relay the crashed commit already submitted resumes like any
    // other durable input, with no release step of handback's own needed.
    await withTimeout(main.whenCalls(1), "the handback's relay to reach Main after reopen");
    assert.equal(main.calls.length, 1, "the relay the crashed commit already queued landed exactly once, not lost or doubled");
    assert.ok(main.calls[0]!.text.includes(`handed back by ticket ${shownAs(ticketId, "work")}: ${HANDBACK_REASON}`), "the reason the crashed call recorded is on the relay");

    const disposition = await second.core.read({ kind: "disposition", source: SOURCE, triggerId: trigger.triggerId });
    assert.equal(disposition?.kind, "main-session", "the Trigger is Main's candidate again, not stuck on the dead commit's ticket");
    assert.ok(disposition?.kind === "main-session" && disposition.candidates.includes(ticketId));
    assert.equal(executor.deliveries.length, 1, "the crash and reopen redelivered nothing to the Executor");
  } finally {
    hold.resolve();
    await second.stop();
  }
});

test("F4-release: a crash right after stop's intent commit still releases the held Trigger to Main, once, after reopen", TEST_OPTIONS, async () => {
  const hold = deferred();
  const main = mainForFollowUps();
  // gatedExec again: the released Trigger's text must not depend on racing the gated first run to completion before
  // `stop` reaches its intent commit, and `carryOutStop`'s own abort releases the gate once the kill point has fired.
  const exec = gatedExec({ gates: { 0: hold.promise } });
  const executor = profileExecutor({ submit: true });
  const base = new MemoryStorage();
  const messenger = createFakeMessenger();
  let killed = false;
  const failpoint = (name: string) => {
    if (name === "stop.after-intent-commit" && !killed) {
      killed = true;
      throw new Error("killed right after stop's intent commit landed");
    }
  };
  const firstTelemetry = observedTelemetry();
  const first = await startPivot({
    main,
    exec,
    executor: executor.extension,
    messenger,
    storage: shield(base),
    telemetry: firstTelemetry,
    routing: { fanout: true },
    testHooks: { failpoint },
  });
  const { ticketId, startThread } = await newTicket(first, () => executor.whenStarted(1));
  const trigger = await post(first, startThread, FOLLOW_TEXT);
  await withTimeout(executor.whenDelivered(1), "the follow-up to reach the Executor");
  await firstTelemetry.waitEnded("pivot.deliver");
  const callsBeforeStop = main.calls.length;

  await assert.rejects(first.core.stop({ ticketId }), /killed right after/, "the caller sees the crash even though the intent commit already landed");
  hold.resolve();
  await first.stop();

  const secondTelemetry = observedTelemetry();
  const second = await startPivot({
    main,
    exec,
    executor: executor.extension,
    messenger: messenger.restart(),
    storage: shield(base),
    telemetry: secondTelemetry,
    routing: { fanout: true },
  });
  try {
    // Recovery sees state.stopping === true from the crashed intent commit and calls carryOutStop itself (stop.ts);
    // the release's relay was already part of that same commit, so it resumes like any other durable input.
    await withTimeout(main.whenCalls(callsBeforeStop + 1), "the released Trigger's relay to reach Main after reopen");
    await second.probe.mainIdle();
    assert.equal(main.calls.length, callsBeforeStop + 1, "exactly one Main call landed for the released Trigger, not a second one from the reopen itself");
    const released = main.calls[callsBeforeStop]!.text;
    assert.ok(released.includes(trigger.triggerId), "the relay the crashed commit already queued carries the released Trigger");

    const disposition = await second.core.read({ kind: "disposition", source: SOURCE, triggerId: trigger.triggerId });
    assert.equal(disposition?.kind, "main-session", "the crash did not strand the Trigger on the stopped ticket");
    assert.ok(disposition?.kind === "main-session" && disposition.candidates.includes(ticketId));
    assert.equal(executor.deliveries.length, 1, "the already-delivered Trigger was not redelivered by the crash or the reopen");

    const periods = await second.probe.periods(ticketId);
    assert.equal(periods.at(-1)?.status, "stopped", "Recovery finished converging the stop the crashed intent commit started");
  } finally {
    await second.stop();
  }
});

// F4b: a second-family verifier found the hand-over leg of F4's kill-safety story unproven: F1-crash above replays
// `receive` in-process and never reopens, so a crash with no replay at all (an ordinary process restart) was never
// exercised. receive.ts's fan-out commit now writes the same `TicketThreadsDoc.pending` key the Disposition names, in
// that same commit, so Recovery's completeFanoutHandovers (recovery.ts) can find and finish a hand-over a crash left
// between that commit and `deliver`'s own, with no replay needed.

test("F4b-handover: a crash right after the fan-out commit, with no replayed receive, still reaches the ticket's Executor once after a plain reopen", TEST_OPTIONS, async () => {
  const hold = deferred();
  const main = mainForFollowUps();
  // from, not gates: on a plain reopen Recovery re-invokes startAssignment for the still-open period (it has no way to
  // know the old in-memory model call already started), so a gate at index 0 alone would not hold that second call.
  const exec = gatedExec({ from: { index: 0, until: hold.promise } });
  const executor = profileExecutor({ submit: true });
  const base = new MemoryStorage();
  const messenger = createFakeMessenger();
  let killed = false;
  const failpoint = (name: string) => {
    if (name === "receive.after-fanout-commit" && !killed) {
      killed = true;
      throw new Error("killed between the fan-out commit and the hand-over");
    }
  };
  const firstTelemetry = observedTelemetry();
  const first = await startPivot({
    main,
    exec,
    executor: executor.extension,
    messenger,
    storage: shield(base),
    telemetry: firstTelemetry,
    routing: { fanout: true },
    testHooks: { failpoint },
  });
  const { ticketId, startThread } = await newTicket(first, () => executor.whenStarted(1));
  const trigger: Trigger = {
    source: SOURCE,
    triggerId: "follow-crash-reopen",
    threadKeys: [threadKey(startThread)],
    author: { id: "person" },
    text: FOLLOW_TEXT,
    addressed: true,
    receivedAt: 1_000,
    raw: {},
  };

  await assert.rejects(first.core.receive(trigger), /killed between/);
  assert.equal(executor.deliveries.length, 0, "the hand-over did not run before the crash");
  await first.stop();

  // A plain reopen over the same storage: nothing replays `receive` for this Trigger, unlike F1-crash above.
  const secondTelemetry = observedTelemetry();
  const second = await startPivot({
    main,
    exec,
    executor: executor.extension,
    messenger: messenger.restart(),
    storage: shield(base),
    telemetry: secondTelemetry,
    routing: { fanout: true },
  });
  try {
    await withTimeout(executor.whenDelivered(1), "the reopened core's own recovery to complete the stuck hand-over");
    await second.probe.mainIdle();

    assert.equal(main.calls.length, 0, "the Trigger reached the ticket's Executor, never Main");
    assert.equal(executor.deliveries.length, 1, "the stuck hand-over delivered exactly once");
    assert.ok(executor.deliveries[0]!.input.includes(FOLLOW_TEXT), "the delivery carries the stuck Trigger's text");

    const disposition = await second.core.read({ kind: "disposition", source: SOURCE, triggerId: trigger.triggerId });
    assert.deepEqual(disposition, { kind: "ticket", ticketId });
  } finally {
    hold.resolve();
    await second.stop();
  }
});

test("F4b-handover-gone: the same crash, but the ticket ends (stopped) before reopen; the stuck Trigger returns to Main once, not lost", TEST_OPTIONS, async () => {
  const hold = deferred();
  const main = mainForFollowUps();
  const exec = gatedExec({ from: { index: 0, until: hold.promise } });
  const executor = profileExecutor({ submit: true });
  const base = new MemoryStorage();
  const messenger = createFakeMessenger();
  let killed = false;
  const failpoint = (name: string) => {
    if (name === "receive.after-fanout-commit" && !killed) {
      killed = true;
      throw new Error("killed between the fan-out commit and the hand-over");
    }
  };
  const firstTelemetry = observedTelemetry();
  const first = await startPivot({
    main,
    exec,
    executor: executor.extension,
    messenger,
    storage: shield(base),
    telemetry: firstTelemetry,
    routing: { fanout: true },
    testHooks: { failpoint },
  });
  const { ticketId, startThread } = await newTicket(first, () => executor.whenStarted(1));
  const trigger: Trigger = {
    source: SOURCE,
    triggerId: "follow-crash-gone",
    threadKeys: [threadKey(startThread)],
    author: { id: "person" },
    text: FOLLOW_TEXT,
    addressed: true,
    receivedAt: 1_000,
    raw: {},
  };

  await assert.rejects(first.core.receive(trigger), /killed between/);
  assert.equal(executor.deliveries.length, 0, "the hand-over did not run before the crash");

  // Ends the ticket independently of the stuck Trigger (carryOutStop's own abort races the still-gated call 0, see
  // stop-kit.ts's gatedExec), so by the next reopen there is no open Ticket left for `deliver` to complete into.
  await first.core.stop({ ticketId });
  const periodsBeforeReopen = await first.probe.periods(ticketId);
  assert.equal(periodsBeforeReopen.at(-1)?.status, "stopped");
  await first.stop();

  const secondTelemetry = observedTelemetry();
  const second = await startPivot({
    main,
    exec,
    executor: executor.extension,
    messenger: messenger.restart(),
    storage: shield(base),
    telemetry: secondTelemetry,
    routing: { fanout: true },
  });
  try {
    await withTimeout(main.whenCalls(1), "the stuck Trigger's release to reach Main after reopen");
    await second.probe.mainIdle();
    assert.equal(main.calls.length, 1, "the stuck Trigger reached Main exactly once, its ticket already gone");
    assert.ok(main.calls[0]!.text.includes(trigger.triggerId), "the relay names the stuck Trigger");
    assert.equal(executor.deliveries.length, 0, "nothing was ever delivered to the stopped ticket's Executor");

    const disposition = await second.core.read({ kind: "disposition", source: SOURCE, triggerId: trigger.triggerId });
    assert.equal(disposition?.kind, "main-session", "the stuck Trigger is Main's candidate again, not lost on the gone ticket");
    assert.ok(disposition?.kind === "main-session" && disposition.candidates.includes(ticketId));
  } finally {
    hold.resolve();
    await second.stop();
  }
});

// F4c: a second-family verifier reproduced a double-route in F4b's own fix: `deliver` commits the hand-over's ledger
// entry before it ever hands the text to the Executor, so a CoreError the Executor side raises after that commit
// lands reached completeFanoutHandovers exactly like a refusal before it, and the Trigger was released to Main on top
// of the ledger entry that already named it delivered.

test("F4c-handover-commit-then-fail: an Executor failure after deliver's own commit is not read as a refusal; the Trigger stays only in the ticket's ledger", TEST_OPTIONS, async () => {
  const hold = deferred();
  const main = mainForFollowUps();
  const exec = gatedExec({ from: { index: 0, until: hold.promise } });
  const executor = profileExecutor({ submit: true });
  const base = new MemoryStorage();
  const messenger = createFakeMessenger();
  let killed = false;
  const failpoint = (name: string) => {
    if (name === "receive.after-fanout-commit" && !killed) {
      killed = true;
      throw new Error("killed between the fan-out commit and the hand-over");
    }
  };
  const firstTelemetry = observedTelemetry();
  const first = await startPivot({
    main,
    exec,
    executor: executor.extension,
    messenger,
    storage: shield(base),
    telemetry: firstTelemetry,
    routing: { fanout: true },
    testHooks: { failpoint },
  });
  const { ticketId, startThread } = await newTicket(first, () => executor.whenStarted(1));
  const trigger: Trigger = {
    source: SOURCE,
    triggerId: "follow-crash-then-fail",
    threadKeys: [threadKey(startThread)],
    author: { id: "person" },
    text: FOLLOW_TEXT,
    addressed: true,
    receivedAt: 1_000,
    raw: {},
  };

  await assert.rejects(first.core.receive(trigger), /killed between/);
  assert.equal(executor.deliveries.length, 0, "the hand-over did not run before the crash");
  await first.stop();

  // Reopen 1: completeFanoutHandovers finds the stuck hand-over and calls `deliver`, which commits the ledger entry,
  // then hands it to the Executor, which this reopen makes fail once.
  executor.failDeliver(new CoreError("unavailable", "the Executor is offline (injected)"));
  const secondTelemetry = observedTelemetry();
  const second = await startPivot({
    main,
    exec,
    executor: executor.extension,
    messenger: messenger.restart(),
    storage: shield(base),
    telemetry: secondTelemetry,
    routing: { fanout: true },
  });
  try {
    await second.probe.mainIdle();
    assert.equal(main.calls.length, 0, "the Executor's own failure, after deliver's commit landed, must not read as a refusal and release to Main");
    assert.equal(executor.deliveries.length, 0, "the Executor's one injected failure took nothing this boot");

    const disposition = await second.core.read({ kind: "disposition", source: SOURCE, triggerId: trigger.triggerId });
    assert.deepEqual(disposition, { kind: "ticket", ticketId }, "the Trigger stays the ticket's, the commit that landed before the Executor failure is not undone");
  } finally {
    await second.stop();
  }

  // Reopen 2: nothing was released to Main, so there is nothing left to race; the open period's own replay
  // (recoverAssignments's driveDeliveries) finds the ledger entry reopen 1 already committed and drives it through.
  const thirdTelemetry = observedTelemetry();
  const third = await startPivot({
    main,
    exec,
    executor: executor.extension,
    messenger: messenger.restart(),
    storage: shield(base),
    telemetry: thirdTelemetry,
    routing: { fanout: true },
  });
  try {
    await withTimeout(executor.whenDelivered(1), "the ledger replay to finish the delivery the earlier failure stranded");
    await third.probe.mainIdle();

    assert.equal(main.calls.length, 0, "the Trigger reached the ticket's Executor, never Main, across both reopens");
    assert.equal(executor.deliveries.length, 1, "the Trigger was delivered exactly once, not doubled and not lost");
    assert.ok(executor.deliveries[0]!.input.includes(FOLLOW_TEXT), "the delivery carries the stuck Trigger's text");
  } finally {
    hold.resolve();
    await third.stop();
  }
});

// F4d: a second-family verifier reproduced F4c's defect at the sibling call site, receive.ts's own live hand-over (no
// crash needed). `deliver` commits the ledger entry before it ever hands the text to the Executor there too, so an
// Executor failure on that same call, in the ordinary (non-recovery) path, reached receive.ts's catch exactly like a
// refusal before the commit, and the Trigger was released to Main on top of the ledger entry already naming it delivered.

test("F4d-live-handover-commit-then-fail: an Executor failure after deliver's own live commit is not read as a refusal; the Trigger stays only in the ticket's ledger", TEST_OPTIONS, async () => {
  const hold = deferred();
  const main = mainForFollowUps();
  const exec = gatedExec({ from: { index: 0, until: hold.promise } });
  const executor = profileExecutor({ submit: true });
  const first = await startPivot({ main, exec, executor: executor.extension, routing: { fanout: true } });
  try {
    const { ticketId, startThread } = await newTicket(first, () => executor.whenStarted(1));

    // The live hand-over (receive.ts, no crash): deliver commits the ledger entry, then the Executor's own call fails.
    // The period's own start-phase drive (ticket-task.ts) races right behind it and redrives the same still-undriven
    // entry once the failure is spent, so the eventual, single delivery proves the fix without a reopen: a buggy read of
    // the CoreError releases to Main here too (main.calls reaches 1, disposition flips to main-session) while this same
    // redrive still lands the delivery, the exact double-route F4c fixed at the crash-recovery site.
    executor.failDeliver(new CoreError("unavailable", "the Executor is offline (injected)"));
    const callsBefore = main.calls.length;
    const trigger = await post(first, startThread, FOLLOW_TEXT);

    await withTimeout(executor.whenDelivered(1), "the ticket's own redrive to land the delivery the live failure stranded");
    await first.probe.mainIdle();

    assert.equal(main.calls.length, callsBefore, "the Executor's own failure, after deliver's commit landed live, must not read as a refusal and release to Main");
    assert.equal(executor.deliveries.length, 1, "the Trigger was delivered exactly once, not doubled and not lost");
    assert.ok(executor.deliveries[0]!.input.includes(FOLLOW_TEXT), "the delivery carries the Trigger's text");

    const disposition = await first.core.read({ kind: "disposition", source: SOURCE, triggerId: trigger.triggerId });
    assert.deepEqual(disposition, { kind: "ticket", ticketId }, "the Trigger stays the ticket's, the live commit that landed before the Executor failure is not undone");
  } finally {
    hold.resolve();
    await first.stop();
  }
});

