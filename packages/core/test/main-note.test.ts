// #692: Main holds context or a follow-up for a Ticket and no person's message asks for it — a worktree branch it
// repaired, the original Reports it extracted. It hands them over with deliver's own note: no Trigger stands behind it,
// the Executor reads that Main wrote it and never that the person did, and the Ticket's history keeps it as Main's.
import assert from "node:assert/strict";
import { test } from "node:test";
import { CoreError } from "../src/errors.ts";
import { mainNoteText, mainResumeText } from "../src/messages.ts";
import { execForFollowUps, newTicket, periodsSettled, withFollow } from "./follow-kit.ts";
import { call, deferred, observedTelemetry, parseTrigger, say, scripted, startPivot, withTimeout } from "./kit.ts";
import { holdAt, hooksOf } from "./stop-kit.ts";
import { profileExecutor, TEST_OPTIONS } from "./recovery-kit.ts";

const rejectsWith = (promise: Promise<unknown>, code: string) =>
  assert.rejects(promise, (error: unknown) => error instanceof CoreError && error.code === code);

const NOTE = "The worktree branch is repaired; the original Reports are extracted into notes/reports/.";

test("MN1: Main's own note reaches an open Ticket's Executor marked as Main's, once for a repeated call", TEST_OPTIONS, async () => {
  // The Ticket stays open for the note: its Executor works without reporting, and reports only once it has read the note.
  const exec = scripted((last) =>
    last.text.includes("Main wrote this to this ticket")
      ? call("report", { state: "ready", text: "done with Main's note", evidence: "checked it" })
      : say("working"),
  );
  const executor = profileExecutor({ submit: true });
  const telemetry = observedTelemetry();
  const pivot = await startPivot({ main: scripted(() => say("ok")), exec, executor: executor.extension, telemetry });
  try {
    const { ticketId } = await newTicket(pivot, () => executor.whenStarted(1));
    await withTimeout(exec.whenCalls(1), "the Executor's first model call");
    const note = { text: NOTE, key: "call-1" };
    assert.deepEqual(await pivot.core.deliver({ ticketId, note }), { result: "delivered", ticketId, attached: false });
    await withTimeout(executor.whenDelivered(1), "the note's hand-over");

    const delivery = executor.deliveries[0]!;
    assert.equal(delivery.key, "main:call-1");
    assert.equal(delivery.input, mainNoteText("call-1", NOTE));
    assert.ok(delivery.input.includes("Main wrote this to this ticket, not the person"), "provenance names Main");
    assert.ok(!delivery.input.includes("wrote in thread"), "the Executor does not read it as a person's message");
    assert.ok(delivery.input.includes("the person's words win"), "Main's words never outrank the person's");

    // The same note again (a replayed tool call) hands nothing over twice.
    assert.deepEqual(await pivot.core.deliver({ ticketId, note }), { result: "delivered", ticketId, attached: false });
    assert.equal(executor.deliveries.length, 1, "the note reached the Executor once");

    await telemetry.waitFor(
      async () => (await pivot.core.read({ kind: "ticket", ticketId }))?.latestReport?.text === "done with Main's note",
      "the Executor's run on Main's note",
    );
    // The Ticket's own history keeps it, marked as Main's.
    const entries = (await pivot.core.entries({ conversation: { ticketId }, limit: 200 })).items;
    const kept = entries.filter((entry) => entry.text.includes("Main wrote this to this ticket"));
    assert.equal(kept.length, 1, JSON.stringify(entries.map((entry) => entry.text.slice(0, 60))));
    assert.ok(kept[0]!.text.includes(NOTE));
  } finally {
    await pivot.stop();
  }
});

