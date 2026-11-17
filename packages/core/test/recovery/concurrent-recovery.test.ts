import assert from "node:assert/strict";
import { test } from "node:test";
import {
  askFor,
  assertAllCompleted,
  barrierCrash,
  createCluster,
  cycleToFault,
  emitAsk,
  openAndKill,
  resultOf,
  settled,
  statuses,
  TEST_OPTIONS,
  textsIn,
  until,
  type Ask,
  type Cluster,
  type World,
} from "../concurrent-kit.ts";
import { observedTelemetry, parseReport, quiesce, startPivot } from "../kit.ts";
import { armedBy, crashAt, fell, fellArmed, homeChannelEmpty } from "../recovery-kit.ts";
import { ticketIdFrom } from "../../src/slug.ts";

const recoverySpan = (world: World) => world.telemetry.inner.getSpans().find((span) => span.name === "pivot.recovery");
const faultNotes = (cluster: Cluster, ask: Ask): number =>
  cluster.main.calls.filter((last) => ticketIdFrom(/^\[fault ticket (\S+)\]/.exec(last.text)?.[1] ?? "") === ask.ticketId).length;

test("CR1: two Tickets cut off before their first start are both started once by Recovery", TEST_OPTIONS, async () => {
  const cluster = createCluster(["a", "b"]);
  const crash = barrierCrash("ticket.after-start-commit", 2);
  const first = await cluster.open(crash);
  const a = await emitAsk(first.pivot.messenger, "a");
  const b = await emitAsk(first.pivot.messenger, "b");
  await fell(first.pivot, crash);
  const startedBefore = cluster.executor.starts.length;

  cluster.exec.releaseAll();
  const world = await cluster.open();
  try {
    await settled(world.pivot, world.telemetry, [a, b]);
    assert.equal(cluster.executor.starts.length - startedBefore, 2, "exactly two extension.start calls in the recovery pass");
    assert.equal(cluster.executor.startsOf(a.ticketId).length, 1);
    assert.equal(cluster.executor.startsOf(b.ticketId).length, 1);
    assert.equal(recoverySpan(world)?.attributes?.assignments, 2);
    await assertAllCompleted(world.pivot, [a, b]);
  } finally {
    await world.pivot.stop();
  }
});

async function mixedCrash(point: "settle.after-seal" | "report.after-commit", latches: number): Promise<void> {
  const cluster = createCluster(["a", "b"]);
  const crash = crashAt(point, 1);
  const first = await cluster.open(crash);
  const a = await askFor(first.pivot, first.telemetry, "a");
  const b = await askFor(first.pivot, first.telemetry, "b");
  await cluster.exec.whenAllFirstCalls(["a", "b"]);
  cluster.exec.release("a");
  await fell(first.pivot, crash);

  const world = await cluster.open();
  try {
    cluster.exec.release("b");
    await settled(world.pivot, world.telemetry, [a, b]);
    const pass = recoverySpan(world);
    assert.equal(pass?.attributes?.assignments, 1, "only b is started again");
    assert.equal(pass?.attributes?.latches, latches);
    assert.equal(cluster.executor.startsOf(a.ticketId).length, 1, "a was not started again");
    assert.equal(cluster.executor.startsOf(b.ticketId).length, 2, "b was started by Recovery");
    await assertAllCompleted(world.pivot, [a, b]);
  } finally {
    await world.pivot.stop();
  }
}

test("CR2: a sealed Ticket stays untouched while its neighbour mid-run is resumed", TEST_OPTIONS, async () => {
  await mixedCrash("settle.after-seal", 0);
});

test("CR3: a Ticket with a recorded result gets its latch aborted while its neighbour is resumed", TEST_OPTIONS, async () => {
  await mixedCrash("report.after-commit", 1);
});

