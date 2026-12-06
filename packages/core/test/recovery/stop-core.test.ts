import assert from "node:assert/strict";
import { test } from "node:test";
import { QUESTION, statusOf, viewOf, waitStatus } from "../attention-kit.ts";
import { CoreError } from "../../src/errors.ts";
import { deliverInput, postedTexts, post } from "../follow-kit.ts";
import { deferred, SOURCE, withTimeout } from "../kit.ts";
import { TEST_OPTIONS } from "../recovery-kit.ts";
import {
  conversationCount,
  createOnly,
  faultedTicket,
  holdAt,
  lastPeriod,
  modelCalls,
  openTicket,
  periodIs,
  reportsPlan,
  resume,
  withStop,
} from "../stop-kit.ts";

const code = (expected: string, retryable = false) => (error: unknown) => error instanceof CoreError && error.code === expected && error.retryable === retryable;

test("SA1: stop an open Ticket whose run is in flight: sealed at the intent commit, the run ends without a second model call, nothing posted", TEST_OPTIONS, async () => {
  const gate = deferred();
  const intent = holdAt("stop.after-intent-commit");
  await withStop({ gates: { 0: gate.promise }, holds: [intent] }, async (world) => {
    const { pivot, executor } = world;
    const { ticketId, startThread } = await openTicket(world);
    await world.exec.whenCalls(1);
    await pivot.probe.mainIdle();
    const posts = postedTexts(pivot, startThread).length;

    const stopping = pivot.core.stop({ ticketId });
    await withTimeout(intent.reached, "the intent commit");
    assert.equal(await pivot.probe.sealed(ticketId), true, "the lane is sealed by the intent commit");
    assert.equal((await viewOf(pivot, ticketId)).stage, "open", "Stopped is visible only once the task ended");

    gate.resolve();
    const outcome = await withTimeout(executor.runs[0]!.outcome, "the sealed run to end");
    assert.equal(outcome.reported, false);
    assert.equal(modelCalls(world.exec), 1, "no model request after the intent commit (A1)");

    intent.release();
    assert.deepEqual(await stopping, { result: "stopped", ticketId });
    const view = await viewOf(pivot, ticketId);
    assert.equal(view.stage, "stopped");
    assert.equal(view.status, "stopped");
    assert.deepEqual(view.questions, []);
    assert.equal((await lastPeriod(pivot, ticketId))?.status, "stopped");
    assert.deepEqual(executor.stops, [ticketId]);
    assert.deepEqual(await pivot.probe.submitLate(ticketId, "late"), { status: "aborted", reported: false });
    assert.equal(modelCalls(world.exec), 1);
    await pivot.probe.mainIdle();
    assert.equal(postedTexts(pivot, startThread).length, posts, "the core posted nothing for the stop");
  });
});

test("SA2: stop twice, in sequence and at once: one stop, one aborted task, no second effect", TEST_OPTIONS, async () => {
  const gate = deferred();
  await withStop({ from: { index: 0, until: gate.promise } }, async (world) => {
    const { pivot, executor } = world;
    const first = await openTicket(world);
    assert.deepEqual(await pivot.core.stop({ ticketId: first.ticketId }), { result: "stopped", ticketId: first.ticketId });
    assert.deepEqual(await pivot.core.stop({ ticketId: first.ticketId }), { result: "already_stopped", ticketId: first.ticketId });
    assert.deepEqual(executor.stops, [first.ticketId]);

    const second = await pivot.messenger.emit({ text: "second", addressed: false });
    const { ticketId } = await pivot.core.createTicket({ source: SOURCE, triggerId: second.triggerId, brief: "second work" });
    await executor.whenStarted(2);
    const both = await Promise.all([pivot.core.stop({ ticketId }), pivot.core.stop({ ticketId })]);
    assert.deepEqual(both.map((result) => result.result).sort(), ["already_stopped", "stopped"]);
    assert.deepEqual(executor.stops, [first.ticketId, ticketId]);
    assert.deepEqual((await pivot.probe.periods(ticketId)).map((period) => period.status), ["stopped"]);
    gate.resolve();
  });
});

const VARIANTS = [
  { name: "working", status: "working", plan: undefined },
  { name: "attention", status: "attention", plan: reportsPlan({ state: "progress", text: "halfway", question: QUESTION }) },
  { name: "blocked", status: "blocked", plan: reportsPlan({ state: "blocked", text: "need input" }) },
  { name: "idle", status: "idle", plan: reportsPlan({ state: "idle", text: "waiting for the data" }) },
] as const;

