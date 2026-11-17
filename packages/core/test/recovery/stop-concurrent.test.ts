import assert from "node:assert/strict";
import { test } from "node:test";
import { MemoryStorage } from "@earendil-works/pi-durable/storage/memory";
import { createFakeMessenger } from "@pivot/extension-api/testing";
import { rep, viewOf, waitStatus } from "../attention-kit.ts";
import { askFor, mainForAsks, resultOf, textsIn } from "../concurrent-kit.ts";
import { CoreError } from "../../src/errors.ts";
import { parseCandidates } from "../follow-format.ts";
import { countIn, deliverInput, newTicket, periodsSettled, post } from "../follow-kit.ts";
import { deferred, observedTelemetry, say, SOURCE, startPivot, withTimeout, type ObservedTelemetry, type Started } from "../kit.ts";
import { assertExactPosts, assertMainNoDuplicates, crashAt, fell, homeChannelEmpty, shield, TEST_OPTIONS } from "../recovery-kit.ts";
import {
  ackFor,
  assertQuietStopReopen,
  gatedExec,
  latestReportIs,
  startStopPivot,
  stopExecutor,
  type StopExecutor,
  type StopRecovered,
  type StopWorld,
} from "../stop-kit.ts";
import { mainForFollowUps } from "../follow-kit.ts";
import { mainForStops, perCallExec, type CallPlan, type MainStops, type PerCallExec } from "../stop-main-kit.ts";
import { shownAs } from "../kit.ts";

interface Concurrent {
  readonly pivot: Started;
  readonly main: MainStops;
  readonly exec: PerCallExec;
  readonly executor: StopExecutor;
  readonly telemetry: ObservedTelemetry;
}

async function withConcurrent(names: readonly string[], plans: Readonly<Record<string, CallPlan>>, body: (world: Concurrent) => Promise<void>): Promise<void> {
  const main = mainForStops({ fallback: mainForAsks() });
  const exec = perCallExec(names, plans);
  const executor = stopExecutor();
  const telemetry = observedTelemetry();
  const pivot = await startPivot({ main, exec, executor: executor.extension, telemetry });
  try {
    await body({ pivot, main, exec, executor, telemetry });
  } finally {
    for (const name of names) exec.open(name);
    await pivot.stop();
  }
}

const completed = (world: Concurrent, ticketId: string) =>
  world.telemetry.waitFor(async () => (await world.pivot.core.read({ kind: "ticket", ticketId }))?.stage === "completed", `${ticketId} to complete`);

const openIds = async (pivot: Started): Promise<string[]> => (await pivot.core.read({ kind: "open-tickets" })).map((view) => view.ticketId).sort();

const failedThenReady =
  (name: string): CallPlan =>
  (last, index) =>
    last.role === "toolResult" ? say("finished") : index === 0 ? rep({ state: "failed", text: `${name} broke` }) : rep({ state: "ready", text: resultOf(name), evidence: "checked" });

