import assert from "node:assert/strict";
import { test } from "node:test";
import type { Cursor, EntryRecord, Storage } from "@earendil-works/pi-durable";
import { CTX } from "../src/ctx.ts";
import { CoreError } from "../src/errors.ts";
import {
  ANSWER_TEXT,
  BLOCKING_QUESTION,
  countOf,
  crashAttention,
  execForQuestions,
  periodsSettled,
  QUESTION,
  questionIds,
  rep,
  resultFor,
  round,
  statusOf,
  viewOf,
  waitStatus,
  withAttention,
  type AttentionWorld,
} from "./attention-kit.ts";
import { OTHER_THREAD, post, postedTexts } from "./follow-kit.ts";
import { deferred, SOURCE, withTimeout } from "./kit.ts";
import { TEST_OPTIONS } from "./recovery-kit.ts";

const rejectsWith = (promise: Promise<unknown>, code: string) =>
  assert.rejects(promise, (error: unknown) => error instanceof CoreError && error.code === code);

const asking = (hold?: Promise<void>) =>
  execForQuestions(async ({ first, last, toolResults }) => {
    if (first) return rep({ state: "progress", text: "did the easy part", question: QUESTION });
    if (toolResults === 1 && last.role === "toolResult") await hold;
    return undefined;
  });

const settledAndQuiet = async ({ pivot, telemetry, exec }: AttentionWorld, ticketId: string, status: "attention" | "blocked"): Promise<void> => {
  await withTimeout(exec.whenCalls(2), "the Executor's closing request");
  await waitStatus(pivot, telemetry, ticketId, status);
  await withTimeout(pivot.probe.mainIdle(), "Main to finish relaying");
};

test("AW1: an answer closes its question in the commit of its ledger entry; the Executor sees it once", TEST_OPTIONS, async () => {
  const hold = deferred();
  const exec = execForQuestions(async ({ first, last }) => {
    if (first) return rep({ state: "progress", text: "did the easy part", question: QUESTION });
    if (last.role === "user") await hold.promise;
    return undefined;
  });
  await withAttention({ exec }, async (world) => {
    const { pivot, executor, telemetry, say } = world;
    const { ticketId, startThread } = await world.ticket();
    await settledAndQuiet(world, ticketId, "attention");
    assert.deepEqual(await questionIds(pivot, ticketId), ["q1"]);

    const answer = await say(startThread, `ANSWER:${ticketId} ${ANSWER_TEXT}`);
    await withTimeout(executor.whenDelivered(1), "extension.deliver");
    await waitStatus(pivot, telemetry, ticketId, "working");
    assert.deepEqual(await questionIds(pivot, ticketId), []);
    assert.deepEqual(await pivot.core.deliver({ ticketId, source: SOURCE, triggerId: answer.triggerId, answers: ["q1"] }), {
      result: "delivered",
      ticketId,
      attached: false,
      answered: ["q1"],
    });
    assert.equal(executor.deliveries.length, 1, "one hand-over");
    assert.ok(executor.deliveries[0]!.input.includes("q1"), "the entry names the question id");
    assert.ok(executor.deliveries[0]!.input.includes(QUESTION), "the entry names the question text");
    assert.ok(executor.deliveries[0]!.input.includes(ANSWER_TEXT));
    assert.deepEqual(await pivot.core.read({ kind: "disposition", source: SOURCE, triggerId: answer.triggerId }), {
      kind: "main-session",
      candidates: [ticketId],
      started: [],
      delivered: [ticketId],
    });

    hold.resolve();
    await telemetry.waitFor(periodsSettled(pivot, ticketId, 1), "the Ticket to complete and seal");
    assert.equal(countOf(exec.lastRequest(), ANSWER_TEXT), 1, "the Executor's last request carries the answer once");
  });
});