test("CR4: below the restart limit neither Ticket faults, however many Tickets were cut off together", TEST_OPTIONS, async () => {
  const LIMIT = 3;
  const cluster = createCluster(["a", "b"], { restartLimit: LIMIT });
  const crash = barrierCrash("settle.before-seal", 2);
  const first = await cluster.open(crash);
  const a = await askFor(first.pivot, first.telemetry, "a");
  const b = await askFor(first.pivot, first.telemetry, "b");
  await cluster.exec.whenAllFirstCalls(["a", "b"]);
  cluster.exec.releaseAll();
  await fell(first.pivot, crash);
  for (let kill = 2; kill < LIMIT; kill += 1) await openAndKill(cluster, barrierCrash("settle.before-seal", 2));

  const world = await cluster.open();
  try {
    await settled(world.pivot, world.telemetry, [a, b]);
    const states = await statuses(cluster.base);
    assert.deepEqual([a, b].map((ask) => states.get(ask.ticketId)?.outcome), ["completed", "completed"]);
    await assertAllCompleted(world.pivot, [a, b]);
    assert.equal(faultNotes(cluster, a) + faultNotes(cluster, b), 0);
  } finally {
    await world.pivot.stop();
  }
});

test("CR5: at the restart limit both Tickets fault together and each gets exactly one note", TEST_OPTIONS, async () => {
  const LIMIT = 2;
  const cluster = createCluster(["a", "b"], { restartLimit: LIMIT });
  const crash = barrierCrash("settle.before-seal", 2);
  const first = await cluster.open(crash);
  const a = await askFor(first.pivot, first.telemetry, "a");
  const b = await askFor(first.pivot, first.telemetry, "b");
  await cluster.exec.whenAllFirstCalls(["a", "b"]);
  cluster.exec.releaseAll();
  await fell(first.pivot, crash);

  const { kills, world } = await cycleToFault(cluster, {
    limit: LIMIT,
    kills: 1,
    faulting: [a.ticketId, b.ticketId],
    crash: () => barrierCrash("settle.before-seal", 2),
  });
  try {
    assert.ok(kills >= LIMIT && kills <= LIMIT + 1, `faulted after ${kills} kills with restartLimit ${LIMIT}`);
    const threads = await Promise.all([a, b].map(async (ask) => (await world.pivot.core.read({ kind: "ticket", ticketId: ask.ticketId }))!.startThread));
    await until(world.telemetry, "Main to tell about both faults", () =>
      [a, b].every((ask, index) => textsIn(world.pivot.messenger, threads[index]!).includes(`FAULT:${ask.ticketId}`)),
    );
    for (const [index, ask] of [a, b].entries()) {
      const texts = textsIn(world.pivot.messenger, threads[index]!);
      assert.equal(texts.filter((text) => text.startsWith("On it:")).length, 1, `${ask.name}: one acknowledgement`);
      assert.equal(texts.filter((text) => text === resultOf(ask.name)).length, 1, `${ask.name}: one result`);
      assert.equal(texts.filter((text) => text === `FAULT:${ask.ticketId}`).length, 1, `${ask.name}: one reply to its own fault note`);
      assert.equal(texts.length, 3);
      assert.equal(faultNotes(cluster, ask), 1, `${ask.name}: one fault note`);
    }
    assert.deepEqual(await world.pivot.core.read({ kind: "open-tickets" }), [], "faulted Tickets are out of open-tickets");
  } finally {
    await world.pivot.stop();
  }

  const again = await cluster.open();
  try {
    await again.pivot.probe.sweepOutbox();
    for (const ask of [a, b]) assert.equal(faultNotes(cluster, ask), 1, `${ask.name}: a later open does not note the fault again`);
  } finally {
    await again.pivot.stop();
  }
});