test("CS1: stop resumed B among A, B, C: A and C complete once each, unaffected; B's thread stays quiet", TEST_OPTIONS, async () => {
  await withConcurrent(["A", "B", "C"], {}, async (world) => {
    const { pivot, main, exec, telemetry } = world;
    const [a, b, c] = [await askFor(pivot, telemetry, "A"), await askFor(pivot, telemetry, "B"), await askFor(pivot, telemetry, "C")];
    await Promise.all(["A", "B", "C"].map((name) => exec.whenCall(name, 0)));

    exec.release("B", 0);
    exec.release("B", 1);
    await telemetry.waitFor(periodsSettled(pivot, b.ticketId, 1), "B's first period to seal");
    await telemetry.waitFor(async () => textsIn(pivot.messenger, b.thread).includes(resultOf("B")), "B's result posted");
    const more = await post(pivot, b.thread, "quick do B more");
    assert.equal((await pivot.core.deliver(deliverInput(b.ticketId, more))).result, "resumed");
    await exec.whenCall("B", 2);
    await withTimeout(pivot.probe.mainIdle(), "Main to settle");

    await post(pivot, b.thread, `STOP:${b.ticketId}`);
    await telemetry.waitFor(async () => main.results.length === 1, "the stop_ticket result");
    await withTimeout(pivot.probe.mainIdle(), "Main to reply");
    assert.ok(main.results[0]!.text.startsWith(`ticket ${(await viewOf(pivot, b.ticketId)).displayId} stopped`));
    assert.deepEqual(await openIds(pivot), [a.ticketId, c.ticketId].sort(), "open-tickets lists A and C");
    const bPosts = textsIn(pivot.messenger, b.thread).length;

    exec.open("A");
    exec.open("C");
    await completed(world, a.ticketId);
    await completed(world, c.ticketId);
    for (const ask of [a, c]) await telemetry.waitFor(async () => textsIn(pivot.messenger, ask.thread).includes(resultOf(ask.name)), `${ask.name}'s result posted`);
    await withTimeout(pivot.probe.mainIdle(), "Main to settle");
    for (const ask of [a, c]) {
      assert.equal(countIn(textsIn(pivot.messenger, ask.thread), resultOf(ask.name)), 1, `${ask.name}: one RESULT`);
      assert.equal(exec.callsOf(ask.name), 2, `${ask.name}: its model calls are untouched`);
    }
    assert.equal(textsIn(pivot.messenger, b.thread).length, bPosts, "B's thread got nothing after the stop");
    assert.equal((await viewOf(pivot, b.ticketId)).stage, "stopped");
    assert.deepEqual(await openIds(pivot), []);
  });
});

test("CS2: two Tickets of one message share a Thread; stop one: the other keeps its subscription and completes", TEST_OPTIONS, async () => {
  await withConcurrent(["X", "Y"], {}, async (world) => {
    const { pivot, main, exec, executor, telemetry } = world;
    const trigger = await pivot.messenger.emit({ text: "do both", addressed: false });
    const x = await pivot.core.createTicket({ source: SOURCE, triggerId: trigger.triggerId, brief: "do X", index: 0 });
    const y = await pivot.core.createTicket({ source: SOURCE, triggerId: trigger.triggerId, brief: "do Y", index: 1 });
    assert.equal(x.startThread, y.startThread, "one shared Thread");
    await executor.whenStarted(2);
    assert.equal((await pivot.core.stop({ ticketId: x.ticketId })).result, "stopped");

    const message = await post(pivot, x.startThread, "quick still there?");
    await telemetry.waitFor(async () => main.calls.some((last) => last.text.includes(message.triggerId)), "Main to see the message");
    await withTimeout(pivot.probe.mainIdle(), "Main to settle");
    const relay = main.calls.find((last) => last.text.includes(message.triggerId))!;
    const cards = Object.fromEntries(parseCandidates(relay.text).cards.map((card) => [card.ticketId, card.delivery]));
    assert.equal(cards[x.ticketId], "refused", "the stopped Ticket's card is refused");
    assert.notEqual(cards[y.ticketId], "refused");
    assert.equal((await pivot.core.deliver(deliverInput(y.ticketId, message))).result, "delivered");
    await assert.rejects(pivot.core.deliver(deliverInput(x.ticketId, message)), (error: unknown) => error instanceof CoreError && error.code === "ticket_stopped");

    exec.open("Y");
    await completed(world, y.ticketId);
    assert.equal((await viewOf(pivot, x.ticketId)).stage, "stopped");
  });
});