test("AW2: a Blocked Ticket whose run finished gets an answer: a new run reports ready and the Ticket completes", TEST_OPTIONS, async () => {
  const exec = execForQuestions(({ first }) => (first ? rep({ state: "blocked", text: "cannot go on", question: BLOCKING_QUESTION }) : undefined));
  await withAttention({ exec }, async (world) => {
    const { pivot, telemetry, say } = world;
    const { ticketId, startThread } = await world.ticket();
    await settledAndQuiet(world, ticketId, "blocked");
    const before = exec.calls.length;

    await say(startThread, `ANSWER:${ticketId} ${ANSWER_TEXT}`);
    await telemetry.waitFor(periodsSettled(pivot, ticketId, 1), "the answered Ticket to complete and seal");
    assert.equal(exec.calls.length - before, 1, "the answer run ends on its ready Report");
    await telemetry.waitFor(async () => countOf(postedTexts(pivot, startThread), resultFor("work")) > 0, "the result to be posted");
    await withTimeout(pivot.probe.mainIdle(), "Main to finish");
    assert.equal(countOf(postedTexts(pivot, startThread), resultFor("work")), 1, "the result was posted once");
    assert.equal((await viewOf(pivot, ticketId)).status, "completed");
  });
});

test("AW3: one message answers two questions; another answers one and the other stays", TEST_OPTIONS, async () => {
  const hold = deferred();
  const exec = execForQuestions(async ({ first, last }) => {
    if (first) return round({ state: "progress", text: "first part", question: QUESTION }, { state: "progress", text: "second part", question: BLOCKING_QUESTION, blocking: true });
    if (last.role === "user") await hold.promise;
    return undefined;
  });
  await withAttention({ exec }, async (world) => {
    const { pivot, telemetry, say, executor } = world;
    const { ticketId, startThread } = await world.ticket();
    await settledAndQuiet(world, ticketId, "blocked");
    assert.deepEqual(await questionIds(pivot, ticketId), ["q1", "q2"]);

    await say(startThread, `ASK:${ticketId}:q1 only the first`);
    await withTimeout(executor.whenDelivered(1), "the first answer");
    assert.deepEqual(await questionIds(pivot, ticketId), ["q2"], "one closed, the other stays");
    assert.equal(await statusOf(pivot, ticketId), "blocked", "the blocking one is still open");

    await say(startThread, `ANSWERALL:${ticketId} the rest`);
    await withTimeout(executor.whenDelivered(2), "the second answer");
    assert.deepEqual(await questionIds(pivot, ticketId), []);
    assert.equal(await statusOf(pivot, ticketId), "working");
    hold.resolve();
    await telemetry.waitFor(periodsSettled(pivot, ticketId, 1), "the Ticket to complete and seal");
  });
});

test("AW3b: one message answers both questions at once", TEST_OPTIONS, async () => {
  const hold = deferred();
  const exec = execForQuestions(async ({ first, last }) => {
    if (first) return round({ state: "progress", text: "first part", question: QUESTION }, { state: "progress", text: "second part", question: BLOCKING_QUESTION });
    if (last.role === "user") await hold.promise;
    return undefined;
  });
  await withAttention({ exec }, async (world) => {
    const { pivot, telemetry, say, executor } = world;
    const { ticketId, startThread } = await world.ticket();
    await settledAndQuiet(world, ticketId, "attention");
    const answer = await say(startThread, `ANSWERALL:${ticketId} both of them`);
    await withTimeout(executor.whenDelivered(1), "the answer");
    assert.deepEqual(await questionIds(pivot, ticketId), []);
    assert.deepEqual(await pivot.core.deliver({ ticketId, source: SOURCE, triggerId: answer.triggerId, answers: ["q1", "q2"] }), {
      result: "delivered",
      ticketId,
      attached: false,
      answered: ["q1", "q2"],
    });
    hold.resolve();
    await telemetry.waitFor(periodsSettled(pivot, ticketId, 1), "the Ticket to complete and seal");
  });
});

test("AW4: a plain deliver closes nothing, even with exactly one open question and one candidate (S-6)", TEST_OPTIONS, async () => {
  const hold = deferred();
  const exec = asking(hold.promise);
  await withAttention({ exec }, async (world) => {
    const { pivot, telemetry, say, executor } = world;
    const { ticketId, startThread } = await world.ticket();
    await settledAndQuiet(world, ticketId, "attention");

    await say(startThread, `PLAIN:${ticketId} ${ANSWER_TEXT}`);
    await withTimeout(executor.whenDelivered(1), "extension.deliver");
    assert.deepEqual(await questionIds(pivot, ticketId), ["q1"], "the question stays open");
    assert.equal(await statusOf(pivot, ticketId), "attention");
    assert.ok(executor.deliveries[0]!.input.includes(ANSWER_TEXT), "the Executor got the text");
    assert.ok(executor.deliveries[0]!.input.includes("q1"), "the entry lists the questions still waiting");
    hold.resolve();
    await telemetry.waitFor(periodsSettled(pivot, ticketId, 1), "the Ticket to complete and seal");
  });
});