test("CR6: a completed neighbour is never touched while the other Ticket is cycled to a fault", TEST_OPTIONS, async () => {
  const LIMIT = 2;
  const cluster = createCluster(["a", "b"], { restartLimit: LIMIT });
  const crash = crashAt("settle.before-seal", 2);
  const first = await cluster.open(crash);
  const a = await askFor(first.pivot, first.telemetry, "a");
  const b = await askFor(first.pivot, first.telemetry, "b");
  await cluster.exec.whenAllFirstCalls(["a", "b"]);
  cluster.exec.release("b");
  await settled(first.pivot, first.telemetry, [b]);
  const bTexts = textsIn(first.pivot.messenger, b.thread);
  const bMessageIds = first.pivot.messenger.posts(b.thread).map((post) => post.messageId!);
  cluster.exec.release("a");
  await fell(first.pivot, crash);

  const { world } = await cycleToFault(cluster, {
    limit: LIMIT,
    kills: 1,
    faulting: [a.ticketId],
    crash: () => crashAt("settle.before-seal", 1),
  });
  try {
    const threadA = (await world.pivot.core.read({ kind: "ticket", ticketId: a.ticketId }))!.startThread;
    await until(world.telemetry, "Main to tell about a's fault", () => textsIn(world.pivot.messenger, threadA).includes(`FAULT:${a.ticketId}`));
    assert.deepEqual(textsIn(world.pivot.messenger, b.thread), bTexts, "b's thread never changed");
    for (const messageId of bMessageIds) assert.equal((await world.pivot.core.read({ kind: "receipt", messageId }))?.status, "sent");
    const viewB = await world.pivot.core.read({ kind: "ticket", ticketId: b.ticketId });
    assert.equal(viewB?.stage, "completed");
    assert.equal(cluster.executor.startsOf(b.ticketId).length, 1, "extension.start was never called for b again");
    assert.equal(faultNotes(cluster, a), 1);
    assert.equal(faultNotes(cluster, b), 0);
  } finally {
    await world.pivot.stop();
  }
});

// KC5: the e2e twin (packages/e2e/test/concurrent/concurrent.kill.test.ts, scenario `two-abort`) SIGKILLs right after
// an abort's terminal commit while a neighbour Ticket is mid-run. `armedBy`/`fellArmed` model that: the storage arms
// once the abort's commit is durable, so every later commit (Recovery's own included) rejects, same as a named
// failpoint's `crashAt`/`fell`.
test("KC5: an aborted Ticket stays stopped after a crash right after its abort, while its mid-run neighbour completes once", TEST_OPTIONS, async () => {
  const cluster = createCluster(["a", "b"]);
  const { storage, arm } = armedBy(cluster.base);
  const telemetry = observedTelemetry();
  const first = await startPivot({ main: cluster.main, exec: cluster.exec, executor: cluster.executor.extension, messenger: cluster.messenger, storage, telemetry });
  const a = await askFor(first, telemetry, "a");
  const b = await askFor(first, telemetry, "b");
  await cluster.exec.whenAllFirstCalls(["a", "b"]);
  cluster.exec.release("a");
  await settled(first, telemetry, [a]);
  const aPostsBefore = textsIn(first.messenger, a.thread);

  // b's model call is still live (held for good) when the abort lands.
  await first.probe.abortTicket(b.ticketId);
  await until(telemetry, "b's abort to commit", async () => (await first.core.read({ kind: "ticket", ticketId: b.ticketId }))?.stage === "stopped");
  arm();
  await fellArmed(first, Promise.resolve());

  const world = await cluster.open();
  try {
    cluster.exec.release("b");
    await settled(world.pivot, world.telemetry, [a]);
    await quiesce(world.pivot, world.pivot.messenger);
    assert.deepEqual(textsIn(world.pivot.messenger, a.thread), aPostsBefore, "a's thread never changed");
    assert.deepEqual(await world.pivot.core.read({ kind: "open-tickets" }), [], "no open Ticket remains");
    assert.deepEqual(await world.pivot.probe.pendingReceipts(), [], "every Receipt is final");

    const viewB = await world.pivot.core.read({ kind: "ticket", ticketId: b.ticketId });
    assert.equal(viewB?.stage, "stopped");
    assert.equal(viewB?.outcome, undefined, "no result invented for the stopped Ticket");
    const held = textsIn(world.pivot.messenger, b.thread);
    assert.equal(held.length, 1, `b's thread holds only its ack; it holds ${JSON.stringify(held)}`);
    assert.ok(held[0]!.startsWith("On it:"));
    assert.equal(cluster.executor.startsOf(b.ticketId).length, 1, "b was never started again in a recover (I5)");
    for (const last of cluster.main.calls) {
      const report = parseReport(last.text);
      assert.ok(!report || report.ticketId !== b.ticketId, "no Report of the stopped Ticket reached Main");
    }
    homeChannelEmpty(world.pivot.messenger);
  } finally {
    await world.pivot.stop();
  }
});