test("SA3: stop in each open status ends Stopped with no questions and relays nothing", TEST_OPTIONS, async () => {
  for (const variant of VARIANTS) {
    const gate = deferred();
    await withStop(variant.plan ? { plan: variant.plan } : { from: { index: 0, until: gate.promise } }, async (world) => {
      const { pivot, telemetry, main } = world;
      const { ticketId } = await openTicket(world);
      if (variant.name === "working") await world.exec.whenCalls(1);
      else await waitStatus(pivot, telemetry, ticketId, variant.status);
      assert.equal(await statusOf(pivot, ticketId), variant.status, variant.name);
      await pivot.probe.mainIdle();
      const relays = main.calls.length;

      assert.deepEqual(await pivot.core.stop({ ticketId }), { result: "stopped", ticketId }, variant.name);
      const view = await viewOf(pivot, ticketId);
      assert.equal(view.status, "stopped", variant.name);
      assert.deepEqual(view.questions, [], variant.name);
      await pivot.probe.mainIdle();
      assert.equal(main.calls.length, relays, `${variant.name}: the stop relayed nothing to Main`);
      gate.resolve();
    });
  }
});

test("SA4: stop on a Completed, a Dropped, a failed, a faulted and a recorded-but-unsettled Ticket changes nothing", TEST_OPTIONS, async () => {
  await withStop({}, async (world) => {
    const { pivot, telemetry, executor } = world;
    const { ticketId, startThread } = await openTicket(world);
    await periodIs(world, ticketId, "completed");
    await telemetry.waitFor(async () => await pivot.probe.sealed(ticketId), "the lane to seal");
    assert.deepEqual(await pivot.core.stop({ ticketId }), { result: "already_ended", ticketId, status: "completed" });
    assert.deepEqual((await pivot.probe.periods(ticketId)).map((period) => period.status), ["completed"]);
    assert.equal(await pivot.probe.sealed(ticketId), true);
    assert.deepEqual(executor.stops, []);
    await resume(pivot, ticketId, startThread);
    await telemetry.waitFor(async () => (await pivot.probe.periods(ticketId)).length === 2, "the Resume period");
  });

  await withStop({ plan: reportsPlan({ state: "dropped", text: "nothing to do here" }) }, async (world) => {
    const { pivot, executor } = world;
    const { ticketId } = await openTicket(world);
    await periodIs(world, ticketId, "dropped");
    assert.deepEqual(await pivot.core.stop({ ticketId }), { result: "already_ended", ticketId, status: "dropped" });
    assert.deepEqual(executor.stops, []);
  });

  await withStop({ plan: reportsPlan({ state: "failed", text: "could not do it" }) }, async (world) => {
    const { pivot, executor } = world;
    const { ticketId } = await openTicket(world);
    await periodIs(world, ticketId, "failed");
    assert.deepEqual(await pivot.core.stop({ ticketId }), { result: "already_ended", ticketId, status: "failed" });
    assert.deepEqual(executor.stops, []);
  });

  const story = await faultedTicket();
  const { pivot: faulted } = await story.open();
  try {
    assert.deepEqual(await faulted.core.stop({ ticketId: story.ticketId }), { result: "already_ended", ticketId: story.ticketId, status: "faulted" });
    assert.deepEqual((await faulted.probe.periods(story.ticketId)).map((period) => period.status), ["faulted"]);
    assert.deepEqual(story.executor.stops, []);
  } finally {
    await faulted.stop();
  }

  const seal = holdAt("settle.before-seal");
  await withStop({ holds: [seal] }, async (world) => {
    const { pivot, executor } = world;
    const { ticketId } = await openTicket(world);
    await withTimeout(seal.reached, "the settle phase");
    assert.deepEqual(await pivot.core.stop({ ticketId }), { result: "already_ended", ticketId, status: "completed" });
    assert.deepEqual(executor.stops, []);
    seal.release();
    await periodIs(world, ticketId, "completed");
    assert.equal((await viewOf(pivot, ticketId)).stage, "completed");
  });
});

test("SA5: unknown, empty and malformed ids are refused and write nothing", TEST_OPTIONS, async () => {
  await withStop({}, async ({ pivot }) => {
    await assert.rejects(pivot.core.stop({ ticketId: "nope" }), code("unknown_ticket"));
    await assert.rejects(pivot.core.stop({ ticketId: "" }), code("invalid_input"));
    await assert.rejects(pivot.core.stop({ ticketId: 42 as never }), code("invalid_input"));
    await assert.rejects(pivot.core.stop(undefined as never), code("invalid_input"));
    assert.deepEqual(await pivot.core.read({ kind: "open-tickets" }), []);
  });
});

