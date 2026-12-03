import assert from "node:assert/strict";
import { test } from "node:test";
import { questionIds, waitStatus } from "../attention-kit.ts";
import { CoreError } from "../../src/errors.ts";
import { deliverInput, periodsSettled, post, postedTexts } from "../follow-kit.ts";
import { deferred, withTimeout } from "../kit.ts";
import { TEST_OPTIONS } from "../recovery-kit.ts";
import { holdAt, modelCalls, openTicket, periodIs, reportsPlan, resume, resumedTicket, withStop } from "../stop-kit.ts";

const stoppedError = (error: unknown) => error instanceof CoreError && error.code === "ticket_stopped" && !error.retryable;

test("SR1: stopping a resumed Ticket really stops its run (the roadmap check)", TEST_OPTIONS, async () => {
  const gate = deferred();
  await withStop({ gates: { 1: gate.promise } }, async (world) => {
    const { pivot, executor, exec } = world;
    const { ticketId, startThread } = await resumedTicket(world);
    assert.equal(await pivot.probe.sealed(ticketId), false, "the Resume unsealed the reused lane");
    assert.deepEqual((await pivot.probe.periods(ticketId)).map((period) => period.status), ["completed", "open"]);
    await pivot.probe.mainIdle();
    const posts = postedTexts(pivot, startThread).length;
    const calls = modelCalls(exec);
    const submissions = [...executor.submissions];
    const run = executor.runs.at(-1)!;

    assert.deepEqual(await pivot.core.stop({ ticketId }), { result: "stopped", ticketId });
    // The gate is still closed: only Conversation.abort on the lane (owned by the first, ended period) can have ended this run.
    const outcome = await withTimeout(run.outcome, "the resumed run to end by the stop");
    assert.deepEqual(outcome, { status: "aborted", reported: false });
    assert.equal(await pivot.probe.sealed(ticketId), true);
    assert.deepEqual(await pivot.probe.periods(ticketId), [
      { reason: "start", hasPrev: false, status: "completed" },
      { reason: "resume", hasPrev: true, status: "stopped" },
    ]);

    gate.resolve();
    await exec.whenReturned(calls);
    assert.equal(modelCalls(exec), calls, "no model call after the stop (A1, A2)");
    assert.deepEqual(executor.submissions, submissions, "the lane received nothing after the stop");
    const trigger = await post(pivot, startThread, "and once more");
    await assert.rejects(pivot.core.deliver(deliverInput(ticketId, trigger)), stoppedError);
    await pivot.probe.mainIdle();
    // Main answers the person's new message with reply (mainForFollowUps' default branch); nothing of the stopped
    // Ticket's own work is posted after the stop.
    assert.deepEqual(postedTexts(pivot, startThread).slice(posts), ["ok"], "only Main's answer to the new message");
  });
});

test("SR2: a Ticket resumed twice: only the third period changes state", TEST_OPTIONS, async () => {
  const gate = deferred();
  await withStop({ from: { index: 2, until: gate.promise } }, async (world) => {
    const { pivot, executor, exec, telemetry } = world;
    const { ticketId, startThread } = await openTicket(world);
    await telemetry.waitFor(periodsSettled(pivot, ticketId, 1), "period 1 to seal");
    await resume(pivot, ticketId, startThread, "second round");
    await telemetry.waitFor(periodsSettled(pivot, ticketId, 2), "period 2 to seal");
    await resume(pivot, ticketId, startThread, "third round");
    await exec.whenCalls(3);
    const run = executor.runs.at(-1)!;
    const calls = modelCalls(exec);

    assert.deepEqual(await pivot.core.stop({ ticketId }), { result: "stopped", ticketId });
    assert.deepEqual(await withTimeout(run.outcome, "the third run to end"), { status: "aborted", reported: false });
    assert.equal(await pivot.probe.sealed(ticketId), true);
    assert.deepEqual((await pivot.probe.periods(ticketId)).map((period) => period.status), ["completed", "completed", "stopped"]);
    gate.resolve();
    await exec.whenReturned(calls);
    assert.equal(modelCalls(exec), calls);
    assert.deepEqual(executor.stops, [ticketId]);
  });
});

test("SR3: stopping a Resume period before its start phase ran never unseals the lane (X-6)", TEST_OPTIONS, async () => {
  const start = holdAt("ticket.before-start-commit", 2);
  const laneAborted = holdAt("stop.after-conversation-abort");
  await withStop({ holds: [start, laneAborted] }, async (world) => {
    const { pivot, executor, exec, telemetry } = world;
    const { ticketId, startThread } = await openTicket(world);
    await telemetry.waitFor(periodsSettled(pivot, ticketId, 1), "period 1 to seal");
    await resume(pivot, ticketId, startThread, "a follow-up that must never arrive");
    await withTimeout(start.reached, "the Resume start phase");
    const calls = modelCalls(exec);
    const starts = executor.starts.length;

    const stopping = pivot.core.stop({ ticketId });
    await withTimeout(laneAborted.reached, "the stop's extension and lane steps");
    start.release();
    laneAborted.release();
    assert.deepEqual(await stopping, { result: "stopped", ticketId });
    assert.equal(await pivot.probe.sealed(ticketId), true, "the lane stays sealed");
    assert.equal(executor.starts.length, starts, "extension.start was not called for the Resume Assignment");
    assert.equal(executor.deliveries.length, 0);
    assert.equal(modelCalls(exec), calls);
    assert.equal(exec.requests.flat().some((text) => text.includes("a follow-up that must never arrive")), false, "the follow-up never reached the Executor");
  });
});

test("SR4: stopping a Resume period that is blocked on a question: nothing can answer it", TEST_OPTIONS, async () => {
  await withStop({ plan: reportsPlan({ state: "ready", text: "first result", evidence: "e" }, { state: "blocked", text: "need the data range" }) }, async (world) => {
    const { pivot, telemetry } = world;
    const { ticketId, startThread } = await openTicket(world);
    await telemetry.waitFor(periodsSettled(pivot, ticketId, 1), "period 1 to seal");
    await resume(pivot, ticketId, startThread);
    await waitStatus(pivot, telemetry, ticketId, "blocked");
    const [question] = await questionIds(pivot, ticketId);
    assert.ok(question);

    assert.deepEqual(await pivot.core.stop({ ticketId }), { result: "stopped", ticketId });
    await periodIs(world, ticketId, "stopped");
    const view = await pivot.core.read({ kind: "ticket", ticketId });
    assert.deepEqual(view?.questions, []);
    const trigger = await post(pivot, startThread, "the range is 2020 to 2024");
    await assert.rejects(pivot.core.deliver({ ...deliverInput(ticketId, trigger), answers: [question!] }), stoppedError);
  });
});
