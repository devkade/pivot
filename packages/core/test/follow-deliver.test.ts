import assert from "node:assert/strict";
import { test } from "node:test";
import type { ExecutorExtension, Trigger } from "@pivot/extension-api";
import { CoreError } from "../src/errors.ts";
import { deliverKeyOf } from "../src/ids.ts";
import {
  ACK,
  countIn,
  deliverInput,
  FOLLOW_MARKER,
  newTicket,
  OTHER_THREAD,
  periodsSettled,
  post,
  postedTexts,
  RESULT1,
  RESULT2,
  withFollow,
} from "./follow-kit.ts";
import { call, deferred, observedTelemetry, say, scripted, SOURCE, startPivot, withTimeout } from "./kit.ts";
import { profileExecutor, TEST_OPTIONS } from "./recovery-kit.ts";
import { mainForFollowUps } from "./follow-kit.ts";

const FOLLOW = "also add the second part";

const rejectsWith = (promise: Promise<unknown>, code: string) =>
  assert.rejects(promise, (error: unknown) => error instanceof CoreError && error.code === code);

test("DL1: a follow-up reaches the running Executor once, and Main acknowledges it", TEST_OPTIONS, async () => {
  const hold = deferred();
  await withFollow({ gates: { 0: hold.promise } }, async ({ pivot, exec, executor, telemetry }) => {
    const { ticketId, startThread } = await newTicket(pivot, () => executor.whenStarted(1));
    await withTimeout(exec.whenCalls(1), "the Executor's first model call, held at the gate");

    const follow = await post(pivot, startThread, `FOLLOW: ${FOLLOW}`);
    await telemetry.waitEnded("pivot.deliver");
    await withTimeout(executor.whenDelivered(1), "extension.deliver");
    await withTimeout(pivot.probe.mainIdle(), "Main to finish its turn");

    assert.equal(executor.deliveries.length, 1);
    assert.equal(executor.deliveries[0]!.ticketId, ticketId);
    assert.equal(executor.deliveries[0]!.key, deliverKeyOf(SOURCE, follow.triggerId));
    assert.ok(executor.deliveries[0]!.input.includes(FOLLOW));
    assert.deepEqual(await pivot.core.read({ kind: "disposition", source: SOURCE, triggerId: follow.triggerId }), {
      kind: "main-session",
      candidates: [ticketId],
      started: [],
      delivered: [ticketId],
    });
    assert.deepEqual(await pivot.probe.periods(ticketId), [{ reason: "start", hasPrev: false, status: "open" }]);
    assert.equal((await pivot.core.read({ kind: "ticket", ticketId }))?.assignments, 1);
    assert.equal(countIn(postedTexts(pivot, startThread), ACK), 1, "Main replied in the thread");

    hold.resolve();
    await telemetry.waitFor(periodsSettled(pivot, ticketId, 1), "the period to end and seal");
    assert.equal(countIn(exec.lastRequest(), FOLLOW), 1, "the Executor's next request carries the follow-up once");
  });
});

test("DL2: the same delivery repeated, or made twice at once, hands over once", TEST_OPTIONS, async () => {
  const hold = deferred();
  await withFollow({ gates: { 0: hold.promise } }, async ({ pivot, exec, executor, telemetry }) => {
    const { ticketId, startThread } = await newTicket(pivot, () => executor.whenStarted(1));
    await withTimeout(exec.whenCalls(1), "the Executor's first model call");

    const first = await post(pivot, startThread, `more: ${FOLLOW}`);
    const once = await pivot.core.deliver(deliverInput(ticketId, first));
    assert.deepEqual(once, { result: "delivered", ticketId, attached: false });
    assert.deepEqual(await pivot.core.deliver(deliverInput(ticketId, first)), once);

    const second = await post(pivot, startThread, "and another thing");
    const both = await Promise.all([pivot.core.deliver(deliverInput(ticketId, second)), pivot.core.deliver(deliverInput(ticketId, second))]);
    assert.deepEqual(both[0], both[1]);
    await withTimeout(executor.whenDelivered(2), "both follow-up handoffs");
    assert.deepEqual(
      executor.deliveries.map((delivery) => delivery.key),
      [deliverKeyOf(SOURCE, first.triggerId), deliverKeyOf(SOURCE, second.triggerId)],
      "one extension.deliver per Trigger, in order",
    );
    assert.equal((await pivot.probe.periods(ticketId)).length, 1);

    hold.resolve();
    await telemetry.waitFor(periodsSettled(pivot, ticketId, 1), "the period to end and seal");
    assert.equal(countIn(exec.lastRequest(), FOLLOW), 1);
    assert.equal(countIn(exec.lastRequest(), "and another thing"), 1);
  });
});

