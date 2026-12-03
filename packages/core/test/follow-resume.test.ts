import assert from "node:assert/strict";
import { test } from "node:test";
import { deferred, observedTelemetry, withPivot, withTimeout, subscriptionsOf } from "./kit.ts";
import { countIn, deliverInput, execForFollowUps, mainForFollowUps, newTicket, periodsSettled, post, postedTexts, RESULT1, RESULT2, withFollow } from "./follow-kit.ts";
import { profileExecutor, TEST_OPTIONS } from "./recovery-kit.ts";
import { holdAt, hooksOf } from "./stop-kit.ts";
import { SOURCE } from "./kit.ts";
import { CoreError } from "../src/errors.ts";
import { deliverKeyOf } from "../src/ids.ts";

const FOLLOW = "also add the second part";

test("RS1: a follow-up to a Completed ticket resumes it in the same Executor conversation (A1)", TEST_OPTIONS, async () => {
  const hold = deferred();
  const main = mainForFollowUps();
  const exec = execForFollowUps({ gates: { 1: hold.promise } });
  const executor = profileExecutor({ submit: true });
  const telemetry = observedTelemetry();
  await withPivot({ main, exec, executor: executor.extension, telemetry }, async (pivot) => {
    const { ticketId, startThread, trigger: first } = await newTicket(pivot, () => executor.whenStarted(1));
    await telemetry.waitFor(periodsSettled(pivot, ticketId, 1), "the first period to end and seal");
    assert.equal(await pivot.probe.sealed(ticketId), true);

    const follow = await post(pivot, startThread, `FOLLOW: ${FOLLOW}`);
    await telemetry.waitEnded("pivot.deliver");
    await withTimeout(executor.whenStarted(2), "the second extension.start");
    await withTimeout(exec.whenCalls(2), "the Executor's resume run, held at the gate");

    assert.deepEqual(await pivot.probe.periods(ticketId), [
      { reason: "start", hasPrev: false, status: "completed" },
      { reason: "resume", hasPrev: true, status: "open" },
    ]);
    assert.equal(await pivot.probe.sealed(ticketId), false, "the conversation is unsealed while the new period is open");
    assert.deepEqual(
      executor.starts.map((assignment) => [assignment.ticketId, assignment.number, assignment.reason]),
      [
        [ticketId, 1, "start"],
        [ticketId, 2, "resume"],
      ],
    );
    assert.ok(executor.starts[1]!.brief.includes(FOLLOW), "the follow-up is the resume Assignment's brief");
    assert.deepEqual(await pivot.core.read({ kind: "disposition", source: SOURCE, triggerId: follow.triggerId }), {
      kind: "main-session",
      candidates: [ticketId],
      started: [],
      delivered: [ticketId],
    });
    const open = await pivot.core.read({ kind: "ticket", ticketId });
    assert.equal(open?.stage, "open");
    assert.equal(open?.brief, "work");
    assert.deepEqual(await pivot.core.read({ kind: "open-tickets" }), [open]);

    hold.resolve();
    await telemetry.waitFor(periodsSettled(pivot, ticketId, 2), "the resumed period to end and seal");
    assert.deepEqual(await pivot.probe.periods(ticketId), [
      { reason: "start", hasPrev: false, status: "completed" },
      { reason: "resume", hasPrev: true, status: "completed" },
    ]);
    const ended = await pivot.core.read({ kind: "ticket", ticketId });
    assert.equal(ended?.stage, "completed");
    assert.equal(ended?.assignments, 2);
    assert.equal(ended?.outcome?.text, RESULT2);
    assert.equal(ended?.ticketId, ticketId);

    const request = exec.lastRequest();
    assert.equal(request.filter((text) => text === "work").length, 1, "the first brief is still in the conversation");
    assert.equal(countIn(request, FOLLOW), 1, "the follow-up reached the same conversation once");
    assert.ok(first.triggerId !== follow.triggerId);

    // Main's calls: report 1 (reply, ok), the follow-up (deliver, reply, ok), report 2 (reply, ok); the 7th is the last tool result.
    await withTimeout(main.whenCalls(7), "Main to relay both results");
    const posts = postedTexts(pivot, startThread);
    assert.equal(countIn(posts, RESULT1), 1, JSON.stringify(posts));
    assert.equal(countIn(posts, RESULT2), 1, JSON.stringify(posts));
  });
});

