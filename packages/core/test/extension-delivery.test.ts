import assert from "node:assert/strict";
import { test } from "node:test";
import { entryId, threadKey, type EntryId, type SourceContext, type Trigger, type TriggerAPI } from "@pivot/extension-api";
import { deliverKeyOf } from "../src/ids.ts";
import { SOURCE_DELIVERY_MAX } from "../src/source-deliver.ts";
import { execForFollowUps, mainForFollowUps, newTicket, periodsSettled } from "./follow-kit.ts";
import { createFakeExecutor } from "@pivot/extension-api/testing";
import { observedTelemetry, startPivot, withTimeout, type Started } from "./kit.ts";
import { profileExecutor, TEST_OPTIONS } from "./recovery-kit.ts";
import { execForQuestions, QUESTION, rep, waitStatus } from "./attention-kit.ts";

const SCHEDULE = entryId("schedule");

// The Source that hands Triggers over: it does nothing itself, and the test drives the very context the core gave it,
// which is the only way an extension reaches C2.
function sourceHandingOver(): { readonly extension: TriggerAPI; context(): SourceContext } {
  let given: SourceContext | undefined;
  return {
    extension: {
      name: SCHEDULE,
      async start(_receive, context) {
        given = context;
        return { stop: async () => {} };
      },
    },
    context() {
      if (given === undefined) throw new Error("the core never started the source");
      return given;
    },
  };
}

// One tick of a schedule, as the extension will build it: a key of its own, a Thread nobody subscribed, a text for the
// Ticket.
function tick(triggerId: string, text = "run the check"): Trigger {
  return {
    source: { entry: SCHEDULE },
    triggerId,
    threadKeys: [threadKey(`schedule:${triggerId}`)],
    author: { id: "schedule", name: "Schedule" },
    addressed: true,
    receivedAt: 1_000,
    text,
    raw: {},
  };
}

// Main's record of a hand-over: the one passive line naming the Ticket, never the words.
async function notesAbout(pivot: Started, ticketId: string): Promise<{ text: string }[]> {
  const line = `ticket ${ticketId} took it`;
  const page = await pivot.core.entries({ conversation: "main", limit: 200 });
  return page.items.filter((entry) => entry.kind === "system" && entry.text.includes(line));
}

for (const inputMode of ["queue", "steer"] as const) {
  test(`a scheduled delivery still steers when the person chooses ${inputMode}`, TEST_OPTIONS, async () => {
    const executor = profileExecutor({ submit: true });
    const source = sourceHandingOver();
    const modes: unknown[] = [];
    const pivot = await startPivot({
      main: mainForFollowUps(), exec: execForFollowUps(), inputMode, sources: [source.extension],
      executor: { ...executor.extension, deliver: async (ticket, input, context, delivery) => {
        modes.push(delivery.whenBusy);
        await executor.extension.deliver(ticket, input, context, delivery);
      } },
    });
    try {
      const { ticketId } = await newTicket(pivot, () => executor.whenStarted(1));
      assert.deepEqual(await source.context().deliver(ticketId, tick("scheduled")), { kind: "delivered" });
      assert.deepEqual(modes, ["steer"]);
    } finally {
      await pivot.stop();
    }
  });
}