test("DL3: a follow-up joins the running generation at its next request (steer, A2)", TEST_OPTIONS, async () => {
  const hold = deferred();
  await withFollow({ gates: { 0: hold.promise } }, async ({ pivot, exec, executor, telemetry }) => {
    const { ticketId, startThread } = await newTicket(pivot, () => executor.whenStarted(1));
    await withTimeout(exec.whenCalls(1), "the Executor's first model call, held at the gate");

    const follow = await post(pivot, startThread, "joins the run");
    await pivot.core.deliver(deliverInput(ticketId, follow));
    await withTimeout(executor.whenDelivered(1), "the follow-up handoff");
    hold.resolve();
    await telemetry.waitFor(periodsSettled(pivot, ticketId, 1), "the period to end and seal");

    assert.equal(exec.calls[1]!.role, "user", "the second request of the same run ends with the follow-up, not a tool result");
    assert.ok(exec.calls[1]!.text.includes("joins the run"));
    assert.equal((await pivot.probe.periods(ticketId)).length, 1, "no later run was needed");
  });
});

test("DL4: a follow-up that arrives before extension.start is handed over after it", TEST_OPTIONS, async () => {
  const reached = deferred();
  const hold = deferred();
  await withFollow(
    {
      testHooks: {
        async failpoint(name) {
          if (name !== "ticket.after-start-commit") return;
          reached.resolve();
          await hold.promise;
        },
      },
    },
    async ({ pivot, executor, telemetry }) => {
      const { ticketId, startThread } = await newTicket(pivot, async () => {
        await withTimeout(reached.promise, "the start commit");
      });
      const follow = await post(pivot, startThread, `FOLLOW: ${FOLLOW}`);
      await telemetry.waitEnded("pivot.deliver");
      assert.deepEqual(executor.order, [], "the extension has not been called yet");
      assert.deepEqual((await pivot.core.read({ kind: "disposition", source: SOURCE, triggerId: follow.triggerId }))?.kind, "main-session");

      hold.resolve();
      await withTimeout(executor.whenDelivered(1), "extension.deliver");
      assert.deepEqual(executor.order, ["start:1", `deliver:${deliverKeyOf(SOURCE, follow.triggerId)}`]);
      await telemetry.waitFor(periodsSettled(pivot, ticketId, 1), "the period to end and seal");
    },
  );
});

test("DL5: bad input is rejected and writes nothing", TEST_OPTIONS, async () => {
  const hold = deferred();
  await withFollow({ gates: { 0: hold.promise } }, async ({ pivot, executor }) => {
    const { ticketId, startThread } = await newTicket(pivot, () => executor.whenStarted(1));
    const trigger = await post(pivot, startThread, "just chatting");

    await rejectsWith(pivot.core.deliver({ ticketId: "", source: SOURCE, triggerId: trigger.triggerId }), "invalid_input");
    await rejectsWith(pivot.core.deliver({ ticketId, source: SOURCE, triggerId: "" }), "invalid_input");
    await rejectsWith(
      pivot.core.deliver({ ticketId, source: SOURCE, triggerId: trigger.triggerId, attachThread: "yes" as unknown as boolean }),
      "invalid_input",
    );
    await rejectsWith(pivot.core.deliver({ ticketId, source: SOURCE, triggerId: "never-received" }), "unknown_trigger");
    await rejectsWith(pivot.core.deliver(deliverInput("0000000000000000", trigger)), "unknown_ticket");

    assert.equal(executor.deliveries.length, 0);
    assert.equal((await pivot.probe.periods(ticketId)).length, 1);
    const disposition = await pivot.core.read({ kind: "disposition", source: SOURCE, triggerId: trigger.triggerId });
    assert.deepEqual(disposition?.kind === "main-session" ? disposition.delivered : undefined, []);
    hold.resolve();
  });
});