test("AW5: wrong, foreign, closed, repeated, empty and over-long answers are invalid_input and write nothing", TEST_OPTIONS, async () => {
  const exec = execForQuestions(({ brief, first }) => {
    if (!first) return undefined;
    return brief === "two"
      ? round({ state: "progress", text: "a", question: "first of two?" }, { state: "progress", text: "b", question: "second of two?" })
      : rep({ state: "progress", text: "did the easy part", question: QUESTION });
  });
  await withAttention({ exec }, async (world) => {
    const { pivot, executor, telemetry, say } = world;
    const one = await world.ticket("one");
    const two = await world.ticket("two");
    await waitStatus(pivot, telemetry, one.ticketId, "attention");
    await waitStatus(pivot, telemetry, two.ticketId, "attention");
    await telemetry.waitFor(async () => (await questionIds(pivot, two.ticketId)).length === 2, "both questions of the second Ticket");
    await withTimeout(pivot.probe.mainIdle(), "Main to finish relaying");

    const nothingWritten = async (answers: string[], ticketId = one.ticketId): Promise<void> => {
      const trigger = await say(one.startThread, "my answer");
      await rejectsWith(pivot.core.deliver({ ticketId, source: SOURCE, triggerId: trigger.triggerId, answers }), "invalid_input");
      assert.equal(executor.deliveries.length, 0, "nothing handed over");
      assert.deepEqual(await questionIds(pivot, one.ticketId), ["q1"]);
      assert.deepEqual(await questionIds(pivot, two.ticketId), ["q1", "q2"]);
      const disposition = await pivot.core.read({ kind: "disposition", source: SOURCE, triggerId: trigger.triggerId });
      assert.deepEqual(disposition && "delivered" in disposition ? disposition.delivered : [], []);
    };
    await nothingWritten(["q99"]);
    await nothingWritten(["q2"]);
    await nothingWritten([]);
    await nothingWritten(["q1", "q1"]);
    await nothingWritten(Array.from({ length: 9 }, (_, index) => `q${index + 1}`));
    await nothingWritten([""]);

    const answer = await say(one.startThread, `ANSWER:${one.ticketId} ${ANSWER_TEXT}`);
    await withTimeout(executor.whenDelivered(1), "the valid answer");
    assert.deepEqual(await questionIds(pivot, one.ticketId), []);
    const again = await say(one.startThread, "the same question again");
    await rejectsWith(pivot.core.deliver({ ticketId: one.ticketId, source: SOURCE, triggerId: again.triggerId, answers: ["q1"] }), "invalid_input");
    assert.equal(executor.deliveries.length, 1, "the closed question cannot be answered by a second Trigger");
    assert.equal((await pivot.core.deliver({ ticketId: one.ticketId, source: SOURCE, triggerId: answer.triggerId, answers: ["q1"] })).answered?.[0], "q1");
  });
});

test("AW6: the same answer twice and at once hands over once, with the same result", TEST_OPTIONS, async () => {
  const hold = deferred();
  const exec = asking(hold.promise);
  await withAttention({ exec }, async (world) => {
    const { pivot, executor, telemetry, say } = world;
    const { ticketId, startThread } = await world.ticket();
    await settledAndQuiet(world, ticketId, "attention");
    const answer = await say(startThread, "no, all of it");
    const input = { ticketId, source: SOURCE, triggerId: answer.triggerId, answers: ["q1"] };
    const results = await Promise.all([pivot.core.deliver(input), pivot.core.deliver(input)]);
    assert.deepEqual(results[0], results[1]);
    assert.deepEqual(results[0], { result: "delivered", ticketId, attached: false, answered: ["q1"] });
    assert.deepEqual(await pivot.core.deliver(input), results[0]);
    assert.equal(executor.deliveries.length, 1, "one extension.deliver (I14)");
    hold.resolve();
    await telemetry.waitFor(periodsSettled(pivot, ticketId, 1), "the Ticket to complete and seal");
    assert.equal(countOf(exec.lastRequest(), "no, all of it"), 1);
  });
});