test("MN2: Main's own note reopens a completed Ticket as the same Ticket, once for a repeated call", TEST_OPTIONS, async () => {
  const hold = deferred();
  await withFollow({ gates: { 1: hold.promise } }, async ({ pivot, exec, executor, telemetry }) => {
    const { ticketId } = await newTicket(pivot, () => executor.whenStarted(1));
    await telemetry.waitFor(periodsSettled(pivot, ticketId, 1), "the first period to end and seal");

    const note = { text: NOTE, key: "call-2" };
    assert.deepEqual(await pivot.core.deliver({ ticketId, note }), { result: "resumed", ticketId, attached: false });
    await telemetry.waitEnded("pivot.deliver");
    await withTimeout(executor.whenStarted(2), "the second extension.start");
    await withTimeout(exec.whenCalls(2), "the resumed run, held at the gate");
    assert.equal(executor.starts[1]!.reason, "resume");
    assert.equal(executor.starts[1]!.brief, mainResumeText("call-2", NOTE, "completed"), "the resumed Assignment reads the note");
    assert.equal(executor.starts[1]!.ticketId, ticketId, "the same Ticket is open again");

    assert.deepEqual(await pivot.core.deliver({ ticketId, note }), { result: "resumed", ticketId, attached: false });
    assert.deepEqual(
      (await pivot.probe.periods(ticketId)).map((period) => period.reason),
      ["start", "resume"],
      "a repeated note opens no second period",
    );
    hold.resolve();
    await telemetry.waitFor(periodsSettled(pivot, ticketId, 2), "the resumed period to end and seal");
  });
});

test("MN5: a Main note that reopened a Ticket is replayed when the retry follows a start that never ran", TEST_OPTIONS, async () => {
  const executor = profileExecutor({ submit: true });
  let starts = 0;
  // The Executor cannot take the resumed Assignment (no session free, or a start that throws): the period ends with a
  // failed Report of why no Assignment started, and the note never reached the conversation.
  const failing = {
    ...executor.extension,
    async start(assignment: Parameters<typeof executor.extension.start>[0], context: Parameters<typeof executor.extension.start>[1]) {
      starts += 1;
      if (starts === 2) throw new Error("the Executor had no session to start it");
      return executor.extension.start(assignment, context);
    },
  };
  const telemetry = observedTelemetry();
  const pivot = await startPivot({ main: scripted(() => say("ok")), exec: execForFollowUps(), executor: failing, telemetry });
  try {
    const { ticketId } = await newTicket(pivot, () => executor.whenStarted(1));
    await telemetry.waitFor(periodsSettled(pivot, ticketId, 1), "the first period to end and seal");

    assert.equal((await pivot.core.deliver({ ticketId, note: { text: NOTE, key: "call-5" } })).result, "resumed");
    await telemetry.waitFor(
      async () => (await pivot.probe.periods(ticketId)).at(-1)?.status === "failed",
      "the reopened period to end with a failed Report",
    );
    assert.equal(executor.starts.length, 1, "the resumed Assignment never started");

    assert.equal((await pivot.core.retry({ ticketId })).result, "retried");
    await withTimeout(executor.whenStarted(2), "the retry's Assignment");
    const brief = executor.starts.at(-1)!.brief;
    assert.ok(brief.includes(NOTE), `the retry replays the note that never reached the Executor: ${brief}`);
  } finally {
    await pivot.stop();
  }
});