test("DL6a: deliver confirms the committed Trigger while the Executor handoff is blocked", TEST_OPTIONS, async () => {
  const hold = deferred();
  const releaseHandoff = deferred();
  const handing = deferred();
  await withFollow({
    gates: { 0: hold.promise },
    testHooks: {
      async failpoint(name) {
        if (name !== "deliver.after-commit") return;
        handing.resolve();
        await releaseHandoff.promise;
      },
    },
  }, async ({ pivot, executor, telemetry }) => {
    const { ticketId, startThread } = await newTicket(pivot, () => executor.whenStarted(1));
    const follow = await post(pivot, startThread, `more: ${FOLLOW}`);
    const delivering = pivot.core.deliver(deliverInput(ticketId, follow));
    try {
      await withTimeout(handing.promise, "the committed delivery");
      assert.deepEqual(await withTimeout(delivering, "the delivery acknowledgement", 500), { result: "delivered", ticketId, attached: false });
      await telemetry.waitEnded("pivot.deliver.commit");
      assert.equal(executor.deliveries.length, 0);
      const disposition = await pivot.core.read({ kind: "disposition", source: SOURCE, triggerId: follow.triggerId });
      assert.deepEqual(disposition?.kind === "main-session" ? disposition.delivered : undefined, [ticketId]);
    } finally {
      releaseHandoff.resolve();
      await withTimeout(executor.whenDelivered(1), "the Executor handoff");
      hold.resolve();
    }
    await telemetry.waitEnded("pivot.deliver.handoff");
  });
});

test("DL6: a rejected handoff posts one failure in the Trigger thread and a repeat can still hand over", TEST_OPTIONS, async () => {
  const hold = deferred();
  const reports: { kind: string; error: unknown }[] = [];
  await withFollow({ gates: { 0: hold.promise }, onReport: (report) => void reports.push(report) }, async ({ pivot, exec, executor, telemetry }) => {
    const { ticketId, startThread } = await newTicket(pivot, () => executor.whenStarted(1));
    await withTimeout(exec.whenCalls(1), "the Executor's first model call");
    const follow = await post(pivot, OTHER_THREAD, `more: ${FOLLOW}`);

    executor.failDeliver(new Error("extension is down"), new Error("still down"));
    assert.deepEqual(await pivot.core.deliver(deliverInput(ticketId, follow)), { result: "delivered", ticketId, attached: false });
    const failure = "The Executor could not confirm receipt of this follow-up.";
    await telemetry.waitFor(async () => countIn(postedTexts(pivot, OTHER_THREAD), failure) === 1, "the handoff failure to be posted");
    assert.equal(countIn(postedTexts(pivot, startThread), failure), 0);
    assert.equal(reports.length, 1);
    assert.equal(reports[0]!.kind, "extension_error");
    assert.match((reports[0]!.error as Error).message, /extension is down/);
    assert.equal(executor.deliveries.length, 0);

    assert.deepEqual(await pivot.core.deliver(deliverInput(ticketId, follow)), { result: "delivered", ticketId, attached: false });
    await telemetry.waitEnded("pivot.deliver.handoff", 2);
    assert.equal(reports.length, 2);
    assert.equal(executor.deliveries.length, 0);
    assert.equal(countIn(postedTexts(pivot, OTHER_THREAD), failure), 1);

    assert.deepEqual(await pivot.core.deliver(deliverInput(ticketId, follow)), { result: "delivered", ticketId, attached: false });
    await withTimeout(executor.whenDelivered(1), "the repeated handoff");
    assert.equal(countIn(postedTexts(pivot, OTHER_THREAD), failure), 1);

    hold.resolve();
    await telemetry.waitFor(periodsSettled(pivot, ticketId, 1), "the period to end and seal");
    assert.equal(countIn(exec.lastRequest(), FOLLOW), 1, "the conversation holds the follow-up once");
  });
});