test("AW7: answers on a Completed, a Dropped, a settling and a Stopped Ticket are refused at once", TEST_OPTIONS, async () => {
  const hold = deferred();
  const exec = execForQuestions(async ({ brief, first, last, toolResults }) => {
    if (brief === "done" && first) return rep({ state: "ready", text: "done", evidence: "checked" });
    if (brief === "dropped" && first) return rep({ state: "dropped", text: "nothing to do" });
    if (brief === "settling") {
      if (first) return rep({ state: "ready", text: "done", evidence: "checked" });
      if (last.role === "toolResult" && toolResults === 1) await hold.promise;
      return undefined;
    }
    if (brief === "stopped" && first) return rep({ state: "progress", text: "p", question: QUESTION });
    return undefined;
  });
  await withAttention({ exec }, async (world) => {
    const { pivot, telemetry, say } = world;
    const done = await world.ticket("done");
    const dropped = await world.ticket("dropped");
    const settling = await world.ticket("settling");
    const stopped = await world.ticket("stopped");
    await telemetry.waitFor(periodsSettled(pivot, done.ticketId, 1), "done to seal");
    await telemetry.waitFor(periodsSettled(pivot, dropped.ticketId, 1), "dropped to seal");
    await waitStatus(pivot, telemetry, settling.ticketId, "completed");
    assert.equal((await pivot.probe.periods(settling.ticketId))[0]!.status, "open", "ready is recorded, the period has not settled");
    await waitStatus(pivot, telemetry, stopped.ticketId, "attention");
    await pivot.probe.abortTicket(stopped.ticketId);
    await waitStatus(pivot, telemetry, stopped.ticketId, "stopped");

    for (const [target, code] of [
      [done, "invalid_input"],
      [dropped, "invalid_input"],
      [settling, "invalid_input"],
      [stopped, "ticket_stopped"],
    ] as const) {
      const trigger = await say(target.startThread, `my answer for ${target.ticketId}`);
      await withTimeout(rejectsWith(pivot.core.deliver({ ticketId: target.ticketId, source: SOURCE, triggerId: trigger.triggerId, answers: ["q1"] }), code), `${target.ticketId} refused`, 5_000);
    }
    assert.deepEqual((await pivot.probe.periods(done.ticketId)).map((period) => period.status), ["completed"], "no Resume");
    assert.deepEqual((await pivot.probe.periods(dropped.ticketId)).map((period) => period.status), ["dropped"], "no Resume");
    hold.resolve();
  });
});

test("AW8: an answer with attachThread answers and attaches in one call; both survive a reopen", TEST_OPTIONS, async () => {
  const first = await crashAttention(undefined, 1, "quiet-ask");
  const { ticketId, startThread } = first;
  const trigger = await post(first.pivot, OTHER_THREAD, `see {thread:${startThread}}`);
  const input = { ticketId, source: SOURCE, triggerId: trigger.triggerId, attachThread: true, answers: ["q1"] };
  const expected = { result: "delivered", ticketId, attached: true, answered: ["q1"] };
  await first.telemetry.waitFor(async () => (await first.pivot.core.read({ kind: "ticket", ticketId }))?.status === "attention", "the reopened Ticket");
  assert.deepEqual(await first.pivot.core.deliver(input), expected);
  const view = await viewOf(first.pivot, ticketId);
  assert.deepEqual([view.threads, view.questions], [[startThread, OTHER_THREAD], []]);
  await first.telemetry.waitFor(periodsSettled(first.pivot, ticketId, 1), "the Ticket to complete and seal");
  await first.pivot.stop();

  const reopened = await first.reopen();
  try {
    assert.deepEqual((await viewOf(reopened.pivot, ticketId)).threads, [startThread, OTHER_THREAD]);
    assert.deepEqual(await reopened.pivot.core.deliver(input), expected);
    assert.deepEqual((await viewOf(reopened.pivot, ticketId)).threads, [startThread, OTHER_THREAD], "one Subscription");
  } finally {
    await reopened.pivot.stop();
  }
});

test("AW9: when Main never links, the Executor gets nothing and the question stays open", TEST_OPTIONS, async () => {
  const exec = execForQuestions(({ first }) => (first ? rep({ state: "blocked", text: "cannot go on", question: BLOCKING_QUESTION }) : undefined));
  await withAttention({ exec }, async (world) => {
    const { pivot, executor, say } = world;
    const { ticketId, startThread } = await world.ticket();
    await settledAndQuiet(world, ticketId, "blocked");
    const calls = exec.calls.length;
    const received = await say(startThread, "thanks, I will think about it");
    await withTimeout(pivot.probe.mainIdle(), "Main to answer");
    assert.equal(executor.deliveries.length, 0);
    assert.equal(exec.calls.length, calls, "no Executor call");
    assert.deepEqual(await questionIds(pivot, ticketId), ["q1"]);
    assert.equal(await statusOf(pivot, ticketId), "blocked");
    assert.deepEqual(await pivot.core.read({ kind: "disposition", source: SOURCE, triggerId: received.triggerId }), {
      kind: "main-session",
      candidates: [ticketId],
      started: [],
      delivered: [],
    });
  });
});

