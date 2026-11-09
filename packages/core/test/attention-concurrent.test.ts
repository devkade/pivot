import assert from "node:assert/strict";
import { test } from "node:test";
import { CoreError } from "../src/errors.ts";
import {
  ANSWER_TEXT,
  askLine,
  BLOCKING_QUESTION,
  countOf,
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
import { postedTexts } from "./follow-kit.ts";
import { parseCandidates } from "./follow-format.ts";
import { deferred, parseTrigger, SOURCE, withTimeout } from "./kit.ts";
import { TEST_OPTIONS } from "./recovery-kit.ts";

const rejectsWith = (promise: Promise<unknown>, code: string) =>
  assert.rejects(promise, (error: unknown) => error instanceof CoreError && error.code === code);

const statusesOf = async ({ pivot }: AttentionWorld): Promise<Record<string, string>> =>
  Object.fromEntries((await pivot.core.read({ kind: "open-tickets" })).map((view) => [view.ticketId, view.status]));

test("CX1: three Tickets read attention, blocked and working at once; answers do not cross", TEST_OPTIONS, async () => {
  const hold = deferred();
  const exec = execForQuestions(async ({ brief, first }) => {
    if (brief === "A" && first) return rep({ state: "progress", text: "a: easy part", question: QUESTION });
    if (brief === "B" && first) return rep({ state: "blocked", text: "b: stuck", question: BLOCKING_QUESTION });
    if (brief === "C" && first) await hold.promise;
    return undefined;
  });
  await withAttention({ exec }, async (world) => {
    const { pivot, telemetry, say } = world;
    const a = await world.ticket("A");
    const b = await world.ticket("B");
    const c = await world.ticket("C");
    await waitStatus(pivot, telemetry, a.ticketId, "attention");
    await waitStatus(pivot, telemetry, b.ticketId, "blocked");
    await withTimeout(pivot.probe.mainIdle(), "Main to finish relaying");
    assert.deepEqual(await statusesOf(world), { [a.ticketId]: "attention", [b.ticketId]: "blocked", [c.ticketId]: "working" });

    await say(a.startThread, `ANSWER:${a.ticketId} ${ANSWER_TEXT}`);
    await telemetry.waitFor(periodsSettled(pivot, a.ticketId, 1), "A to complete and seal");
    assert.deepEqual(await statusesOf(world), { [b.ticketId]: "blocked", [c.ticketId]: "working" }, "B untouched by A's answer");
    assert.deepEqual(await questionIds(pivot, b.ticketId), ["q1"]);

    await say(b.startThread, `ANSWER:${b.ticketId} ${ANSWER_TEXT}`);
    await telemetry.waitFor(periodsSettled(pivot, b.ticketId, 1), "B to complete and seal");
    assert.equal(await statusOf(pivot, a.ticketId), "completed", "A as it was");
    assert.equal(await statusOf(pivot, c.ticketId), "working");
    hold.resolve();
    await telemetry.waitFor(periodsSettled(pivot, c.ticketId, 1), "C to complete and seal");
  });
});

test("CX2: two Tickets of one message share a Thread and both ask: an answer reaches only the Ticket it names", TEST_OPTIONS, async () => {
  const hold = deferred();
  const exec = execForQuestions(async ({ brief, first, last }) => {
    if (first) {
      return brief === "B"
        ? round({ state: "progress", text: "b one", question: "b first?" }, { state: "progress", text: "b two", question: "b second?" })
        : rep({ state: "progress", text: "a one", question: "a first?" });
    }
    if (last.role === "user") await hold.promise;
    return undefined;
  });
  await withAttention({ exec }, async (world) => {
    const { pivot, main, executor, telemetry, say } = world;
    const trigger = await pivot.messenger.emit({ text: "do both", addressed: false });
    const a = await pivot.core.createTicket({ source: SOURCE, triggerId: trigger.triggerId, brief: "A", index: 0 });
    const b = await pivot.core.createTicket({ source: SOURCE, triggerId: trigger.triggerId, brief: "B", index: 1 });
    await executor.whenStarted(2);
    assert.equal(a.startThread, b.startThread, "one shared Thread (S3)");
    await telemetry.waitFor(async () => (await questionIds(pivot, b.ticketId)).length === 2 && (await questionIds(pivot, a.ticketId)).length === 1, "both Tickets' questions");
    await withTimeout(pivot.probe.mainIdle(), "Main to finish relaying");

    const reply = await say(a.startThread, `ANSWER:${b.ticketId} the b answer`);
    await withTimeout(executor.whenDelivered(1), "the answer to B");
    const relay = main.calls.find((last) => parseTrigger(last.text)?.ref.endsWith(reply.triggerId))!;
    const cards = Object.fromEntries(parseCandidates(relay.text).cards.map((card) => [card.ticketId, (card.question ?? []).map((question) => question.id)]));
    assert.deepEqual(cards, { [a.ticketId]: ["q1"], [b.ticketId]: ["q1", "q2"] }, "each card carries its own question ids");
    assert.deepEqual(await questionIds(pivot, b.ticketId), ["q2"]);
    assert.equal(await statusOf(pivot, a.ticketId), "attention", "A stays attention");
    assert.deepEqual(await questionIds(pivot, a.ticketId), ["q1"]);

    const wrong = await say(a.startThread, `ASK:${a.ticketId}:q2 B's id on A`);
    await withTimeout(pivot.probe.mainIdle(), "Main to try it");
    assert.ok(main.deliverResults.at(-1)!.startsWith("invalid_input:"), "the deliver tool result says why");
    assert.equal(executor.deliveries.length, 1, "nothing written for A");
    assert.deepEqual(await questionIds(pivot, a.ticketId), ["q1"]);
    const disposition = await pivot.core.read({ kind: "disposition", source: SOURCE, triggerId: wrong.triggerId });
    assert.deepEqual(disposition && "delivered" in disposition ? disposition.delivered : ["?"], []);
    hold.resolve();
  });
});

test("CX3: an answer racing the Executor's ready: exactly one story, never a closed question without its entry", TEST_OPTIONS, async () => {
  for (const winner of ["ready", "answer"] as const) {
    const hold = deferred();
    const reached = deferred();
    const gate = deferred();
    const exec = execForQuestions(async ({ first, last }) => {
      if (first) return rep({ state: "progress", text: "did the easy part", question: QUESTION });
      if (last.role === "user") await hold.promise;
      return undefined;
    });
    const point = winner === "ready" ? "deliver.before-commit" : "report.before-commit";
    const at = winner === "ready" ? 1 : 2;
    const testHooks = {
      async failpoint(name: string, hit: number) {
        if (name !== point || hit !== at) return;
        reached.resolve();
        await gate.promise;
      },
    };
    await withAttention({ exec, testHooks }, async (world) => {
      const { pivot, executor, telemetry, say } = world;
      const { ticketId, startThread } = await world.ticket();
      await waitStatus(pivot, telemetry, ticketId, "attention");
      await withTimeout(pivot.probe.mainIdle(), "Main to finish relaying");

      if (winner === "ready") {
        await say(startThread, `ANSWER:${ticketId} ${ANSWER_TEXT}`);
        await withTimeout(reached.promise, "the deliver, held before its commit");
        await pivot.core.report({ ticketId, state: "ready", text: "done meanwhile", evidence: "checked" });
        assert.equal(await statusOf(pivot, ticketId), "completed");
        gate.resolve();
        await withTimeout(pivot.probe.mainIdle(), "Main to finish the refused answer");
        assert.ok(world.main.deliverResults.at(-1)!.startsWith("invalid_input:"), "the answer was refused");
        assert.equal(executor.deliveries.length, 0, "the ledger is empty");
      } else {
        const ready = pivot.core.report({ ticketId, state: "ready", text: "done meanwhile", evidence: "checked" });
        await withTimeout(reached.promise, "the ready Report, held before its commit");
        await say(startThread, `ANSWER:${ticketId} ${ANSWER_TEXT}`);
        await withTimeout(executor.whenDelivered(1), "the answer to land first");
        assert.deepEqual(await questionIds(pivot, ticketId), [], "closed in the same commit as its entry");
        gate.resolve();
        assert.deepEqual(await ready, { result: "accepted", stage: "completed" });
        assert.equal(executor.deliveries.length, 1);
      }
      assert.equal(await statusOf(pivot, ticketId), "completed");
      hold.resolve();
      await telemetry.waitFor(periodsSettled(pivot, ticketId, 1), "the Ticket to seal");
    });
  }
});

test("CX4: a plain deliver and an answer at once: the ledger follows the commit order, the question closes once", TEST_OPTIONS, async () => {
  const hold = deferred();
  const exec = execForQuestions(async ({ first, last }) => {
    if (first) return rep({ state: "progress", text: "did the easy part", question: QUESTION });
    if (last.role === "user") await hold.promise;
    return undefined;
  });
  await withAttention({ exec }, async (world) => {
    const { pivot, executor, telemetry, say } = world;
    const { ticketId, startThread } = await world.ticket();
    await waitStatus(pivot, telemetry, ticketId, "attention");
    await withTimeout(pivot.probe.mainIdle(), "Main to finish relaying");

    const plain = await say(startThread, "just a note");
    const answer = await say(startThread, "the real answer");
    const results = await Promise.all([
      pivot.core.deliver({ ticketId, source: SOURCE, triggerId: plain.triggerId }),
      pivot.core.deliver({ ticketId, source: SOURCE, triggerId: answer.triggerId, answers: ["q1"] }),
    ]);
    assert.deepEqual(results, [
      { result: "delivered", ticketId, attached: false },
      { result: "delivered", ticketId, attached: false, answered: ["q1"] },
    ]);
    assert.equal(executor.deliveries.length, 2, "both delivered once");
    const plainAt = executor.deliveries.findIndex((delivery) => delivery.input.includes("just a note"));
    const answerAt = executor.deliveries.findIndex((delivery) => delivery.input.includes("the real answer"));
    assert.deepEqual([plainAt, answerAt].sort(), [0, 1]);
    assert.equal(executor.deliveries[plainAt]!.input.includes("q1"), plainAt < answerAt, "the plain entry lists the question only when it committed first");
    assert.deepEqual(await questionIds(pivot, ticketId), []);
    hold.resolve();
    await telemetry.waitFor(periodsSettled(pivot, ticketId, 1), "the Ticket to complete and seal");
  });
});

test("CX5: two Tickets ask in the same instant: ids, relays and asks stay each Ticket's own", TEST_OPTIONS, async () => {
  const hold = deferred();
  const exec = execForQuestions(async ({ first, last }) => {
    if (first || last.role === "user") await hold.promise;
    return undefined;
  });
  await withAttention({ exec }, async (world) => {
    const { pivot, main, executor, telemetry, say } = world;
    const a = await world.ticket("A");
    const b = await world.ticket("B");
    await Promise.all([
      pivot.core.report({ ticketId: a.ticketId, state: "progress", text: "a part", question: "a question?" }),
      pivot.core.report({ ticketId: b.ticketId, state: "progress", text: "b part", question: "b question?" }),
    ]);
    await withTimeout(main.whenRelays(2), "both relays");
    await withTimeout(pivot.probe.mainIdle(), "Main to ask both");
    assert.deepEqual((await viewOf(pivot, a.ticketId)).questions.map((question) => question.text), ["a question?"]);
    assert.deepEqual((await viewOf(pivot, b.ticketId)).questions.map((question) => question.text), ["b question?"]);
    for (const [target, text] of [[a, "a question?"], [b, "b question?"]] as const) {
      assert.equal(countOf(postedTexts(pivot, target.startThread), askLine("q1", text)), 1, "asked once in its own thread");
    }
    assert.equal(main.relays().filter((relay) => relay.ticketId === a.ticketId).length, 1);
    assert.equal(main.relays().filter((relay) => relay.ticketId === b.ticketId).length, 1);

    await say(a.startThread, `ANSWER:${a.ticketId} for a`);
    await say(b.startThread, `ANSWER:${b.ticketId} for b`);
    await withTimeout(executor.whenDelivered(2), "both answers");
    assert.equal(executor.deliveries.filter((delivery) => delivery.ticketId === a.ticketId).length, 1);
    assert.equal(executor.deliveries.filter((delivery) => delivery.ticketId === b.ticketId).length, 1);
    assert.deepEqual(await statusesOf(world), { [a.ticketId]: "working", [b.ticketId]: "working" });
    hold.resolve();
    await telemetry.waitFor(periodsSettled(pivot, a.ticketId, 1), "A to seal");
    await telemetry.waitFor(periodsSettled(pivot, b.ticketId, 1), "B to seal");
  });
});

test("CX6: aborting A while B is Blocked: B goes on and completes, A refuses answers and shows no questions", TEST_OPTIONS, async () => {
  const exec = execForQuestions(({ brief, first }) => {
    if (brief === "A" && first) return rep({ state: "progress", text: "a part", question: QUESTION });
    if (brief === "B" && first) return rep({ state: "blocked", text: "b stuck", question: BLOCKING_QUESTION });
    return undefined;
  });
  await withAttention({ exec }, async (world) => {
    const { pivot, main, telemetry, say } = world;
    const a = await world.ticket("A");
    const b = await world.ticket("B");
    await waitStatus(pivot, telemetry, a.ticketId, "attention");
    await waitStatus(pivot, telemetry, b.ticketId, "blocked");
    await withTimeout(pivot.probe.mainIdle(), "Main to finish relaying");
    await pivot.probe.abortTicket(a.ticketId);
    await waitStatus(pivot, telemetry, a.ticketId, "stopped");

    const tried = await say(a.startThread, `ASK:${a.ticketId}:q1 try`);
    await withTimeout(pivot.probe.mainIdle(), "Main to try it");
    assert.ok(main.deliverResults.at(-1)!.startsWith("ticket_stopped:"), "refused");
    const relay = main.calls.find((last) => parseTrigger(last.text)?.ref.endsWith(tried.triggerId))!;
    assert.deepEqual(parseCandidates(relay.text).cards.find((card) => card.ticketId === a.ticketId)?.question, undefined, "the stopped card shows no questions");

    await say(b.startThread, `ANSWER:${b.ticketId} ${ANSWER_TEXT}`);
    await telemetry.waitFor(periodsSettled(pivot, b.ticketId, 1), "B to complete and seal");
    await telemetry.waitFor(async () => countOf(postedTexts(pivot, b.startThread), resultFor("B")) > 0, "B's result");
    assert.equal(countOf(postedTexts(pivot, b.startThread), a.ticketId), 0, "B's thread has nothing about A");
  });
});

test("CX7: a Resume of an ended Ticket leaves another Ticket's open question alone", TEST_OPTIONS, async () => {
  const hold = deferred();
  const exec = execForQuestions(async ({ brief, first, last, users }) => {
    if (brief === "A" && first) return rep({ state: "ready", text: resultFor("A"), evidence: "checked" });
    if (brief === "B" && first) return rep({ state: "progress", text: "b part", question: QUESTION });
    if (brief === "A" && last.role === "user" && users.length > 1) await hold.promise;
    return undefined;
  });
  await withAttention({ exec }, async (world) => {
    const { pivot, executor, telemetry, say } = world;
    const a = await world.ticket("A");
    const b = await world.ticket("B");
    await telemetry.waitFor(periodsSettled(pivot, a.ticketId, 1), "A to complete and seal");
    await waitStatus(pivot, telemetry, b.ticketId, "attention");
    await withTimeout(pivot.probe.mainIdle(), "Main to finish relaying");

    await say(a.startThread, `PLAIN:${a.ticketId} one more thing`);
    await withTimeout(executor.whenStarted(3), "the resumed period");
    await telemetry.waitFor(async () => (await pivot.probe.periods(a.ticketId)).length === 2, "A's second period");
    const resumed = await viewOf(pivot, a.ticketId);
    assert.deepEqual([resumed.status, resumed.questions], ["working", []]);
    const other = await viewOf(pivot, b.ticketId);
    assert.deepEqual([other.status, other.questions.map((question) => question.id)], ["attention", ["q1"]]);
    hold.resolve();
    await telemetry.waitFor(periodsSettled(pivot, a.ticketId, 2), "A's second period to seal");
  });
});