test("SA6: a foreign abort leaves the lane unsealed; stop answers already_stopped and still seals it", TEST_OPTIONS, async () => {
  const gate = deferred();
  await withStop({ from: { index: 0, until: gate.promise } }, async (world) => {
    const { pivot, executor } = world;
    const { ticketId } = await openTicket(world);
    await world.exec.whenCalls(1);
    await pivot.probe.abortTicket(ticketId);
    await periodIs(world, ticketId, "stopped");
    assert.equal(await pivot.probe.sealed(ticketId), false, "a foreign abort seals nothing");
    assert.deepEqual(executor.stops, []);

    assert.deepEqual(await pivot.core.stop({ ticketId }), { result: "already_stopped", ticketId });
    assert.equal(await pivot.probe.sealed(ticketId), true);
    assert.deepEqual(executor.stops, [ticketId]);
    assert.deepEqual(await pivot.core.stop({ ticketId }), { result: "already_stopped", ticketId });
    assert.deepEqual(executor.stops, [ticketId], "a second stop touches nothing");
    gate.resolve();
  });
});

test("SA7: after the intent commit nothing new reaches the Executor or Main (X-3)", TEST_OPTIONS, async () => {
  const gate = deferred();
  const intent = holdAt("stop.after-intent-commit");
  await withStop({ from: { index: 0, until: gate.promise }, holds: [intent] }, async (world) => {
    const { pivot, executor, main, exec } = world;
    const { ticketId, startThread } = await openTicket(world);
    await exec.whenCalls(1);
    const trigger = await post(pivot, startThread, "please also do this");
    await pivot.probe.mainIdle();
    const relays = main.calls.length;
    const requests = exec.requests.length;
    const starts = executor.starts.length;

    const stopping = pivot.core.stop({ ticketId });
    await withTimeout(intent.reached, "the intent commit");
    assert.deepEqual(await pivot.core.report({ ticketId, state: "ready", text: "late result", evidence: "none" }), { result: "ignored", stage: "stopped" });
    assert.deepEqual(await pivot.probe.submitLate(ticketId, "a nudge"), { status: "aborted", reported: false });
    const deliver = pivot.core.deliver(deliverInput(ticketId, trigger)).then(() => "delivered", (error: unknown) => error);
    const retry = pivot.core.retry({ ticketId }).then(() => "retried", (error: unknown) => error);

    intent.release();
    assert.deepEqual(await stopping, { result: "stopped", ticketId });
    assert.ok(code("ticket_stopped")(await deliver), "deliver was refused");
    assert.ok(code("ticket_stopped")(await retry), "retry was refused");
    gate.resolve();
    await pivot.probe.mainIdle();
    assert.equal(main.calls.length, relays, "nothing was relayed to Main");
    assert.equal(exec.requests.length, requests, "no model request");
    assert.equal(executor.starts.length, starts);
    assert.equal(executor.deliveries.length, 0);
    assert.deepEqual(executor.submissions, ["assign:1"], "the lane received no further submission");
    assert.deepEqual(await pivot.core.read({ kind: "disposition", source: SOURCE, triggerId: trigger.triggerId }).then((d) => (d?.kind === "main-session" ? d.delivered : undefined)), []);
  });
});

test("SA8: stop while the start phase is held before its commit: no conversation, no start, no model call (A4)", TEST_OPTIONS, async () => {
  const start = holdAt("ticket.before-start-commit");
  const laneAborted = holdAt("stop.after-conversation-abort");
  await withStop({ holds: [start, laneAborted] }, async (world) => {
    const { pivot, executor, exec } = world;
    const before = await conversationCount(pivot.storage);
    const { ticketId } = await createOnly(pivot);
    await withTimeout(start.reached, "the start phase");

    const stopping = pivot.core.stop({ ticketId });
    await withTimeout(laneAborted.reached, "the stop's extension and lane steps");
    start.release();
    laneAborted.release();
    assert.deepEqual(await stopping, { result: "stopped", ticketId });
    assert.deepEqual((await pivot.probe.periods(ticketId)).map((period) => period.status), ["stopped"]);
    assert.equal(await conversationCount(pivot.storage), before, "no Executor conversation was created");
    assert.equal(executor.conversations.length, 0);
    assert.equal(executor.starts.length, 0, "extension.start was never called");
    assert.equal(modelCalls(exec), 0);
    assert.deepEqual(executor.stops, [ticketId]);
  });
});

test("SA9: a stop whose task does not end in time rejects unavailable; repeating it after the release finishes", TEST_OPTIONS, async () => {
  const start = holdAt("ticket.before-start-commit");
  await withStop({ holds: [start], stopWaitMs: 50 }, async (world) => {
    const { pivot } = world;
    const { ticketId } = await createOnly(pivot);
    await withTimeout(start.reached, "the start phase");
    await assert.rejects(pivot.core.stop({ ticketId }), code("unavailable", true));
    start.release();
    await periodIs(world, ticketId, "stopped");
    assert.deepEqual(await pivot.core.stop({ ticketId }), { result: "already_stopped", ticketId });
  });
});