test("AW10: a Resume starts without questions, and the old id is refused", TEST_OPTIONS, async () => {
  const hold = deferred();
  const exec = execForQuestions(async ({ first, last, toolResults, users }) => {
    if (first) return rep({ state: "progress", text: "did the easy part", question: QUESTION });
    if (last.role === "toolResult" && toolResults === 1 && users.length === 1) return rep({ state: "ready", text: resultFor("work"), evidence: "checked" });
    if (last.role === "user" && users.length > 1) await hold.promise;
    return undefined;
  });
  await withAttention({ exec }, async (world) => {
    const { pivot, telemetry, say, executor } = world;
    const { ticketId, startThread } = await world.ticket();
    await telemetry.waitFor(periodsSettled(pivot, ticketId, 1), "the first period to end and seal");
    assert.deepEqual(await questionIds(pivot, ticketId), [], "ready withdrew the question");

    await say(startThread, `PLAIN:${ticketId} one more thing`);
    await withTimeout(executor.whenStarted(2), "the resumed period");
    await telemetry.waitFor(async () => (await pivot.probe.periods(ticketId)).length === 2, "the second period");
    const view = await viewOf(pivot, ticketId);
    assert.deepEqual([view.status, view.questions], ["working", []]);

    const stale = await say(startThread, "answering the old one");
    await rejectsWith(pivot.core.deliver({ ticketId, source: SOURCE, triggerId: stale.triggerId, answers: ["q1"] }), "invalid_input");
    hold.resolve();
    await telemetry.waitFor(periodsSettled(pivot, ticketId, 2), "the second period to end and seal");
  });
});

test("AW11: an answer delivered while the run is still going steers into it; one run, no second period", TEST_OPTIONS, async () => {
  const hold = deferred();
  const exec = asking(hold.promise);
  await withAttention({ exec }, async (world) => {
    const { pivot, telemetry, say, executor } = world;
    const { ticketId, startThread } = await world.ticket();
    await withTimeout(exec.whenCalls(2), "the closing request, held at the gate");
    await waitStatus(pivot, telemetry, ticketId, "attention");

    await say(startThread, `ANSWER:${ticketId} ${ANSWER_TEXT}`);
    await withTimeout(executor.whenDelivered(1), "extension.deliver");
    assert.deepEqual(await questionIds(pivot, ticketId), []);
    hold.resolve();
    await telemetry.waitFor(periodsSettled(pivot, ticketId, 1), "the Ticket to complete and seal");
    assert.equal((await pivot.probe.periods(ticketId)).length, 1);
    assert.equal(countOf(exec.lastRequest(), ANSWER_TEXT), 1);
    assert.equal((await viewOf(pivot, ticketId)).assignments, 1);
  });
});

