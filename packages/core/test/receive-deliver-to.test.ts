import assert from "node:assert/strict";
import { test } from "node:test";
import { threadKey, type Trigger } from "@pivot/extension-api";
import { CoreError, type ConversationEntry, type FailpointName } from "../src/index.ts";
import { triggerKeyOf } from "../src/ids.ts";
import { execForFollowUps, mainForFollowUps, newTicket, periodsSettled } from "./follow-kit.ts";
import { CONSOLE_SOURCE, consoleTrigger, deferred, observedTelemetry, SOURCE, startPivot, withTimeout, type Started } from "./kit.ts";
import { profileExecutor, TEST_OPTIONS } from "./recovery-kit.ts";

const TEXT = "type this straight into the executor";

const rejectsWith = (promise: Promise<unknown>, code: string) =>
  assert.rejects(promise, (error: unknown) => error instanceof CoreError && error.code === code);

// The hand-over note, apart from the `pivot.ticket-created` line that also names the Ticket.
const notesAbout = async (pivot: Started, ticketId: string): Promise<ConversationEntry[]> => {
  const page = await pivot.core.entries({ conversation: "main", limit: 200 });
  const line = `ticket ${ticketId} took it`;
  return page.items.filter((entry) => entry.kind === "system" && entry.text.includes(line));
};

test("deliverTo hands a Trigger to the Ticket's Executor: one delivery, one note to Main, no Main turn", TEST_OPTIONS, async () => {
  const hold = deferred();
  const main = mainForFollowUps();
  const exec = execForFollowUps({ gates: { 0: hold.promise } });
  const executor = profileExecutor({ submit: true });
  const telemetry = observedTelemetry();
  const pivot = await startPivot({ main, exec, executor: executor.extension, telemetry });
  try {
    const { ticketId } = await newTicket(pivot, () => executor.whenStarted(1));
    const mainCalls = main.calls.length;

    const result = await pivot.core.receive(consoleTrigger("op1", TEXT), { deliverTo: ticketId });
    assert.equal(result.result, "accepted");
    assert.deepEqual(result.disposition, { kind: "ticket", ticketId });
    assert.equal(result.delivery, "delivered");
    assert.deepEqual(await pivot.core.read({ kind: "disposition", source: CONSOLE_SOURCE, triggerId: "op1" }), { kind: "ticket", ticketId });

    await withTimeout(executor.whenDelivered(1), "plugin.deliver for the operator's message");
    assert.deepEqual(
      executor.deliveries.map((delivery) => [delivery.ticketId, delivery.key]),
      [[ticketId, `trigger:${triggerKeyOf(CONSOLE_SOURCE, "op1")}`]],
    );
    assert.ok(executor.deliveries[0]!.input.includes(TEXT), "the Executor was handed the person's words");

    assert.equal(main.calls.length, mainCalls, "Main was not asked to act on it");
    const notes = await notesAbout(pivot, ticketId);
    assert.equal(notes.length, 1, "Main's conversation holds one note naming the Ticket");
    assert.ok(notes[0]!.text.startsWith("[trigger console:operator:op1] from person in thread console:chat-1"), "the note names the Trigger");
    assert.ok(!notes[0]!.text.includes(TEXT), "the note does not hand the words to Main");
    assert.deepEqual(await pivot.probe.periods(ticketId), [{ reason: "start", hasPrev: false, status: "open" }], "the open Ticket took it as a delivery");
    assert.deepEqual(await pivot.probe.pendingHandovers(ticketId), [], "a landed operator delivery leaves no key for Recovery");

    hold.resolve();
    await telemetry.waitFor(periodsSettled(pivot, ticketId, 1), "the period to end and seal");
    assert.equal(exec.calls.filter((call) => call.text.includes(TEXT)).length, 1, "the Executor's own request carried it once");
  } finally {
    await pivot.stop();
  }
});

test("deliverTo resumes an ended Ticket; a repeat is a duplicate that hands nothing over twice", TEST_OPTIONS, async () => {
  const executor = profileExecutor({ submit: true });
  const telemetry = observedTelemetry();
  const pivot = await startPivot({ main: mainForFollowUps(), exec: execForFollowUps(), executor: executor.extension, telemetry });
  try {
    const { ticketId } = await newTicket(pivot, () => executor.whenStarted(1));
    await telemetry.waitFor(periodsSettled(pivot, ticketId, 1), "the first period to end and seal");

    const resumed = await pivot.core.receive(consoleTrigger("op2", TEXT), { deliverTo: ticketId });
    assert.equal(resumed.result, "accepted");
    assert.equal(resumed.delivery, "resumed");
    await telemetry.waitFor(async () => (await pivot.probe.periods(ticketId)).length === 2, "the resumed period to start");
    assert.deepEqual(await pivot.probe.periods(ticketId), [
      { reason: "start", hasPrev: false, status: "completed" },
      { reason: "resume", hasPrev: true, status: "open" },
    ]);

    const deliveries = executor.deliveries.length;
    const again = await pivot.core.receive(consoleTrigger("op2", TEXT), { deliverTo: ticketId });
    assert.equal(again.result, "duplicate");
    assert.deepEqual(again.disposition, { kind: "ticket", ticketId });
    assert.equal(again.delivery, "resumed", "the repeat answers with the recorded delivery");
    assert.equal(executor.deliveries.length, deliveries, "the Executor was not handed the text twice");
    assert.equal((await notesAbout(pivot, ticketId)).length, 1, "and Main was told once");
    assert.equal((await pivot.probe.periods(ticketId)).length, 2, "no third period started");
  } finally {
    await pivot.stop();
  }
});

