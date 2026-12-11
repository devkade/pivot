import assert from "node:assert/strict";
import { test } from "node:test";
import { ctx, deferred, observedTelemetry, parseReport, say, scripted, SOURCE, withPivot, withTimeout, type Started, subscriptionsOf } from "./kit.ts";
import { profileExecutor, TEST_OPTIONS } from "./recovery-kit.ts";

// A Ticket started from an unaddressed post, once its Assignment reached the Executor (only then can a Report decide the period).
async function newTicket(pivot: Started, assignmentStarted: () => Promise<void>) {
  const trigger = await pivot.messenger.emit({ text: "start work", addressed: false });
  const { ticketId, startThread } = await pivot.core.createTicket({ source: SOURCE, triggerId: trigger.triggerId, brief: "work" });
  await assignmentStarted();
  return { ticketId, startThread };
}

type Outcome = { status: string; result?: { state: string } };

test("DR1: a dropped Report ends the Ticket as Dropped, wakes its settle sleep, seals the conversation and is relayed", TEST_OPTIONS, async () => {
  const main = scripted(() => say("ok"));
  const exec = scripted(() => say("unused"));
  const { extension, whenStarted } = profileExecutor({ submit: false });
  const telemetry = observedTelemetry();
  await withPivot({ main, exec, executor: extension, telemetry }, async (pivot) => {
    const { core } = pivot;
    const { ticketId, startThread } = await newTicket(pivot, () => whenStarted(1));

    const parked = (await pivot.storage.scanTasks({ kind: "pivot.ticket" }, 20, undefined, ctx)).items[0]!.state as { status: string; signals?: readonly { signal: string; key: string }[] };
    assert.deepEqual([parked.status, parked.signals?.map((one) => one.signal)], ["sleeping", ["pivot.ticket-settled"]], "the decided period sleeps on the settle signal, not on a child task");
    assert.deepEqual(await pivot.storage.scanTasks({ kind: "pivot.latch" }, 20, undefined, ctx).then((page) => page.items.length), 0, "and no latch child was created");

    assert.deepEqual(await core.report({ ticketId, state: "dropped", text: "nothing to do" }), { result: "accepted", stage: "dropped" });
    await telemetry.waitEnded("pivot.ticket");

    const view = await core.read({ kind: "ticket", ticketId });
    assert.equal(view?.stage, "dropped");
    assert.equal(view?.assignments, 1);
    assert.equal(view?.latestReport?.state, "dropped");
    assert.deepEqual(
      { state: view?.outcome?.state, text: view?.outcome?.text, ended: typeof view?.outcome?.endedAt },
      { state: "dropped", text: "nothing to do", ended: "number" },
    );
    assert.deepEqual(await core.read({ kind: "open-tickets" }), []);

    assert.deepEqual(await core.report({ ticketId, state: "dropped", text: "nothing to do" }), { result: "ignored", stage: "dropped" });
    assert.deepEqual(await core.report({ ticketId, state: "ready", text: "after all" }), { result: "ignored", stage: "dropped" });

    const tickets = await pivot.storage.scanTasks({ kind: "pivot.ticket" }, 20, undefined, ctx);
    assert.equal(tickets.items.length, 1);
    const ended = tickets.items[0]!.state as { status: string; outcome: Outcome };
    assert.deepEqual([ended.status, ended.outcome.status, ended.outcome.result?.state], ["terminal", "completed", "dropped"]);

    const calls = pivot.execFaux.state.callCount;
    assert.deepEqual(await pivot.probe.submitLate(ticketId, "one more thing"), { status: "unanswered", reported: false, reason: "no_model" }, "the conversation is sealed");
    assert.equal(pivot.execFaux.state.callCount, calls);

    await withTimeout(main.whenCalls(1), "the relayed Report");
    const relay = main.calls[0]!.text;
    assert.deepEqual(parseReport(relay), { ticketId, thread: startThread, body: "nothing to do" });
    assert.match(relay.split("\n")[0]!, /state: dropped;/);
    assert.equal(relay.split("\n").at(-1), `threads: start ${startThread}`);
    assert.equal(main.calls.length, 1, "the ignored repeats were not relayed");
  });
});

test("LR1: later Reports are ignored both before and after the period settles", TEST_OPTIONS, async () => {
  const gate = deferred();
  const main = scripted(() => say("ok"));
  const exec = scripted(async () => {
    await gate.promise;
    return say("finished");
  });
  const { extension, whenStarted } = profileExecutor({ submit: true });
  const telemetry = observedTelemetry();
  await withPivot({ main, exec, executor: extension, telemetry }, async (pivot) => {
    const { core } = pivot;
    const { ticketId } = await newTicket(pivot, () => whenStarted(1));
    await withTimeout(exec.whenCalls(1), "the Executor's first model call, held at the gate");

    try {
      assert.deepEqual(await core.report({ ticketId, state: "ready", text: "first answer" }), { result: "accepted", stage: "completed" });
      assert.deepEqual(await core.report({ ticketId, state: "ready", text: "second answer" }), { result: "ignored", stage: "completed" });
      assert.deepEqual(await core.report({ ticketId, state: "ready", text: "first answer" }), { result: "ignored", stage: "completed" });
      assert.deepEqual(await core.report({ ticketId, state: "progress", text: "still going" }), { result: "ignored", stage: "completed" });
    } finally {
      gate.resolve();
    }
    const open = await core.read({ kind: "ticket", ticketId });
    assert.equal(open?.stage, "completed");
    assert.equal(open?.outcome?.text, "first answer");

    await withTimeout(main.whenCalls(1), "the first result to be relayed");
    await pivot.probe.mainIdle();
    assert.deepEqual(main.calls.map((last) => parseReport(last.text)?.body), ["first answer"]);
    await telemetry.waitEnded("pivot.ticket");
    const ended = await core.read({ kind: "ticket", ticketId });
    assert.equal(ended?.stage, "completed");
    assert.equal(ended?.assignments, 1);
    assert.equal(ended?.outcome?.text, "first answer");

    assert.deepEqual(await core.report({ ticketId, state: "ready", text: "third answer" }), { result: "ignored", stage: "completed" });
    assert.equal((await core.read({ kind: "ticket", ticketId }))?.outcome?.text, "first answer");
    const tickets = await pivot.storage.scanTasks({ kind: "pivot.ticket" }, 20, undefined, ctx);
    assert.equal(tickets.items.length, 1, "one period");
    assert.equal(main.calls.length, 1, "the ignored Reports were not relayed");
  });
});

test("LV1: TicketView.threads and the Thread's Subscriptions start with the Start Thread (Attached Threads: follow-attach, AT1)", TEST_OPTIONS, async () => {
  const main = scripted(() => say("ok"));
  const exec = scripted(() => say("unused"));
  const { extension, whenStarted } = profileExecutor({ submit: false });
  await withPivot({ main, exec, executor: extension }, async (pivot) => {
    const { ticketId, startThread } = await newTicket(pivot, () => whenStarted(1));
    const view = await pivot.core.read({ kind: "ticket", ticketId });
    assert.deepEqual(view?.threads, [startThread]);
    assert.equal(view?.startThread, startThread);
    assert.deepEqual(subscriptionsOf(await pivot.core.read({ kind: "thread", threadKey: startThread })), { threadKey: startThread, tickets: [ticketId] });
  });
});