const OTHER = "fake:thread:other";

test("RS2: a Dropped ticket resumes and completes (stages dropped, open, completed)", TEST_OPTIONS, async () => {
  const hold = deferred();
  await withFollow({ first: "dropped", gates: { 1: hold.promise } }, async ({ pivot, exec, executor, telemetry }) => {
    const { ticketId, startThread } = await newTicket(pivot, () => executor.whenStarted(1));
    await telemetry.waitFor(periodsSettled(pivot, ticketId, 1), "the first period to end and seal");
    const stages = [(await pivot.core.read({ kind: "ticket", ticketId }))?.stage];

    await post(pivot, startThread, `FOLLOW: ${FOLLOW}`);
    await telemetry.waitEnded("pivot.deliver");
    await withTimeout(exec.whenCalls(2), "the resumed run, held at the gate");
    stages.push((await pivot.core.read({ kind: "ticket", ticketId }))?.stage);

    hold.resolve();
    await telemetry.waitFor(periodsSettled(pivot, ticketId, 2), "the resumed period to end and seal");
    const view = await pivot.core.read({ kind: "ticket", ticketId });
    stages.push(view?.stage);
    assert.deepEqual(stages, ["dropped", "open", "completed"]);
    assert.equal(view?.outcome?.text, RESULT2);
    assert.deepEqual((await pivot.probe.periods(ticketId)).map((period) => period.status), ["dropped", "completed"]);
  });
});

test("RS3: deliver waits for the period to settle after a ready result, then resumes", TEST_OPTIONS, async () => {
  const seal = holdAt("settle.before-seal");
  const resume = deferred();
  let waited = false;
  const testHooks = {
    async failpoint(name: Parameters<typeof seal.check>[0], count: number) {
      await seal.check(name, count);
      // Let the in-memory transaction reach its wait before releasing the seal.
      if (name === "deliver.before-commit") setImmediate(seal.release);
      if (name === "deliver.after-wait") waited = true;
    },
  };
  await withFollow({ gates: { 1: resume.promise }, testHooks }, async ({ pivot, executor, telemetry }) => {
    try {
      const { ticketId, startThread } = await newTicket(pivot, () => executor.whenStarted(1));
      await withTimeout(seal.reached, "the first period to reach settle.before-seal");
      assert.equal((await pivot.core.read({ kind: "ticket", ticketId }))?.stage, "completed", "the result is recorded");
      assert.deepEqual(await pivot.probe.periods(ticketId), [{ reason: "start", hasPrev: false, status: "open" }]);

      const trigger = await post(pivot, startThread, "more please");
      const result = await pivot.core.deliver(deliverInput(ticketId, trigger));
      assert.deepEqual(result, { result: "resumed", ticketId, attached: false });
      assert.equal(telemetry.endedCount("pivot.deliver.wait"), 1);
      assert.equal(waited, true, "deliver waited for the first period to settle");
      assert.deepEqual(await pivot.probe.periods(ticketId), [
        { reason: "start", hasPrev: false, status: "completed" },
        { reason: "resume", hasPrev: true, status: "open" },
      ]);
      await withTimeout(executor.whenStarted(2), "the second extension.start");
      assert.equal(await pivot.probe.sealed(ticketId), false, "never sealed under the open period");

      resume.resolve();
      await telemetry.waitFor(periodsSettled(pivot, ticketId, 2), "the resumed period to end and seal");
    } finally {
      seal.release();
      resume.resolve();
    }
  });
});