test("deliver: one Trigger reaches the named Ticket once, in its own Thread, and Main gets one line", TEST_OPTIONS, async () => {
  const main = mainForFollowUps();
  const exec = execForFollowUps();
  const executor = profileExecutor({ submit: true });
  const source = sourceHandingOver();
  const pivot = await startPivot({ main, exec, executor: executor.extension, sources: [source.extension] });
  try {
    const { ticketId } = await newTicket(pivot, () => executor.whenStarted(1));
    const first = tick("s1:1");
    assert.deepEqual(await source.context().deliver(ticketId, first), { kind: "delivered" });
    await withTimeout(executor.whenDelivered(1), "the hand-over to reach the Executor");

    assert.deepEqual(
      executor.deliveries.map((delivery) => [delivery.ticketId, delivery.key]),
      [[ticketId, deliverKeyOf({ entry: SCHEDULE }, "s1:1")]],
      "the Executor was handed the Trigger once, under its own key",
    );
    assert.ok(executor.deliveries[0]!.input.includes("run the check"));
    assert.deepEqual(await pivot.core.read({ kind: "disposition", source: { entry: SCHEDULE }, triggerId: "s1:1" }), {
      kind: "ticket",
      ticketId,
    });
    const notes = await notesAbout(pivot, ticketId);
    assert.equal(notes.length, 1, "Main holds one line");
    assert.ok(notes[0]!.text.includes("a Source handed it to this Ticket"), "the line says where the Trigger came from");
    assert.ok(!notes[0]!.text.includes("the user typed"), "the line does not read as a person's own message");
    // The Thread the Trigger came from is not subscribed to the Ticket: a schedule never becomes a conversation the Ticket
    // answers.
    const thread = await pivot.core.read({ kind: "thread", threadKey: first.threadKeys[0] });
    assert.deepEqual(thread?.tickets ?? [], []);

    // The same Trigger again is a duplicate: the core records it once and the Executor sees no second hand-over.
    assert.deepEqual(await source.context().deliver(ticketId, tick("s1:1")), { kind: "delivered" });
    assert.equal(executor.deliveries.length, 1, "a repeat of one triggerId was handed over twice");
  } finally {
    await pivot.stop();
  }
});

test("deliver: a Ticket the person stopped is refused and the Trigger is not recorded", TEST_OPTIONS, async () => {
  const executor = profileExecutor({ submit: true });
  const source = sourceHandingOver();
  const pivot = await startPivot({ main: mainForFollowUps(), exec: execForFollowUps(), executor: executor.extension, sources: [source.extension] });
  try {
    const { ticketId } = await newTicket(pivot, () => executor.whenStarted(1));
    await pivot.core.stop({ ticketId });
    assert.deepEqual(await source.context().deliver(ticketId, tick("s2:1")), { kind: "refused", why: "stopped" });
    assert.equal(executor.deliveries.length, 0);
    assert.equal(await pivot.core.read({ kind: "disposition", source: { entry: SCHEDULE }, triggerId: "s2:1" }), undefined, "a refused hand-over stored a Trigger");
  } finally {
    await pivot.stop();
  }
});

test("deliver: the id a person reads is accepted, not only the core's own", TEST_OPTIONS, async () => {
  const executor = profileExecutor({ submit: true });
  const source = sourceHandingOver();
  const pivot = await startPivot({ main: mainForFollowUps(), exec: execForFollowUps(), executor: executor.extension, sources: [source.extension] });
  try {
    const { ticketId } = await newTicket(pivot, () => executor.whenStarted(1));
    // What a person and Main read: `T-<number>`, which is what Main passes when it sets a schedule from a Ticket it saw.
    const shown = (await pivot.core.read({ kind: "ticket", ticketId }))?.displayId;
    assert.ok(shown, "the Ticket has a display id");
    assert.deepEqual(await source.context().deliver(shown as string, tick("s8:1")), { kind: "delivered" });
    await withTimeout(executor.whenDelivered(1), "the hand-over to reach the Executor");
    assert.equal(executor.deliveries[0]!.ticketId, ticketId, "the Ticket the alias names took it");
  } finally {
    await pivot.stop();
  }
});

test("deliver: a ticketId that names no Ticket is refused", TEST_OPTIONS, async () => {
  const source = sourceHandingOver();
  const pivot = await startPivot({ main: mainForFollowUps(), exec: execForFollowUps(), executor: profileExecutor({ submit: true }).extension, sources: [source.extension] });
  try {
    assert.deepEqual(await source.context().deliver("no-such-ticket", tick("s3:1")), { kind: "refused", why: "unknown_ticket" });
  } finally {
    await pivot.stop();
  }
});

