import assert from "node:assert/strict";
import { test } from "node:test";
import { CoreError } from "../../src/errors.ts";
import { viewOf } from "../attention-kit.ts";
import { deliverInput, post, postedTexts } from "../follow-kit.ts";
import { deferred, SOURCE, withTimeout } from "../kit.ts";
import { TEST_OPTIONS } from "../recovery-kit.ts";
import { failThenReady, holdAt, latestReportIs, modelCalls, openTicket, periodIs, RESULT1, withStop } from "../stop-kit.ts";

const stoppedError = (error: unknown) => error instanceof CoreError && error.code === "ticket_stopped" && !error.retryable;
const countOf = (texts: readonly string[], needle: string) => texts.filter((text) => text === needle).length;

test("RC1: stop vs ready, ready first: already_ended, the Ticket completes, the RESULT is posted once", TEST_OPTIONS, async () => {
  const before = holdAt("stop.before-commit");
  const gate = deferred();
  await withStop({ gates: { 0: gate.promise }, holds: [before] }, async (world) => {
    const { pivot, executor, telemetry } = world;
    const { ticketId, startThread } = await openTicket(world);
    await world.exec.whenCalls(1);

    const stopping = pivot.core.stop({ ticketId });
    await withTimeout(before.reached, "the stop at its first point");
    gate.resolve();
    await telemetry.waitFor(async () => (await viewOf(pivot, ticketId)).stage === "completed", "the ready result to be recorded");
    before.release();

    assert.deepEqual(await stopping, { result: "already_ended", ticketId, status: "completed" });
    await periodIs(world, ticketId, "completed");
    await telemetry.waitFor(async () => countOf(postedTexts(pivot, startThread), RESULT1) === 1, "the RESULT to be posted");
    await pivot.probe.mainIdle();
    assert.equal(countOf(postedTexts(pivot, startThread), RESULT1), 1);
    assert.deepEqual(executor.stops, []);
  });
});

test("RC2: stop first, ready second: the Report is ignored, no RESULT is posted, the Ticket is Stopped", TEST_OPTIONS, async () => {
  const report = holdAt("report.before-commit");
  const intent = holdAt("stop.after-intent-commit");
  await withStop({ holds: [report, intent] }, async (world) => {
    const { pivot, executor } = world;
    const { ticketId, startThread } = await openTicket(world);
    await withTimeout(report.reached, "the ready Report, before its commit");

    const stopping = pivot.core.stop({ ticketId });
    await withTimeout(intent.reached, "the intent commit");
    report.release();
    const outcome = await withTimeout(executor.runs[0]!.outcome, "the run to end");
    assert.equal(outcome.reported, false, "the Report was not accepted");
    intent.release();

    assert.deepEqual(await stopping, { result: "stopped", ticketId });
    assert.equal((await viewOf(pivot, ticketId)).stage, "stopped");
    await pivot.probe.mainIdle();
    assert.equal(countOf(postedTexts(pivot, startThread), RESULT1), 0, "no RESULT was posted");
    assert.equal((await viewOf(pivot, ticketId)).outcome, undefined);
  });
});

test("RC3: stop vs a live deliver, deliver first: the run gets the follow-up, then the stop", TEST_OPTIONS, async () => {
  const gate = deferred();
  const handed = holdAt("deliver.after-commit");
  await withStop({ from: { index: 0, until: gate.promise }, holds: [handed] }, async (world) => {
    const { pivot, executor } = world;
    const { ticketId, startThread } = await openTicket(world);
    await world.exec.whenCalls(1);
    const trigger = await post(pivot, startThread, "also check the edge case");

    const delivering = pivot.core.deliver(deliverInput(ticketId, trigger));
    await withTimeout(handed.reached, "the deliver commit");
    const stopping = pivot.core.stop({ ticketId });
    handed.release();

    assert.equal((await delivering).result, "delivered");
    assert.deepEqual(await stopping, { result: "stopped", ticketId });
    assert.equal(executor.deliveries.length, 1, "the extension got the delivery once");
    assert.equal(executor.order.filter((entry) => entry.startsWith("deliver:")).length, 1);
    assert.ok(executor.order.indexOf("stop") > executor.order.findIndex((entry) => entry.startsWith("deliver:")), "the stop came after the delivery");
    gate.resolve();
  });
});