test("RS3b: when the wait is longer than resumeWaitMs the call rejects unavailable and writes nothing; the repeat resumes", TEST_OPTIONS, async () => {
  const seal = holdAt("settle.before-seal");
  await withFollow({ testHooks: hooksOf(seal), resumeWaitMs: 25 }, async ({ pivot, executor, telemetry }) => {
    try {
      const { ticketId, startThread } = await newTicket(pivot, () => executor.whenStarted(1));
      await withTimeout(seal.reached, "the first period to reach settle.before-seal");
      const trigger = await post(pivot, startThread, "more please");

      await assert.rejects(
        pivot.core.deliver(deliverInput(ticketId, trigger)),
        (error: unknown) => error instanceof CoreError && error.code === "unavailable" && error.retryable,
      );
      assert.equal(telemetry.endedCount("pivot.deliver.wait"), 1);
      assert.equal((await pivot.probe.periods(ticketId)).length, 1, "nothing was written");
      const disposition = await pivot.core.read({ kind: "disposition", source: SOURCE, triggerId: trigger.triggerId });
      assert.deepEqual(disposition?.kind === "main-session" ? disposition.delivered : undefined, []);

      seal.release();
      await telemetry.waitFor(periodsSettled(pivot, ticketId, 1), "the first period to end and seal");
      assert.deepEqual(await pivot.core.deliver(deliverInput(ticketId, trigger)), { result: "resumed", ticketId, attached: false });
      await telemetry.waitFor(periodsSettled(pivot, ticketId, 2), "the resumed period to end and seal");
    } finally {
      seal.release();
    }
  });
});

test("V7: a Resume can settle while the start phase's delivery drive waits for the lock", TEST_OPTIONS, async () => {
  const start = holdAt("ticket.after-start-commit");
  const deliver = holdAt("deliver.before-commit");
  await withFollow({ testHooks: hooksOf(start, deliver), resumeWaitMs: 200 }, async ({ pivot, telemetry }) => {
    try {
      const { ticketId, startThread } = await newTicket(pivot, () => withTimeout(start.reached, "the start commit"));
      const trigger = await post(pivot, startThread, "resume after ready");
      const pending = pivot.core.deliver(deliverInput(ticketId, trigger));
      await withTimeout(deliver.reached, "deliver to take the Ticket lock");
      assert.equal((await pivot.core.report({ ticketId, state: "ready", text: RESULT1, evidence: "done" })).result, "accepted");
      start.release();
      deliver.release();
      assert.deepEqual(await pending, { result: "resumed", ticketId, attached: false });
      await telemetry.waitFor(periodsSettled(pivot, ticketId, 2), "the resumed period to end");
    } finally {
      start.release();
      deliver.release();
    }
  });
});

test("RS4: resuming twice gives three periods in one chain, assignments 3, and a sealed conversation after each end", TEST_OPTIONS, async () => {
  await withFollow({}, async ({ pivot, exec, executor, telemetry }) => {
    const { ticketId, startThread } = await newTicket(pivot, () => executor.whenStarted(1));
    await telemetry.waitFor(periodsSettled(pivot, ticketId, 1), "the first period to end and seal");
    for (const period of [2, 3]) {
      await post(pivot, startThread, `FOLLOW: part ${period}`);
      await telemetry.waitEnded("pivot.deliver", period - 1);
      await telemetry.waitFor(periodsSettled(pivot, ticketId, period), `period ${period} to end and seal`);
    }
    assert.deepEqual(await pivot.probe.periods(ticketId), [
      { reason: "start", hasPrev: false, status: "completed" },
      { reason: "resume", hasPrev: true, status: "completed" },
      { reason: "resume", hasPrev: true, status: "completed" },
    ]);
    assert.deepEqual(executor.starts.map((assignment) => assignment.number), [1, 2, 3], "every Assignment has its own key");
    assert.equal((await pivot.core.read({ kind: "ticket", ticketId }))?.assignments, 3);
    assert.equal(exec.calls.length, 3, "one Report request per period, with no closing request");
    assert.equal(await pivot.probe.sealed(ticketId), true);
  });
});

test("RS5: the same Trigger delivered twice at once to an ended ticket resumes it once (I8)", TEST_OPTIONS, async () => {
  await withFollow({}, async ({ pivot, executor, telemetry }) => {
    const { ticketId, startThread } = await newTicket(pivot, () => executor.whenStarted(1));
    await telemetry.waitFor(periodsSettled(pivot, ticketId, 1), "the first period to end and seal");
    const trigger = await post(pivot, startThread, "more please");

    const both = await Promise.all([pivot.core.deliver(deliverInput(ticketId, trigger)), pivot.core.deliver(deliverInput(ticketId, trigger))]);
    assert.deepEqual(both, [
      { result: "resumed", ticketId, attached: false },
      { result: "resumed", ticketId, attached: false },
    ]);
    await telemetry.waitFor(periodsSettled(pivot, ticketId, 2), "the resumed period to end and seal");
    assert.equal(executor.starts.length, 2);
  });
});

