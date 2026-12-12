import assert from "node:assert/strict";
import { test } from "node:test";
import { MemoryStorage } from "@earendil-works/pi-durable/storage/memory";
import { CoreError, type ConversationEntry, type FailpointName } from "../src/index.ts";
import { triggerKeyOf } from "../src/ids.ts";
import { ANSWER_TEXT, execForQuestions, QUESTION, questionIds, rep, waitStatus, withAttention } from "./attention-kit.ts";
import { execForFollowUps, mainForFollowUps, newTicket, periodsSettled } from "./follow-kit.ts";
import { CONSOLE_SOURCE, consoleTrigger, deferred, observedTelemetry, startPivot, withTimeout, type Started } from "./kit.ts";
import { crashAt, fell, profileExecutor, shield, TEST_OPTIONS } from "./recovery-kit.ts";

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

    await withTimeout(executor.whenDelivered(1), "plugin.deliver for the person's message");
    assert.deepEqual(
      executor.deliveries.map((delivery) => [delivery.ticketId, delivery.key]),
      [[ticketId, `trigger:${triggerKeyOf(CONSOLE_SOURCE, "op1")}`]],
    );
    assert.ok(executor.deliveries[0]!.input.includes(TEXT), "the Executor was handed the person's words");

    assert.equal(main.calls.length, mainCalls, "Main was not asked to act on it");
    const notes = await notesAbout(pivot, ticketId);
    assert.equal(notes.length, 1, "Main's conversation holds one note naming the Ticket");
    assert.ok(notes[0]!.text.startsWith("[trigger console:op1] from person in thread console:chat-1"), "the note names the Trigger");
    assert.ok(!notes[0]!.text.includes(TEXT), "the note does not hand the words to Main");
    assert.deepEqual(await pivot.probe.periods(ticketId), [{ reason: "start", hasPrev: false, status: "open" }], "the open Ticket took it as a delivery");

    hold.resolve();
    await telemetry.waitFor(periodsSettled(pivot, ticketId, 1), "the period to end and seal");
    assert.equal(exec.calls.filter((call) => call.text.includes(TEXT)).length, 1, "the Executor's own request carried it once");
  } finally {
    await pivot.stop();
  }
});

test("an explicit question answer skips Main; an ambiguous follow-up remains Main's decision", TEST_OPTIONS, async () => {
  const hold = deferred();
  const exec = execForQuestions(async ({ first, last }) => {
    if (first) return rep({ state: "progress", text: "did the easy part", question: QUESTION });
    if (last.role === "user") await hold.promise;
    return undefined;
  });
  try {
    await withAttention({ exec }, async ({ pivot, main, executor, telemetry, ticket, say }) => {
      const { ticketId, startThread } = await ticket();
      await waitStatus(pivot, telemetry, ticketId, "attention");
      await withTimeout(pivot.probe.mainIdle(), "Main to finish relaying the question");
      const beforeAmbiguous = main.calls.length;
      const ambiguous = await say(startThread, "what about the other range?");
      await withTimeout(main.whenCalls(beforeAmbiguous + 1), "Main to consider the ambiguous follow-up");
      await withTimeout(pivot.probe.mainIdle(), "Main to finish considering the follow-up");
      assert.deepEqual(await questionIds(pivot, ticketId), ["q1"], "a candidate and a question do not infer an answer");
      assert.equal(executor.deliveries.length, 0);
      assert.deepEqual(await pivot.core.read({ kind: "disposition", source: ambiguous.source, triggerId: ambiguous.triggerId }), {
        kind: "main-session", candidates: [ticketId], started: [], delivered: [],
      });

      const mainCalls = main.calls.length;
      const trigger = consoleTrigger("explicit-answer", ANSWER_TEXT);
      const options = { deliverTo: ticketId, answers: ["q1"] };
      const answer = await pivot.core.receive(trigger, options);
      assert.equal(answer.delivery, "delivered");
      assert.deepEqual(answer.disposition, { kind: "ticket", ticketId });
      await withTimeout(executor.whenDelivered(1), "the explicit answer to reach the Executor");
      assert.deepEqual(await questionIds(pivot, ticketId), []);
      assert.ok(executor.deliveries[0]!.input.includes(QUESTION));
      assert.ok(executor.deliveries[0]!.input.includes(ANSWER_TEXT));
      assert.equal((await pivot.core.receive(trigger, options)).result, "duplicate");
      assert.equal(executor.deliveries.length, 1, "a retry of the now-closed answer is not delivered twice");
      assert.equal((await notesAbout(pivot, ticketId)).length, 1, "Main retains one passive hand-over notice");
      assert.equal(main.calls.length, mainCalls, "closing a named question needs no Main judgment");
      hold.resolve();
    });
  } finally {
    hold.resolve();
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
    // The note is a passive write; while Main is still running the first period's Report it lands after that run.
    await telemetry.waitFor(async () => (await notesAbout(pivot, ticketId)).length > 0, "the hand-over note to reach Main");
    assert.equal((await notesAbout(pivot, ticketId)).length, 1, "and Main was told once");
    assert.equal((await pivot.probe.periods(ticketId)).length, 2, "no third period started");
  } finally {
    await pivot.stop();
  }
});