test("an unknown Ticket is refused before anything is recorded; a Stopped one leaves no pending hand-over", TEST_OPTIONS, async () => {
  const hold = deferred();
  const exec = execForFollowUps({ gates: { 0: hold.promise } });
  const executor = profileExecutor({ submit: true });
  const pivot = await startPivot({ main: mainForFollowUps(), exec, executor: executor.extension });
  try {
    const { ticketId } = await newTicket(pivot, () => executor.whenStarted(1));

    await rejectsWith(pivot.core.receive(consoleTrigger("op3", TEXT), { deliverTo: "0000000000000000" }), "unknown_ticket");
    assert.equal(await pivot.core.read({ kind: "disposition", source: CONSOLE_SOURCE, triggerId: "op3" }), undefined, "nothing was recorded");
    assert.deepEqual(await pivot.probe.pendingHandovers(ticketId), []);

    assert.equal((await pivot.core.stop({ ticketId })).result, "stopped");
    await rejectsWith(pivot.core.receive(consoleTrigger("op4", TEXT), { deliverTo: ticketId }), "ticket_stopped");
    assert.deepEqual(await pivot.probe.pendingHandovers(ticketId), [], "Recovery has no hand-over to retry");
    assert.equal(await pivot.core.read({ kind: "disposition", source: CONSOLE_SOURCE, triggerId: "op4" }), undefined, "and no Trigger record");
    hold.resolve();
  } finally {
    await pivot.stop();
  }
});

test("a Ticket that stops between the commit and the hand-over drops its key and refuses the call", TEST_OPTIONS, async () => {
  const hold = deferred();
  const exec = execForFollowUps({ gates: { 0: hold.promise } });
  const executor = profileExecutor({ submit: true });
  let pivot: Started;
  let ticketId: string;
  let stopping: Promise<unknown> | undefined;
  const testHooks = {
    async failpoint(name: FailpointName) {
      if (name === "receive.after-fanout-commit" && stopping === undefined) {
        stopping = pivot.core.stop({ ticketId });
        return;
      }
      // The stop's intent is committed: the held run may now answer, and the stop's own abort finishes it.
      if (name === "stop.after-intent-commit") hold.resolve();
    },
  };
  pivot = await startPivot({ main: mainForFollowUps(), exec, executor: executor.extension, testHooks });
  try {
    ({ ticketId } = await newTicket(pivot, () => executor.whenStarted(1)));
    await rejectsWith(pivot.core.receive(consoleTrigger("op5", TEXT), { deliverTo: ticketId }), "ticket_stopped");
    await withTimeout(stopping!, "the stop to finish");
    assert.deepEqual(await pivot.probe.pendingHandovers(ticketId), [], "the refused hand-over left no key behind");
    assert.equal(executor.deliveries.length, 0, "the Executor was never handed it");
    assert.deepEqual(await pivot.probe.periods(ticketId), [{ reason: "start", hasPrev: false, status: "stopped" }]);
  } finally {
    await pivot.stop();
  }
});

test("a Trigger fan-out already handed to a Ticket stays that Ticket's: the operator route cannot take it", TEST_OPTIONS, async () => {
  const hold = deferred();
  const exec = execForFollowUps({ gates: { 0: hold.promise, 1: hold.promise } });
  const executor = profileExecutor({ submit: true });
  const pivot = await startPivot({ main: mainForFollowUps(), exec, executor: executor.extension, routing: { fanout: true } });
  try {
    const first = await newTicket(pivot, () => executor.whenStarted(1));
    const second = await newTicket(pivot, () => executor.whenStarted(2), "and other work");
    const trigger: Trigger = await pivot.messenger.emit({ text: TEXT, inThread: threadKey(first.startThread), addressed: true });
    await withTimeout(executor.whenDelivered(1), "fan-out's hand-over");
    assert.deepEqual(await pivot.core.read({ kind: "disposition", source: SOURCE, triggerId: trigger.triggerId }), { kind: "ticket", ticketId: first.ticketId });

    const deliveries = executor.deliveries.length;
    const again = await pivot.core.receive(trigger, { deliverTo: second.ticketId });
    assert.equal(again.result, "duplicate");
    assert.deepEqual(again.disposition, { kind: "ticket", ticketId: first.ticketId }, "the Disposition still names fan-out's Ticket");
    assert.equal(again.delivery, undefined, "it was never the second Ticket's");
    assert.equal(executor.deliveries.length, deliveries, "the second Ticket took nothing");
    await rejectsWith(pivot.core.createTicket({ source: SOURCE, triggerId: trigger.triggerId, brief: "mine now" }), "trigger_owned");
    hold.resolve();
  } finally {
    await pivot.stop();
  }
});
