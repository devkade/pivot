import assert from "node:assert/strict";
import { test } from "node:test";
import { QUESTION, round, viewOf, waitStatus } from "../attention-kit.ts";
import { CoreError } from "../../src/errors.ts";
import { deferred, withTimeout } from "../kit.ts";
import { TEST_OPTIONS } from "../recovery-kit.ts";
import {
  conversationCount,
  createOnly,
  failThenReady,
  FAILURE_TEXT,
  faultedTicket,
  holdAt,
  latestReportIs,
  openTicket,
  periodIs,
  reportsPlan,
  RETRY_RESULT,
  withStop,
  type StopWorld,
  type WorldOptions,
} from "../stop-kit.ts";

const code = (expected: string) => (error: unknown) => error instanceof CoreError && error.code === expected && !error.retryable;
const retryStarts = (world: Pick<StopWorld, "executor">) => world.executor.starts.filter((assignment) => assignment.reason === "retry");

test("RT1: a failed Report, then retry: a retry Assignment on the same conversation, and the Ticket completes", TEST_OPTIONS, async () => {
  await withStop({ plan: failThenReady() }, async (world) => {
    const { pivot, executor } = world;
    const { ticketId } = await openTicket(world);
    await latestReportIs(world, ticketId, "failed");
    const conversations = await conversationCount(pivot.storage);

    assert.deepEqual(await pivot.core.retry({ ticketId }), { result: "retried", ticketId, assignment: 2 });
    const started = executor.starts.at(-1)!;
    assert.equal(started.reason, "retry");
    assert.equal(started.number, 2);
    assert.ok(started.brief.length > 0);
    assert.ok(started.brief.includes(FAILURE_TEXT), "the failed Report's text travels as data");
    assert.equal((await viewOf(pivot, ticketId)).assignments, 2);
    assert.equal(await conversationCount(pivot.storage), conversations, "the same conversation, never a fresh one");

    await periodIs(world, ticketId, "completed");
    const view = await viewOf(pivot, ticketId);
    assert.equal(view.stage, "completed");
    assert.equal(view.outcome?.text, RETRY_RESULT);
    assert.equal(view.assignments, 2);
  });
});

test("V4: retry does not start after a ready result is recorded", TEST_OPTIONS, async () => {
  const retry = holdAt("retry.after-commit");
  const seal = holdAt("settle.before-seal");
  await withStop({ plan: failThenReady(), holds: [retry, seal] }, async (world) => {
    const { pivot } = world;
    const { ticketId } = await openTicket(world);
    await latestReportIs(world, ticketId, "failed");
    const pending = pivot.core.retry({ ticketId });
    try {
      await withTimeout(retry.reached, "the retry commit");
      await pivot.core.report({ ticketId, state: "ready", text: "the original run finished", evidence: "done" });
      await withTimeout(seal.reached, "the recorded result to reach settle");
      retry.release();
      await pending;
      assert.deepEqual(retryStarts(world), [], "a decided period must not start another Assignment");
    } finally {
      retry.release();
      seal.release();
      await pending;
    }
  });
});

async function refused(options: WorldOptions, ready: (world: StopWorld, ticketId: string) => Promise<void>, status: string, release?: () => void) {
  await withStop(options, async (world) => {
    const { pivot, executor } = world;
    const { ticketId } = await openTicket(world);
    try {
      await ready(world, ticketId);
      const before = await viewOf(pivot, ticketId);
      const starts = executor.starts.length;
      assert.deepEqual(await pivot.core.retry({ ticketId }), { result: "not_retryable", ticketId, status }, status);
      assert.deepEqual(await viewOf(pivot, ticketId), before, `${status}: nothing was written`);
      assert.equal(executor.starts.length, starts, `${status}: no Assignment started`);
    } finally {
      release?.();
    }
  });
}

test("RT2: retry is refused while working, waiting for a person, idle, ended or already decided; Stopped and unknown ids are errors", TEST_OPTIONS, async () => {
  const gate = deferred();
  await refused({ from: { index: 0, until: gate.promise } }, (world) => world.exec.whenCalls(1), "working", gate.resolve);
  await refused({ plan: reportsPlan({ state: "progress", text: "halfway", question: QUESTION }) }, (w, id) => waitStatus(w.pivot, w.telemetry, id, "attention"), "attention");
  await refused({ plan: reportsPlan({ state: "blocked", text: "need input" }) }, (w, id) => waitStatus(w.pivot, w.telemetry, id, "blocked"), "blocked");
  await refused({ plan: reportsPlan({ state: "idle", text: "waiting" }) }, (w, id) => waitStatus(w.pivot, w.telemetry, id, "idle"), "idle");
  await refused({}, (w, id) => periodIs(w, id, "completed"), "completed");
  await refused({ plan: reportsPlan({ state: "dropped", text: "nothing to do" }) }, (w, id) => periodIs(w, id, "dropped"), "dropped");
  const seal = holdAt("settle.before-seal");
  await refused({ holds: [seal] }, () => withTimeout(seal.reached, "the settle phase"), "completed", seal.release);

  const hold = deferred();
  await withStop({ from: { index: 0, until: hold.promise } }, async (world) => {
    const { pivot } = world;
    const { ticketId } = await openTicket(world);
    await pivot.core.stop({ ticketId });
    await assert.rejects(pivot.core.retry({ ticketId }), code("ticket_stopped"));
    await assert.rejects(pivot.core.retry({ ticketId: "nope" }), code("unknown_ticket"));
    await assert.rejects(pivot.core.retry({ ticketId: "" }), code("invalid_input"));
    hold.resolve();
  });
});