test("DL7: a late result replaces the first one while the period is open (D9), end to end", TEST_OPTIONS, async () => {
  const hold = deferred();
  await withFollow({ gates: { 0: hold.promise } }, async ({ pivot, main, exec, executor, telemetry }) => {
    const { ticketId, startThread } = await newTicket(pivot, () => executor.whenStarted(1));
    await withTimeout(exec.whenCalls(1), "the Executor's first model call");
    const follow = await post(pivot, startThread, `FOLLOW: ${FOLLOW}`);
    await telemetry.waitEnded("pivot.deliver");

    hold.resolve();
    await telemetry.waitFor(periodsSettled(pivot, ticketId, 1), "the period to end and seal");
    // Main's calls: the follow-up (deliver, reply, ok), report 1 (reply, ok), report 2 (reply, ok); the 7th is the last tool result.
    await withTimeout(main.whenCalls(7), "Main to relay both results");

    const posts = postedTexts(pivot, startThread).filter((text) => text === RESULT1 || text === RESULT2);
    assert.deepEqual(posts, [RESULT1, RESULT2], "both results were relayed, in order");
    const view = await pivot.core.read({ kind: "ticket", ticketId });
    assert.equal(view?.outcome?.text, RESULT2);
    assert.equal(view?.stage, "completed");
    assert.equal((await pivot.probe.periods(ticketId)).length, 1);
    assert.ok(follow.triggerId);
  });
});

test("DL8: a delivered run that ends without a Report can be nudged under its own key", TEST_OPTIONS, async () => {
  const main = mainForFollowUps();
  const exec = scripted((last) => {
    if (last.role === "toolResult") return say("finished");
    if (last.text.includes("please report")) return call("report", { state: "ready", text: RESULT2, evidence: "checked" });
    return say("working on it");
  });
  const outcomes: { status: string; reported: boolean }[] = [];
  const nudged = deferred();
  const base = profileExecutor({ submit: true });
  const extension: ExecutorExtension = {
    ...base.extension,
    async deliver(_ticketId, input, context, delivery) {
      const conversation = context.conversation!;
      const run = await conversation.submit(input, `deliver:${delivery.key}`, { whenBusy: "steer" });
      const outcome = await run.outcome;
      outcomes.push({ status: outcome.status, reported: outcome.reported });
      if (!outcome.reported) {
        await (await conversation.submit("please report", `nudge:${delivery.key}:1`)).outcome;
        nudged.resolve();
      }
    },
  };
  const telemetry = observedTelemetry();
  const pivot = await startPivot({ main, exec, executor: extension, telemetry });
  try {
    const { ticketId, startThread } = await newTicket(pivot, () => base.whenStarted(1));
    await withTimeout(exec.whenCalls(1), "the Assignment's run");
    const follow: Trigger = await post(pivot, startThread, "more please");
    await pivot.core.deliver(deliverInput(ticketId, follow));
    await withTimeout(nudged.promise, "the nudge run");
    assert.deepEqual(outcomes, [{ status: "answered", reported: false }]);
    await telemetry.waitFor(periodsSettled(pivot, ticketId, 1), "the period to end and seal");
    assert.equal((await pivot.core.read({ kind: "ticket", ticketId }))?.outcome?.text, RESULT2);
    assert.ok(exec.calls.some((last) => last.text.includes(FOLLOW_MARKER)));
  } finally {
    await pivot.stop();
  }
});