test("RC4: stop first, then the same deliver: ticket_stopped, and nothing was written", TEST_OPTIONS, async () => {
  const gate = deferred();
  await withStop({ from: { index: 0, until: gate.promise } }, async (world) => {
    const { pivot, executor } = world;
    const { ticketId, startThread } = await openTicket(world);
    await world.exec.whenCalls(1);
    const trigger = await post(pivot, startThread, "also check the edge case");
    assert.deepEqual(await pivot.core.stop({ ticketId }), { result: "stopped", ticketId });

    await assert.rejects(pivot.core.deliver(deliverInput(ticketId, trigger)), stoppedError);
    const disposition = await pivot.core.read({ kind: "disposition", source: SOURCE, triggerId: trigger.triggerId });
    assert.deepEqual(disposition?.kind === "main-session" ? disposition.delivered : undefined, []);
    assert.equal(executor.deliveries.length, 0);
    assert.deepEqual((await pivot.core.read({ kind: "thread", threadKey: startThread as never }))?.tickets, [ticketId]);
    gate.resolve();
  });
});

test("RC5: stop vs a Resume waiting for the previous period to settle: the stop stops the NEW period", TEST_OPTIONS, async () => {
  const seal = holdAt("settle.before-seal");
  const locked = holdAt("deliver.before-commit");
  await withStop({ holds: [seal, locked] }, async (world) => {
    const { pivot, executor } = world;
    const { ticketId, startThread } = await openTicket(world);
    await withTimeout(seal.reached, "the previous period at its seal");
    const trigger = await post(pivot, startThread, "one more thing");

    const delivering = pivot.core.deliver(deliverInput(ticketId, trigger));
    await withTimeout(locked.reached, "the deliver holding the Ticket lock");
    const stopping = pivot.core.stop({ ticketId });
    locked.release();
    seal.release();

    assert.equal((await delivering).result, "resumed");
    assert.deepEqual(await stopping, { result: "stopped", ticketId });
    await periodIs(world, ticketId, "stopped");
    assert.deepEqual((await pivot.probe.periods(ticketId)).map((period) => [period.reason, period.status]), [
      ["start", "completed"],
      ["resume", "stopped"],
    ]);
    assert.equal(await pivot.probe.sealed(ticketId), true);
    assert.deepEqual(executor.stops, [ticketId]);
  });
});

test("RC6: stop vs retry, both orders", TEST_OPTIONS, async () => {
  const gate = deferred();
  await withStop({ plan: failThenReady(), from: { index: 2, until: gate.promise } }, async (world) => {
    const { pivot, executor } = world;
    const { ticketId } = await openTicket(world);
    await latestReportIs(world, ticketId, "failed");
    assert.deepEqual(await pivot.core.stop({ ticketId }), { result: "stopped", ticketId });
    await assert.rejects(pivot.core.retry({ ticketId }), stoppedError);
    assert.equal(executor.starts.filter((assignment) => assignment.reason === "retry").length, 0);
  });

  const queued = holdAt("retry.after-commit");
  await withStop({ plan: failThenReady(), from: { index: 2, until: gate.promise }, holds: [queued] }, async (world) => {
    const { pivot, executor } = world;
    const { ticketId } = await openTicket(world);
    await latestReportIs(world, ticketId, "failed");

    const retrying = pivot.core.retry({ ticketId });
    await withTimeout(queued.reached, "the retry commit");
    const stopping = pivot.core.stop({ ticketId });
    queued.release();

    assert.deepEqual(await retrying, { result: "retried", ticketId, assignment: 2 });
    assert.deepEqual(await stopping, { result: "stopped", ticketId });
    assert.equal(executor.starts.filter((assignment) => assignment.reason === "retry").length, 1, "the retry started at most once");
    assert.equal((await viewOf(pivot, ticketId)).stage, "stopped");
  });
  gate.resolve();
});

test("RC7: a nudge submitted while the stop is deciding adds nothing to the lane", TEST_OPTIONS, async () => {
  const gate = deferred();
  const intent = holdAt("stop.after-intent-commit");
  await withStop({ from: { index: 0, until: gate.promise }, holds: [intent] }, async (world) => {
    const { pivot, executor, exec } = world;
    const { ticketId } = await openTicket(world);
    await exec.whenCalls(1);
    const stopping = pivot.core.stop({ ticketId });
    await withTimeout(intent.reached, "the intent commit");
    const submissions = executor.submissions.length;
    const requests = exec.requests.length;

    assert.deepEqual(await pivot.probe.submitLate(ticketId, "are you still there?"), { status: "aborted", reported: false });
    assert.equal(executor.submissions.length, submissions);
    intent.release();
    await stopping;
    gate.resolve();
    assert.equal(exec.requests.length, requests);
    assert.equal(modelCalls(exec), requests);
  });
});