// The Ticket's state document (open questions, deliveries) is task-scoped and is retired with its period. What a later
// reader needs to measure how long a Ticket waited on a person stays: the Report entry in Main's conversation carries the
// question and effective blocking state, and the Trigger's delivery ledger carries when each answer was handed over.
test("AW-keep: the Report keeps the original card and effective blocking state after the period ends, and the delivery ledger keeps when an answer went in", TEST_OPTIONS, async () => {
  const hold = deferred();
  const exec = execForQuestions(async ({ first, last }) => {
    if (first) return round({ state: "progress", text: "first part", question: QUESTION }, { state: "progress", text: "second part", question: BLOCKING_QUESTION, blocking: true });
    if (last.role === "user") await hold.promise;
    return undefined;
  });
  await withAttention({ exec }, async (world) => {
    const { pivot, telemetry, say, executor } = world;
    const { ticketId, startThread } = await world.ticket();
    await settledAndQuiet(world, ticketId, "blocked");
    const answer = await say(startThread, `ASK:${ticketId}:q2 the blocking one`);
    await withTimeout(executor.whenDelivered(1), "the answer");
    hold.resolve();
    await telemetry.waitFor(periodsSettled(pivot, ticketId, 1), "the Ticket to complete and seal");

    const reports = (await storedEntries(pivot.storage)).filter((entry) => entry.kind === "pivot.report" && (entry.data as { ticketId?: string }).ticketId === ticketId);
    const data = reports.map((entry) => entry.data as Record<string, unknown>);
    assert.deepEqual(
      data.slice(0, 2).map(({ card, blocking }) => ({ card, blocking })),
      [
        { card: { questions: [{ text: QUESTION, id: "q1", blocking: false, input: "long" }] }, blocking: false },
        { card: { questions: [{ text: BLOCKING_QUESTION, id: "q2", blocking: true, input: "long" }] }, blocking: true },
      ],
    );

    for (const row of data) for (const field of ["question", "opened", "openedQuestions", "open", "interview"]) assert.ok(!(field in row), field);
    const trigger = await storedTrigger(pivot.storage, answer.triggerId);
    const delivered = (trigger?.delivered ?? []) as { ticketId: string; at?: number; answers?: string[] }[];
    assert.equal(delivered.length, 1);
    assert.equal(delivered[0]!.ticketId, ticketId);
    assert.deepEqual(delivered[0]!.answers, ["q2"]);
    assert.equal(typeof delivered[0]!.at, "number", "the hand-over time is kept on the session-scoped Trigger");
    // The Ticket's own ledger is gone with its period: this is the only record of the time left. The Report's `at` is
    // when it was accepted, not when Main's queue placed it.
    assert.equal(typeof data[1]!.at, "number");
    assert.ok(delivered[0]!.at! >= (data[1]!.at as number), "answered after the blocking question was accepted");
  });
});

test("AW-keep2: a blocked Report's question is kept as blocking, and a withdrawal keeps its reference and clears the blocking flag", TEST_OPTIONS, async () => {
  const hold = deferred();
  const exec = execForQuestions(async ({ first, last }) => {
    if (first) return round({ state: "blocked", text: "stuck", question: BLOCKING_QUESTION }, { state: "progress", text: "found it myself", withdraw: ["q1"] });
    if (last.role === "user") await hold.promise;
    return undefined;
  });
  await withAttention({ exec }, async (world) => {
    const { pivot } = world;
    const { ticketId } = await world.ticket();
    await withTimeout(world.exec.whenCalls(2), "the Executor's closing request");
    await waitStatus(pivot, world.telemetry, ticketId, "working");
    await withTimeout(pivot.probe.mainIdle(), "Main to finish relaying");
    hold.resolve();
    const data = (await storedEntries(pivot.storage))
      .filter((entry) => entry.kind === "pivot.report" && (entry.data as { ticketId?: string }).ticketId === ticketId)
      .map((entry) => entry.data as Record<string, unknown>);
    assert.deepEqual(
      data.slice(0, 2).map(({ state, blocking, withdrawn, card }) => ({ state, blocking, withdrawn, card })),
      [
        { state: "blocked", blocking: true, withdrawn: undefined, card: { questions: [{ text: BLOCKING_QUESTION, id: "q1", blocking: true, input: "long" }] } },
        { state: "progress", blocking: false, withdrawn: ["q1"], card: undefined },
      ],
    );
  });
});

async function storedEntries(storage: Storage): Promise<EntryRecord[]> {
  const out: EntryRecord[] = [];
  let conversations: Cursor | undefined;
  do {
    const page = await storage.scanConversations({}, 50, conversations, CTX);
    conversations = page.next;
    for (const conversation of page.items) {
      let cursor: Cursor | undefined;
      do {
        const entries = await storage.scanEntries({ conversationId: conversation.id, order: "ascending" }, 200, cursor, CTX);
        cursor = entries.next;
        out.push(...entries.items);
      } while (cursor !== undefined);
    }
  } while (conversations !== undefined);
  return out;
}

async function storedTrigger(storage: Storage, triggerId: string): Promise<Record<string, unknown> | undefined> {
  let cursor: Cursor | undefined;
  do {
    const page = await storage.scanDocuments({ scope: { kind: "session" }, at: "current", kind: "pivot.trigger" }, 100, cursor, CTX);
    cursor = page.next;
    for (const record of page.items) {
      const stored = await storage.document(record.id, "current", CTX);
      const value = stored?.value as Record<string, unknown> | undefined;
      if (value?.triggerId === triggerId) return value;
    }
  } while (cursor !== undefined);
  return undefined;
}