test("deliver: a Ticket that ended comes back for the Trigger", TEST_OPTIONS, async () => {
  const exec = execForFollowUps();
  const executor = profileExecutor({ submit: true });
  const source = sourceHandingOver();
  const telemetry = observedTelemetry();
  const pivot = await startPivot({ main: mainForFollowUps(), exec, executor: executor.extension, telemetry, sources: [source.extension] });
  try {
    const { ticketId } = await newTicket(pivot, () => executor.whenStarted(1));
    await telemetry.waitFor(periodsSettled(pivot, ticketId, 1), "the first period to end and seal");
    assert.deepEqual(await source.context().deliver(ticketId, tick("s4:1")), { kind: "resumed" });
    await withTimeout(executor.whenStarted(2), "the Executor to start the resumed period");
    assert.equal(executor.deliveries.length, 0, "a resume carries the Trigger as the new period's start");
  } finally {
    await pivot.stop();
  }
});

test("deliver: a Ticket waiting on a person's answer refuses an automatic follow-up", TEST_OPTIONS, async () => {
  const exec = execForQuestions(() => rep({ state: "progress", text: "did the easy part", question: QUESTION }));
  const executor = profileExecutor({ submit: true });
  const source = sourceHandingOver();
  const telemetry = observedTelemetry();
  const pivot = await startPivot({ main: mainForFollowUps(), exec, executor: executor.extension, telemetry, sources: [source.extension] });
  try {
    const { ticketId } = await newTicket(pivot, () => executor.whenStarted(1));
    await waitStatus(pivot, telemetry, ticketId, "attention");
    await withTimeout(pivot.probe.mainIdle(), "Main to finish relaying the question");
    assert.deepEqual(await source.context().deliver(ticketId, tick("s5:1")), { kind: "refused", why: "attention" });
    assert.equal(executor.deliveries.length, 0, "the refused Trigger reached the Executor anyway");
    // A person's own answer still lands: only an automatic follow-up is refused behind the question.
    assert.equal((await pivot.core.read({ kind: "ticket", ticketId }))?.status, "attention");
  } finally {
    await pivot.stop();
  }
});

// A fake Executor that never reports: the Ticket's period stays open, which is where the per-period limit applies.
function whenAssigned(executor: ReturnType<typeof createFakeExecutor>): Promise<void> {
  return withTimeout(
    (async () => {
      while (executor.started.length < 1) await new Promise((resolve) => setImmediate(resolve));
    })(),
    "the Assignment to start",
  );
}

test("deliver: one Ticket period takes a bounded number from one Source", TEST_OPTIONS, async () => {
  const executor = createFakeExecutor();
  const source = sourceHandingOver();
  const pivot = await startPivot({ main: mainForFollowUps(), executor, sources: [source.extension] });
  try {
    const { ticketId } = await newTicket(pivot, () => whenAssigned(executor));
    const answers: string[] = [];
    for (let index = 1; index <= SOURCE_DELIVERY_MAX + 1; index += 1) {
      const answer = await source.context().deliver(ticketId, tick(`s6:${index}`));
      answers.push(answer.kind === "delivered" || answer.kind === "resumed" ? answer.kind : `refused:${answer.why}`);
    }
    assert.equal(answers.filter((answer) => answer === "delivered").length, SOURCE_DELIVERY_MAX, `the period took ${answers.join(",")}`);
    assert.equal(answers.at(-1), "refused:too_many");
  } finally {
    await pivot.stop();
  }
});

test("deliver: a Trigger whose source is not this entry is refused as the caller's mistake", TEST_OPTIONS, async () => {
  const source = sourceHandingOver();
  const pivot = await startPivot({ main: mainForFollowUps(), exec: execForFollowUps(), executor: profileExecutor({ submit: true }).extension, sources: [source.extension] });
  try {
    const forged: Trigger = { ...tick("s7:1"), source: { entry: entryId("someone-else") as EntryId } };
    await assert.rejects(source.context().deliver("whatever", forged), /must be the entry this context belongs to/);
  } finally {
    await pivot.stop();
  }
});