test("CS3: stop three Tickets at once, each twice: three stopped, three already stopped, no cross effects", TEST_OPTIONS, async () => {
  await withConcurrent(["A", "B", "C"], {}, async (world) => {
    const { pivot, exec, executor, telemetry } = world;
    const asks = [await askFor(pivot, telemetry, "A"), await askFor(pivot, telemetry, "B"), await askFor(pivot, telemetry, "C")];
    await Promise.all(["A", "B", "C"].map((name) => exec.whenCall(name, 0)));

    const results = await Promise.all(asks.flatMap((ask) => [pivot.core.stop({ ticketId: ask.ticketId }), pivot.core.stop({ ticketId: ask.ticketId })]));
    for (const ask of asks) {
      const mine = results.filter((result) => result.ticketId === ask.ticketId).map((result) => result.result).sort();
      assert.deepEqual(mine, ["already_stopped", "stopped"], ask.name);
      assert.equal(await pivot.probe.sealed(ask.ticketId), true, `${ask.name} sealed`);
      assert.equal((await viewOf(pivot, ask.ticketId)).stage, "stopped");
    }
    assert.deepEqual([...executor.stops].sort(), asks.map((ask) => ask.ticketId).sort(), "extension.stop once per Ticket");
  });
});

test("CS4: stop B while C is Blocked and A is settling: A completes, C stays blocked and answerable", TEST_OPTIONS, async () => {
  const plans = {
    C: ((last) => (last.role === "toolResult" ? say("finished") : rep({ state: "blocked", text: "need input", question: "which one?" }))) as CallPlan,
  };
  await withConcurrent(["A", "B", "C"], plans, async (world) => {
    const { pivot, exec, telemetry } = world;
    const [a, b, c] = [await askFor(pivot, telemetry, "A"), await askFor(pivot, telemetry, "B"), await askFor(pivot, telemetry, "C")];
    await Promise.all(["A", "B", "C"].map((name) => exec.whenCall(name, 0)));
    exec.release("C", 0);
    exec.release("C", 1);
    exec.release("A", 0);
    await waitStatus(pivot, telemetry, c.ticketId, "blocked");
    await latestReportIs(world, a.ticketId, "ready");
    await exec.whenCall("A", 1);

    assert.equal((await pivot.core.stop({ ticketId: b.ticketId })).result, "stopped");
    assert.equal(await pivot.probe.sealed(a.ticketId), false, "A's run is still settling");
    exec.release("A", 1);
    await telemetry.waitFor(periodsSettled(pivot, a.ticketId, 1), "A to complete and seal");
    assert.equal((await viewOf(pivot, a.ticketId)).stage, "completed");
    const view = await viewOf(pivot, c.ticketId);
    assert.equal(view.status, "blocked");
    assert.equal(view.questions.length, 1, "C's question is still open to answer");
    assert.equal((await viewOf(pivot, b.ticketId)).stage, "stopped");
  });
});

test("CS5: stop B and retry C at the same time: both done, numbers and states independent", TEST_OPTIONS, async () => {
  await withConcurrent(["B", "C"], { C: failedThenReady("C") }, async (world) => {
    const { pivot, exec, telemetry } = world;
    const [b, c] = [await askFor(pivot, telemetry, "B"), await askFor(pivot, telemetry, "C")];
    await Promise.all(["B", "C"].map((name) => exec.whenCall(name, 0)));
    exec.release("C", 0);
    exec.release("C", 1);
    await latestReportIs(world, c.ticketId, "failed");
    const bAssignments = (await viewOf(pivot, b.ticketId)).assignments;

    const [stopped, retried] = await Promise.all([pivot.core.stop({ ticketId: b.ticketId }), pivot.core.retry({ ticketId: c.ticketId })]);
    assert.deepEqual(stopped, { result: "stopped", ticketId: b.ticketId });
    assert.deepEqual(retried, { result: "retried", ticketId: c.ticketId, assignment: 2 });
    exec.open("C");
    await completed(world, c.ticketId);
    const views = { b: await viewOf(pivot, b.ticketId), c: await viewOf(pivot, c.ticketId) };
    assert.equal(views.b.stage, "stopped");
    assert.ok(views.b.assignments <= bAssignments, "the stop started no Assignment on B");
    assert.equal(views.c.assignments, 2);
    assert.equal(views.c.outcome?.text, resultOf("C"));
  });
});

