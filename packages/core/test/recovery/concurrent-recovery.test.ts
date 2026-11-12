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
import { crashAt, fell } from "../recovery-kit.ts";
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