// KC3/KC4 share this shape: five Tickets started together, a crash at the third `ticket.after-start-commit` or the
// second `report.after-commit`, so some Tickets already landed progress and others are still mid-run when the
// process dies. Both e2e twins only check the end state (assertInvariants over all five), not which Ticket landed
// which commit, so the core twins do the same and add the one thing core can observe that e2e's event log does not
// name directly: no Ticket's `extension.start` ran more than once inside the single recovery open that resumed it.
async function fiveTicketsSettled(point: "ticket.after-start-commit" | "report.after-commit", hit: number): Promise<void> {
  const names = ["a", "b", "c", "d", "e"];
  const cluster = createCluster(names);
  const crash = crashAt(point, hit);
  const first = await cluster.open(crash);
  // `emitAsk` only computes the deterministic ticketId and posts the message; it reads nothing back, so it cannot
  // race the crash the way `askFor`'s wait-for-creation read would (the kill point can land mid fan-out).
  const asks = await Promise.all(names.map((name) => emitAsk(cluster.messenger, name)));
  if (point === "report.after-commit") {
    await cluster.exec.whenAllFirstCalls(names);
    cluster.exec.releaseAll();
  }
  await fell(first.pivot, crash);
  const startsBefore = new Map(asks.map((ask) => [ask.ticketId, cluster.executor.startsOf(ask.ticketId).length]));

  const world = await cluster.open();
  try {
    cluster.exec.releaseAll();
    await settled(world.pivot, world.telemetry, asks);
    await quiesce(world.pivot, world.pivot.messenger);
    for (const ask of asks) {
      // A Ticket already settled before the crash (its own commit landed before the one that failed) needs no restart
      // at all; one that was still mid-run needs exactly one. Either way, never more than one per open.
      const delta = cluster.executor.startsOf(ask.ticketId).length - (startsBefore.get(ask.ticketId) ?? 0);
      assert.ok(delta <= 1, `${ask.name}: extension.start ran ${delta} times in the recovery open, more than once`);
    }
    await assertAllCompleted(world.pivot, asks);
  } finally {
    await world.pivot.stop();
  }

  // A further, clean reopen settles nothing more: the quiet-reopen half of e2e's `recoverTwice`.
  const settledStarts = new Map(asks.map((ask) => [ask.ticketId, cluster.executor.startsOf(ask.ticketId).length]));
  const again = await cluster.open();
  try {
    await quiesce(again.pivot, again.pivot.messenger);
    for (const ask of asks) {
      assert.equal(cluster.executor.startsOf(ask.ticketId).length, settledStarts.get(ask.ticketId), `${ask.name}: a further clean open started the Ticket again`);
    }
    assert.deepEqual(await again.pivot.core.read({ kind: "open-tickets" }), []);
  } finally {
    await again.pivot.stop();
  }
}

test("KC3: five Tickets, killed at the third start commit, each resumed Ticket started at most once per open", TEST_OPTIONS, async () => {
  await fiveTicketsSettled("ticket.after-start-commit", 3);
});

test("KC4: five Tickets, killed after the second Report commit, each resumed Ticket started at most once per open", TEST_OPTIONS, async () => {
  await fiveTicketsSettled("report.after-commit", 2);
});