test("RT3: retry is idempotent until something is reported; numbers only grow (I20)", TEST_OPTIONS, async () => {
  const gate = deferred();
  await withStop({ plan: reportsPlan({ state: "failed", text: "first failure" }, { state: "failed", text: "second failure" }), from: { index: 2, until: gate.promise } }, async (world) => {
    const { pivot, telemetry } = world;
    const { ticketId } = await openTicket(world);
    await latestReportIs(world, ticketId, "failed");

    assert.deepEqual(await pivot.core.retry({ ticketId }), { result: "retried", ticketId, assignment: 2 });
    assert.deepEqual(await pivot.core.retry({ ticketId }), { result: "retried", ticketId, assignment: 2 });
    const both = await Promise.all([pivot.core.retry({ ticketId }), pivot.core.retry({ ticketId })]);
    assert.deepEqual(both.map((result) => (result.result === "retried" ? result.assignment : undefined)), [2, 2]);
    assert.equal(retryStarts(world).length, 1, "one extension.start for the retry");

    gate.resolve();
    await telemetry.waitFor(async () => (await viewOf(pivot, ticketId)).latestReport?.text === "second failure", "the second failure");
    assert.deepEqual(await pivot.core.retry({ ticketId }), { result: "retried", ticketId, assignment: 3 });
    assert.deepEqual(retryStarts(world).map((assignment) => assignment.number), [2, 3]);
  });
});

test("RT4: a start that throws becomes a failed Report, and retry then starts it", TEST_OPTIONS, async () => {
  await withStop({}, async (world) => {
    const { pivot, executor, main, telemetry } = world;
    executor.failStart(new Error("start refused"));
    const { ticketId } = await createOnly(pivot);
    await latestReportIs(world, ticketId, "failed");

    assert.deepEqual(await pivot.core.retry({ ticketId }), { result: "retried", ticketId, assignment: 2 });
    assert.deepEqual(executor.starts.map((assignment) => [assignment.reason, assignment.number]), [["retry", 2]]);
    await periodIs(world, ticketId, "completed");
    await telemetry.waitFor(async () => {
      await pivot.probe.mainIdle();
      return main.calls.some((last) => /^\[report ticket \S+\] state: ready/.test(last.text));
    }, "the result to reach Main");
    assert.equal(main.calls.filter((last) => /^\[report ticket \S+\] state: failed/.test(last.text)).length, 1, "one failed relay");
  });
});

test("RT5: retry of a faulted Ticket starts a new period with reason retry on the reused lane", TEST_OPTIONS, async () => {
  const hold = deferred();
  const story = await faultedTicket({ hold: hold.promise });
  const { pivot } = await story.open();
  try {
    const { ticketId, executor } = story;
    assert.deepEqual(await pivot.core.retry({ ticketId }), { result: "retried", ticketId, assignment: 2 });
    const started = await executor.whenAssignment((assignment) => assignment.reason === "retry");
    assert.equal(started.number, 2);
    assert.ok(started.brief.length > 0);
    assert.deepEqual(await pivot.probe.periods(ticketId), [
      { reason: "start", hasPrev: false, status: "faulted" },
      { reason: "retry", hasPrev: true, status: "open" },
    ]);
    assert.equal(await pivot.probe.sealed(ticketId), false, "the lane was unsealed for the new period");
    assert.deepEqual(await pivot.core.retry({ ticketId }), { result: "retried", ticketId, assignment: 2 }, "a repeat before any Report returns the same number");
    assert.equal(retryStarts({ executor }).filter((assignment) => assignment.number === 2).length, 1);
  } finally {
    hold.resolve();
    await pivot.stop();
  }
});

test("RT6: a faulted period that had a retry numbers its retry after the counter, never repeating 2 (D8)", TEST_OPTIONS, async () => {
  const hold = deferred();
  const story = await faultedTicket({ retried: true, hold: hold.promise });
  const { pivot } = await story.open();
  try {
    const { ticketId, executor, exec } = story;
    const result = await pivot.core.retry({ ticketId });
    assert.equal(result.result, "retried");
    const number = result.result === "retried" ? result.assignment : 0;
    assert.ok(number >= 3, `the new Assignment is ${number}`);
    assert.notEqual(number, 2);
    await executor.whenAssignment((assignment) => assignment.reason === "retry" && assignment.number === number);
    await exec.whenCalls(4);
    assert.ok(executor.submissions.includes(`assign:${number}`), "the extension started a run under a new key");
  } finally {
    hold.resolve();
    await pivot.stop();
  }
});

test("RT7: a retry closes no question and leaves the status as the table says", TEST_OPTIONS, async () => {
  const gate = deferred();
  await withStop(
    { plan: reportsPlan(round({ state: "progress", text: "halfway", question: QUESTION }, { state: "failed", text: "gave up" })), from: { index: 2, until: gate.promise } },
    async (world) => {
      const { pivot, telemetry } = world;
      const { ticketId } = await openTicket(world);
      await latestReportIs(world, ticketId, "failed");
      await waitStatus(pivot, telemetry, ticketId, "attention");
      const questions = (await viewOf(pivot, ticketId)).questions;
      assert.equal(questions.length, 1);

      assert.deepEqual(await pivot.core.retry({ ticketId }), { result: "retried", ticketId, assignment: 2 });
      const after = await viewOf(pivot, ticketId);
      assert.deepEqual(after.questions, questions, "the open question is still open");
      assert.equal(after.status, "attention");
      gate.resolve();
    },
  );

});
