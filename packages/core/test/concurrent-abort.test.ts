import assert from "node:assert/strict";
import { test } from "node:test";
import type { ThreadKey } from "@pivot/extension-api";
import {
  askFor,
  askOf,
  assertAllCompleted,
  mainForAsks,
  resultOf,
  settled,
  statuses,
  TEST_OPTIONS,
  textsIn,
  until,
  withCluster,
  type Ask,
  type World,
  type Cluster,
} from "./concurrent-kit.ts";
import { deferred, relayNames, SOURCE, withTimeout } from "./kit.ts";

type Open = World & { readonly cluster: Cluster };
type Asked = Ask & { readonly thread: ThreadKey };

const reportedFor = (cluster: Cluster, ask: Ask): boolean => cluster.main.calls.some((last) => relayNames(last.text, ask.ticketId));

async function abortAndWait({ pivot, telemetry }: Open, ask: Ask): Promise<void> {
  await pivot.probe.abortTicket(ask.ticketId);
  await until(telemetry, `${ask.name}'s Ticket task and latch to end`, async () => {
    const state = (await statuses(pivot.storage)).get(ask.ticketId);
    return state?.status === "terminal" && state.latch?.status === "terminal";
  });
}

async function assertStopped(world: Open, ask: Asked): Promise<void> {
  const state = (await statuses(world.pivot.storage)).get(ask.ticketId);
  assert.equal(state?.outcome, "aborted", `${ask.name}'s Ticket task ended aborted`);
  assert.equal(state?.latch?.outcome, "aborted", `${ask.name}'s latch ended aborted`);
  assert.equal((await world.pivot.core.read({ kind: "ticket", ticketId: ask.ticketId }))?.stage, "stopped");
  assert.equal(textsIn(world.pivot.messenger, ask.thread).length, 1, `${ask.name}'s thread holds only its ack`);
  assert.ok(!reportedFor(world.cluster, ask), `nothing was relayed for ${ask.name}`);
  assert.equal(world.cluster.exec.callsOf(ask.name), 1, `${ask.name}'s Executor made no model call after the abort`);
  assert.equal(world.cluster.executor.startsOf(ask.ticketId).length, 1);
}

for (const position of [0, 1] as const) {
  test(`CA1: aborting the Ticket created ${position === 0 ? "first" : "second"} leaves the other one running to its result`, TEST_OPTIONS, async () => {
    await withCluster(["a", "b"], async (world) => {
      const { cluster, pivot, telemetry } = world;
      const a = await askFor(pivot, telemetry, "a");
      const b = await askFor(pivot, telemetry, "b");
      await cluster.exec.whenAllFirstCalls(["a", "b"]);
      const [target, other] = position === 0 ? [a, b] : [b, a];

      await abortAndWait(world, target);
      const states = await statuses(pivot.storage);
      assert.equal(states.get(other.ticketId)?.status !== "terminal", true, "the other Ticket task is still running");
      assert.equal(states.get(other.ticketId)?.latch?.status !== "terminal", true, "the other latch is still waiting");
      assert.equal((await pivot.core.read({ kind: "ticket", ticketId: other.ticketId }))?.stage, "open");

      cluster.exec.release(target.name);
      assert.deepEqual(await pivot.core.report({ ticketId: target.ticketId, state: "ready", text: "late" }), { result: "ignored", stage: "stopped" });

      cluster.exec.release(other.name);
      await settled(pivot, telemetry, [other]);
      await telemetry.waitEnded("pivot.ticket", 2);

      await assertStopped(world, target);
      assert.deepEqual(textsIn(pivot.messenger, other.thread).slice(1), [resultOf(other.name)], "the other Ticket's result was posted once, in its own thread");
      assert.deepEqual(await pivot.core.read({ kind: "open-tickets" }), []);
      assert.deepEqual(await pivot.probe.pendingReceipts(), []);
      const outcomes = new Map(
        telemetry.inner
          .getSpans()
          .filter((span) => span.name === "pivot.ticket")
          .map((span) => [span.attributes?.ticketId, span.attributes?.outcome]),
      );
      assert.equal(outcomes.get(target.ticketId), "aborted");
      assert.equal(outcomes.get(other.ticketId), "completed");
    });
  });
}