// KS9 (e2e: stop-two, stop.after-intent-commit#1, one Ticket sealed before the crash and stopped mid-run): the
// process dies right after the intent commit of a stop while a second Ticket's Executor model call is in flight.
// `rt.lock(ticketId, ...)` scopes `stop`'s intent commit to the targeted Ticket (`src/stop.ts`), so the crash and
// its recovery must not touch the untouched neighbour: it stays completed, sealed, its result posted once, no
// extra `extension.start`, no extra post in its own thread.
test("KS9: a stop crashed while a neighbour Ticket is mid-run: the neighbour completes once, sealed, result posted once, no cross effect", TEST_OPTIONS, async () => {
  const hold = deferred();
  const crash = crashAt("stop.after-intent-commit", 1);
  const main = mainForFollowUps();
  // Each completed Assignment takes two model calls (brief -> report tool call; toolResult -> "finished"): the
  // neighbour's full first period is calls 0 and 1, so the stopped Ticket's own first call is call 2, held here.
  const exec = gatedExec({ from: { index: 2, until: hold.promise } });
  const executor = stopExecutor();
  const base = new MemoryStorage();
  const platform = createFakeMessenger();
  const telemetry = observedTelemetry();
  const first = await startStopPivot({ main, exec, executor: executor.extension, messenger: platform, storage: crash.wrap(base), testHooks: crash.hooks, telemetry });
  const world: StopWorld = { pivot: first, main, exec, executor, telemetry };

  const neighbour = await newTicket(first, () => exec.whenCalls(1));
  await telemetry.waitFor(periodsSettled(first, neighbour.ticketId, 1), "the neighbour's period to seal and complete");
  const neighbourPostsBefore = first.messenger.posts(neighbour.startThread).map((post) => post.text);

  const stopped = await newTicket(first, () => exec.whenCalls(3));
  void first.core.stop({ ticketId: stopped.ticketId }).catch(() => undefined);
  await fell(first, crash);

  const startsBeforeCrash = executor.starts.length;
  const stopsBeforeCrash = executor.stops.length;
  const deliveriesBeforeCrash = executor.deliveries.length;
  let next = platform;
  const reopen = async (): Promise<StopRecovered> => {
    next = next.restart();
    const reopenedTelemetry = observedTelemetry();
    const pivot = await startStopPivot({ main, exec, executor: executor.extension, messenger: next, storage: shield(base), telemetry: reopenedTelemetry });
    return {
      storage: base,
      main,
      exec,
      executor,
      ticketId: stopped.ticketId,
      startThread: stopped.startThread,
      callsBeforeCrash: exec.calls.length,
      startsBeforeCrash,
      stopsBeforeCrash,
      deliveriesBeforeCrash,
      release: () => hold.resolve(),
      pivot,
      messenger: next,
      telemetry: reopenedTelemetry,
      reopen,
    };
  };
  let recovered = await reopen();
  try {
    await recovered.telemetry.waitFor(async () => (await recovered.pivot.probe.periods(stopped.ticketId)).at(-1)?.status === "stopped", "the stopped Ticket to end stopped");
    assert.equal(await recovered.pivot.probe.sealed(stopped.ticketId), true, "the stopped Ticket's lane is sealed");
    assertExactPosts(recovered, stopped.startThread, [ackFor(stopped.ticketId)]);

    // The neighbour: already completed and sealed before the crash, so Recovery, finishing the unrelated stop,
    // never touches it.
    assert.equal((await recovered.pivot.core.read({ kind: "ticket", ticketId: neighbour.ticketId }))?.stage, "completed", "the neighbour stays completed");
    assert.equal(executor.starts.filter((assignment) => assignment.ticketId === neighbour.ticketId).length, 1, "the neighbour was started once, never again");
    assert.deepEqual(recovered.pivot.messenger.posts(neighbour.startThread).map((post) => post.text), neighbourPostsBefore, "the neighbour's thread got nothing across the crash");
    homeChannelEmpty(recovered.pivot.messenger);
    assertMainNoDuplicates(main);

    recovered = await assertQuietStopReopen(recovered);
  } finally {
    hold.resolve();
    await recovered.pivot.stop();
  }
});