test("retrying a committed hand-over after restart delivers the original Trigger once", TEST_OPTIONS, async () => {
  const base = new MemoryStorage();
  const crash = crashAt("receive.after-handover-commit");
  const hold = deferred();
  const executor = profileExecutor({ submit: true });
  const config = { main: mainForFollowUps(), exec: execForFollowUps({ gates: { 0: hold.promise } }), executor: executor.extension };
  const first = await startPivot({ ...config, storage: crash.wrap(base), testHooks: crash.hooks });
  const { ticketId } = await newTicket(first, () => executor.whenStarted(1));
  const trigger = consoleTrigger("handover-retry", TEXT);
  await assert.rejects(first.core.receive(trigger, { deliverTo: ticketId }), /crash at receive.after-handover-commit/);
  await fell(first, crash);

  const pivot = await startPivot({ ...config, storage: shield(base), messenger: first.messenger.restart() });
  try {
    assert.deepEqual(await pivot.core.read({ kind: "disposition", source: CONSOLE_SOURCE, triggerId: trigger.triggerId }), { kind: "ticket", ticketId });
    assert.equal(executor.deliveries.length, 0);
    assert.equal((await pivot.core.receive(trigger, { deliverTo: ticketId })).result, "duplicate");
    await withTimeout(executor.whenDelivered(1), "the original hand-over to reach the Executor");
    assert.equal((await pivot.core.receive(trigger, { deliverTo: ticketId })).delivery, "delivered");
    assert.deepEqual(executor.deliveries.map((delivery) => delivery.key), [`trigger:${triggerKeyOf(CONSOLE_SOURCE, trigger.triggerId)}`]);
  } finally {
    hold.resolve();
    await pivot.stop();
  }
});

test("an unknown Ticket and a Stopped one are refused before anything is recorded", TEST_OPTIONS, async () => {
  const hold = deferred();
  const exec = execForFollowUps({ gates: { 0: hold.promise } });
  const executor = profileExecutor({ submit: true });
  const pivot = await startPivot({ main: mainForFollowUps(), exec, executor: executor.extension });
  try {
    const { ticketId } = await newTicket(pivot, () => executor.whenStarted(1));

    await rejectsWith(pivot.core.receive(consoleTrigger("op3", TEXT), { deliverTo: "0000000000000000" }), "unknown_ticket");
    assert.equal(await pivot.core.read({ kind: "disposition", source: CONSOLE_SOURCE, triggerId: "op3" }), undefined, "nothing was recorded");

    assert.equal((await pivot.core.stop({ ticketId })).result, "stopped");
    await rejectsWith(pivot.core.receive(consoleTrigger("op4", TEXT), { deliverTo: ticketId }), "ticket_stopped");
    assert.equal(await pivot.core.read({ kind: "disposition", source: CONSOLE_SOURCE, triggerId: "op4" }), undefined, "and no Trigger record");
    hold.resolve();
  } finally {
    await pivot.stop();
  }
});

test("a Ticket that stops between the commit and the hand-over refuses the call and is never handed it", TEST_OPTIONS, async () => {
  const hold = deferred();
  const exec = execForFollowUps({ gates: { 0: hold.promise } });
  const executor = profileExecutor({ submit: true });
  let pivot: Started;
  let ticketId: string;
  let stopping: Promise<unknown> | undefined;
  const testHooks = {
    async failpoint(name: FailpointName) {
      if (name === "receive.after-handover-commit" && stopping === undefined) {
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
    assert.equal(executor.deliveries.length, 0, "the Executor was never handed it");
    assert.deepEqual(await pivot.probe.periods(ticketId), [{ reason: "start", hasPrev: false, status: "stopped" }]);
  } finally {
    await pivot.stop();
  }
});

test("a Trigger typed into one Ticket stays that Ticket's: another deliverTo, create_ticket and deliver cannot take it", TEST_OPTIONS, async () => {
  const hold = deferred();
  const exec = execForFollowUps({ gates: { 0: hold.promise, 1: hold.promise } });
  const executor = profileExecutor({ submit: true });
  const pivot = await startPivot({ main: mainForFollowUps(), exec, executor: executor.extension });
  try {
    const first = await newTicket(pivot, () => executor.whenStarted(1));
    const second = await newTicket(pivot, () => executor.whenStarted(2), "and other work");
    const trigger = consoleTrigger("op6", TEXT);
    assert.equal((await pivot.core.receive(trigger, { deliverTo: first.ticketId })).delivery, "delivered");
    await withTimeout(executor.whenDelivered(1), "the first Ticket's hand-over");

    const deliveries = executor.deliveries.length;
    const again = await pivot.core.receive(trigger, { deliverTo: second.ticketId });
    assert.equal(again.result, "duplicate");
    assert.deepEqual(again.disposition, { kind: "ticket", ticketId: first.ticketId }, "the Disposition still names the first Ticket");
    assert.equal(again.delivery, undefined, "it was never the second Ticket's");
    assert.equal(executor.deliveries.length, deliveries, "the second Ticket took nothing");
    await rejectsWith(pivot.core.createTicket({ source: CONSOLE_SOURCE, triggerId: "op6", brief: "mine now" }), "trigger_owned");
    await rejectsWith(pivot.core.deliver({ ticketId: second.ticketId, source: CONSOLE_SOURCE, triggerId: "op6" }), "trigger_owned");
    hold.resolve();
  } finally {
    await pivot.stop();
  }
});