test("CA2: Main keeps answering across an abort and the other Ticket's Report is still relayed", TEST_OPTIONS, async () => {
  await withCluster(["a", "b"], async (world) => {
    const { cluster, pivot, telemetry } = world;
    const a = await askFor(pivot, telemetry, "a");
    const b = await askFor(pivot, telemetry, "b");
    await cluster.exec.whenAllFirstCalls(["a", "b"]);
    await abortAndWait(world, a);

    await pivot.messenger.emit({ text: "quick x" });
    await until(telemetry, "the quick answer", () => textsIn(pivot.messenger, pivot.messenger.channel).length === 1);
    assert.deepEqual(textsIn(pivot.messenger, pivot.messenger.channel), ["quick:quick x"]);
    assert.equal((await pivot.core.read({ kind: "ticket", ticketId: b.ticketId }))?.stage, "open", "b is still open while Main answered");

    cluster.exec.release("b");
    await settled(pivot, telemetry, [b]);
    assert.deepEqual(textsIn(pivot.messenger, b.thread).slice(1), [resultOf("b")]);
    cluster.exec.release("a");
    await assertStopped(world, a);
  });
});

test("CA3: aborting Main's turn loses only that turn; the Tickets are background work and finish", TEST_OPTIONS, async () => {
  const hold = deferred();
  await withCluster(
    ["a", "b"],
    async ({ cluster, pivot, telemetry }) => {
      const a = await askFor(pivot, telemetry, "a");
      const b = await askFor(pivot, telemetry, "b");
      await cluster.exec.whenAllFirstCalls(["a", "b"]);
      const held = await pivot.messenger.emit({ text: "hold" });
      await withTimeout(
        (async () => {
          // Main also says a start line per Ticket, so the held turn is found by its card, not by a call count.
          while (!cluster.main.calls.some((last) => last.text.startsWith("[trigger ") && askOf(last.text) === "hold")) await new Promise((r) => setTimeout(r, 10));
        })(),
        "Main to start the held turn",
      );

      const aborting = pivot.probe.abortMain();
      hold.resolve();
      await withTimeout(aborting, "the Main abort");
      const stages = await Promise.all([a, b].map(async (ask) => (await pivot.core.read({ kind: "ticket", ticketId: ask.ticketId }))?.stage));
      assert.deepEqual(stages, ["open", "open"], "both Tickets survive the Main abort");

      cluster.exec.releaseAll();
      await settled(pivot, telemetry, [a, b]);
      await assertAllCompleted(pivot, [a, b]);
      assert.deepEqual(textsIn(pivot.messenger, pivot.messenger.channel), [], "the aborted turn answered nobody");
      const disposition = await pivot.core.read({ kind: "disposition", source: SOURCE, triggerId: held.triggerId });
      assert.equal(disposition?.kind, "main-session");
    },
    { main: mainForAsks({ hold }) },
  );
});

test("CA4: with every Ticket aborted Main still answers and can start a new Ticket", TEST_OPTIONS, async () => {
  await withCluster(["a", "b", "c"], async (world) => {
    const { cluster, pivot, telemetry } = world;
    const a = await askFor(pivot, telemetry, "a");
    const b = await askFor(pivot, telemetry, "b");
    await cluster.exec.whenAllFirstCalls(["a", "b"]);
    await abortAndWait(world, a);
    await abortAndWait(world, b);
    cluster.exec.release("a");
    cluster.exec.release("b");
    assert.deepEqual(await pivot.core.read({ kind: "open-tickets" }), []);

    const c = await askFor(pivot, telemetry, "c");
    cluster.exec.release("c");
    await settled(pivot, telemetry, [c]);
    assert.deepEqual(textsIn(pivot.messenger, c.thread).slice(1), [resultOf("c")]);
    await assertStopped(world, a);
    await assertStopped(world, b);
    assert.deepEqual(await pivot.probe.pendingReceipts(), []);
  });
});

test("CA5: aborting two of five Tickets leaves the other three untouched", TEST_OPTIONS, async () => {
  const names = ["n1", "n2", "n3", "n4", "n5"];
  await withCluster(names, async (world) => {
    const { cluster, pivot, telemetry } = world;
    const asks: Asked[] = [];
    for (const name of names) asks.push(await askFor(pivot, telemetry, name));
    await cluster.exec.whenAllFirstCalls(names);
    const stopped = [asks[1]!, asks[3]!];
    const running = [asks[0]!, asks[2]!, asks[4]!];
    for (const ask of stopped) await abortAndWait(world, ask);
    for (const ask of running) assert.equal((await pivot.core.read({ kind: "ticket", ticketId: ask.ticketId }))?.stage, "open");

    cluster.exec.releaseAll();
    await settled(pivot, telemetry, running);
    await telemetry.waitEnded("pivot.ticket", 5);
    for (const ask of running) assert.deepEqual(textsIn(pivot.messenger, ask.thread).slice(1), [resultOf(ask.name)]);
    for (const ask of stopped) await assertStopped(world, ask);
    const outcomes = telemetry.inner
      .getSpans()
      .filter((span) => span.name === "pivot.ticket")
      .map((span) => span.attributes?.outcome);
    assert.equal(outcomes.filter((outcome) => outcome === "completed").length, 3);
    assert.equal(outcomes.filter((outcome) => outcome === "aborted").length, 2);
  });
});