test("RS6: a second Trigger delivered right after a Resume joins the new period through the ledger, after start", TEST_OPTIONS, async () => {
  const hold = deferred();
  await withFollow({ gates: { 1: hold.promise } }, async ({ pivot, executor, telemetry }) => {
    const { ticketId, startThread } = await newTicket(pivot, () => executor.whenStarted(1));
    await telemetry.waitFor(periodsSettled(pivot, ticketId, 1), "the first period to end and seal");
    const first = await post(pivot, startThread, "more please");
    const second = await post(pivot, startThread, "and one more thing");

    assert.equal((await pivot.core.deliver(deliverInput(ticketId, first))).result, "resumed");
    assert.equal((await pivot.core.deliver(deliverInput(ticketId, second))).result, "delivered");
    await withTimeout(executor.whenDelivered(1), "extension.deliver");
    assert.deepEqual(executor.order, ["start:1", "start:2", `deliver:${deliverKeyOf(SOURCE, second.triggerId)}`]);
    assert.equal((await pivot.probe.periods(ticketId)).length, 2);

    hold.resolve();
    await telemetry.waitFor(periodsSettled(pivot, ticketId, 2), "the resumed period to end and seal");
  });
});

test("RS7: the report of a resumed period names the Start Thread, the Attached Thread and the thread of the latest message", TEST_OPTIONS, async () => {
  await withFollow({}, async ({ pivot, main, executor, telemetry }) => {
    const { ticketId, startThread } = await newTicket(pivot, () => executor.whenStarted(1));
    await telemetry.waitFor(periodsSettled(pivot, ticketId, 1), "the first period to end and seal");

    await post(pivot, OTHER, `LINK: continue this one {thread:${startThread}}`);
    await telemetry.waitEnded("pivot.deliver");
    await telemetry.waitFor(periodsSettled(pivot, ticketId, 2), "the resumed period to end and seal");
    // Main's calls: report 1 (reply, ok), the link (deliver, reply, ok), report 2 (reply, ok).
    await withTimeout(main.whenCalls(7), "Main to see the second report");

    const relay = main.calls.find((last) => last.text.startsWith("[report ticket") && last.text.includes(RESULT2))!;
    const lines = relay.text.split("\n");
    const view = await pivot.core.read({ kind: "ticket", ticketId });
    assert.equal(lines[0], `[report ticket ${view!.displayId}] state: ready; reply in thread ${startThread}`, "the header names the Ticket as a person reads it");
    assert.equal(lines.at(-1), `threads: start ${startThread}; attached ${OTHER}; latest message from ${OTHER}`);
    assert.deepEqual(view?.threads, [startThread, OTHER]);
  });
});

test("RS8: open-tickets lists the ticket again after a Resume and its Subscriptions are unchanged", TEST_OPTIONS, async () => {
  const hold = deferred();
  await withFollow({ gates: { 1: hold.promise } }, async ({ pivot, executor, telemetry }) => {
    const { ticketId, startThread } = await newTicket(pivot, () => executor.whenStarted(1));
    await telemetry.waitFor(periodsSettled(pivot, ticketId, 1), "the first period to end and seal");
    assert.deepEqual(await pivot.core.read({ kind: "open-tickets" }), []);

    await post(pivot, startThread, `FOLLOW: ${FOLLOW}`);
    await telemetry.waitEnded("pivot.deliver");
    await withTimeout(executor.whenStarted(2), "the second extension.start");
    const open = await pivot.core.read({ kind: "open-tickets" });
    assert.deepEqual(open.map((view) => view.ticketId), [ticketId]);
    assert.deepEqual(subscriptionsOf(await pivot.core.read({ kind: "thread", threadKey: startThread as never })), { threadKey: startThread, tickets: [ticketId] });

    hold.resolve();
    await telemetry.waitFor(periodsSettled(pivot, ticketId, 2), "the resumed period to end and seal");
    assert.deepEqual(await pivot.core.read({ kind: "open-tickets" }), []);
  });
});