test("MN6: a stop recorded while a retry restores its text keeps the Assignment from starting", TEST_OPTIONS, async () => {
  const executor = profileExecutor({ submit: true });
  let starts = 0;
  const failing = {
    ...executor.extension,
    async start(assignment: Parameters<typeof executor.extension.start>[0], context: Parameters<typeof executor.extension.start>[1]) {
      starts += 1;
      if (starts === 2) throw new Error("the Executor had no session to start it");
      return executor.extension.start(assignment, context);
    },
  };
  // Hit 3: the first Ticket's start, the resumed start that never accepted the Assignment, then the retry whose restored
  // brief awaits the conversation read below. The stop's intent commits while the retry waits there.
  const hold = holdAt("ticket.after-brief-restore", 3);
  const intent = holdAt("stop.after-intent-commit");
  const telemetry = observedTelemetry();
  const pivot = await startPivot({ main: scripted(() => say("ok")), exec: execForFollowUps(), executor: failing, telemetry, testHooks: hooksOf(hold, intent) });
  try {
    const { ticketId } = await newTicket(pivot, () => executor.whenStarted(1));
    await telemetry.waitFor(periodsSettled(pivot, ticketId, 1), "the first period to end and seal");
    assert.equal((await pivot.core.deliver({ ticketId, note: { text: NOTE, key: "call-6" } })).result, "resumed");
    await telemetry.waitFor(
      async () => (await pivot.probe.periods(ticketId)).at(-1)?.status === "failed",
      "the reopened period to end with a failed Report",
    );

    const retried = pivot.core.retry({ ticketId });
    await withTimeout(hold.reached, "the retry's restored brief");
    const stopping = pivot.core.stop({ ticketId });
    await withTimeout(intent.reached, "the stop's intent commit");
    hold.release();
    intent.release();
    assert.deepEqual(await withTimeout(stopping, "the stop"), { result: "stopped", ticketId });
    assert.equal((await retried).result, "retried");
    assert.equal(executor.starts.length, 1, "the stopped retry never reached the Executor");
  } finally {
    hold.release();
    intent.release();
    await pivot.stop();
  }
});

test("MN3: a note is the whole message, and only a live or ended Ticket takes one", TEST_OPTIONS, async () => {
  const hold = deferred();
  await withFollow({ gates: { 0: hold.promise } }, async ({ pivot, executor }) => {
    const { ticketId, trigger } = await newTicket(pivot, () => executor.whenStarted(1));
    const note = { text: NOTE, key: "call-3" };
    await rejectsWith(pivot.core.deliver({ ticketId, source: trigger.source, triggerId: trigger.triggerId, note }), "invalid_input");
    await rejectsWith(pivot.core.deliver({ ticketId, note, attachThread: true }), "invalid_input");
    await rejectsWith(pivot.core.deliver({ ticketId, note, answers: ["q1"] }), "invalid_input");
    await rejectsWith(pivot.core.deliver({ ticketId, note, context: "my reading" }), "invalid_input");
    await rejectsWith(pivot.core.deliver({ ticketId, note: { text: "   ", key: "call-4" } }), "invalid_input");
    await rejectsWith(pivot.core.deliver({ ticketId: "0000000000000000", note }), "unknown_ticket");
    assert.equal(executor.deliveries.length, 0, "no refused call delivered anything");
    hold.resolve();
  });
});

test("MN4: Main's deliver tool hands its own note over without a triggerRef", TEST_OPTIONS, async () => {
  const main = scripted((last) => {
    const trigger = parseTrigger(last.text);
    if (trigger !== undefined && last.text.endsWith("start work")) return call("create_ticket", { triggerRef: trigger.ref, brief: "work" });
    if (last.text.startsWith("[ticket ")) return call("deliver", { ticketId: "T-1", mainNote: NOTE });
    return say("ok");
  });
  const executor = profileExecutor({ submit: true });
  const pivot = await startPivot({ main, exec: execForFollowUps(), executor: executor.extension });
  try {
    await pivot.messenger.emit({ text: "start work", addressed: true });
    await withTimeout(executor.whenDelivered(1), "the tool's hand-over");
    const delivery = executor.deliveries[0]!;
    assert.match(delivery.key, /^main:\d+:/, "the call's own id names the note");
    assert.equal(delivery.input, mainNoteText(delivery.key.slice("main:".length), NOTE));
    await pivot.probe.mainIdle();
    const answered = main.conversations
      .flat()
      .map((message) => message.text)
      .find((text) => text.includes("your note is recorded"));
    assert.match(answered ?? "", /your note is recorded for delivery to its executor, marked as Main's/);
  } finally {
    await pivot.stop();
  }
});
