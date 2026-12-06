import assert from "node:assert/strict";
import { test } from "node:test";
import {
  askFor,
  barrierCrash,
  createCluster,
  emitAsk,
  resultOf,
  settled,
  TEST_OPTIONS,
  textsIn,
  until,
  withCluster,
  type ProfileExecutorOptions,
} from "./concurrent-kit.ts";
import { parseReport, relayNames } from "./kit.ts";
import { fell } from "./recovery-kit.ts";

const FAILED_A = "FAILED:a";

const failedReportForA: NonNullable<ProfileExecutorOptions["onStart"]> = async (assignment, context) => {
  if (assignment.brief !== "do a") return;
  await context.core.report({ ticketId: assignment.ticketId, state: "failed", text: FAILED_A });
  return "handled";
};

const isA = (brief: string): boolean => brief === "do a";

test("CX1: one Executor reporting failed leaves the other Ticket and its thread untouched", TEST_OPTIONS, async () => {
  await withCluster(
    ["a", "b"],
    async ({ cluster, pivot, telemetry }) => {
      const a = await askFor(pivot, telemetry, "a");
      const b = await askFor(pivot, telemetry, "b");
      cluster.exec.release("b");
      await settled(pivot, telemetry, [b]);
      await until(telemetry, "a's failure in a's thread", () => textsIn(pivot.messenger, a.thread).includes(FAILED_A));

      const viewA = await pivot.core.read({ kind: "ticket", ticketId: a.ticketId });
      assert.equal(viewA?.stage, "open", "a failed Ticket can still be retried");
      assert.equal(viewA?.status, "failed");
      assert.equal(viewA?.latestReport?.state, "failed");
      assert.deepEqual(textsIn(pivot.messenger, a.thread).slice(1), [FAILED_A]);
      assert.deepEqual(textsIn(pivot.messenger, b.thread).slice(1), [resultOf("b")]);
      assert.equal(cluster.exec.callsOf("a"), 0, "a never reached a model");

      const spans = () => telemetry.inner.getSpans().filter((span) => span.name === "pivot.ticket");
      const spanOf = (ticketId: string) => spans().find((span) => span.attributes?.ticketId === ticketId);
      await until(telemetry, "a's period to end", () => spanOf(a.ticketId)?.settled === true);
      assert.equal(spanOf(b.ticketId)?.settled, true);
      assert.equal(spanOf(b.ticketId)?.attributes?.outcome, "completed");
      assert.equal(spanOf(a.ticketId)?.settled, true, "a's period ended with its failed Report");
      assert.deepEqual((await pivot.core.read({ kind: "open-tickets" })).map((view) => view.ticketId), [], "an ended period is no running Ticket");
      for (const ask of [a, b]) {
        for (const post of pivot.messenger.posts(ask.thread)) {
          assert.equal((await pivot.core.read({ kind: "receipt", messageId: post.messageId! }))?.status, "sent");
        }
      }
      const reports = cluster.main.calls.flatMap((last) => (parseReport(last.text) ? [parseReport(last.text)!] : []));
      assert.deepEqual(reports.map((report) => report.ticketId).sort(), [a.ticketId, b.ticketId].sort());
    },
    { executor: { onStart: failedReportForA } },
  );
});

test("CX2: a start that throws fails that Ticket only; the other Ticket runs and completes", TEST_OPTIONS, async () => {
  await withCluster(["a", "b"], async ({ cluster, pivot, telemetry }) => {
    cluster.executor.failStart(isA, 1);
    const a = await askFor(pivot, telemetry, "a");
    const b = await askFor(pivot, telemetry, "b");
    cluster.exec.release("b");
    await settled(pivot, telemetry, [b]);
    await until(telemetry, "a's failure note in a's thread", () => textsIn(pivot.messenger, a.thread).some((text) => text.includes("start failed for do a")));

    const viewA = await pivot.core.read({ kind: "ticket", ticketId: a.ticketId });
    assert.equal(viewA?.stage, "open");
    assert.equal(viewA?.latestReport?.state, "failed");
    assert.equal(cluster.executor.startsOf(a.ticketId).length, 1);
    assert.deepEqual(textsIn(pivot.messenger, b.thread).slice(1), [resultOf("b")]);
    assert.equal(textsIn(pivot.messenger, b.thread).length, 2);
    assert.equal(
      cluster.main.calls.filter((last) => relayNames(last.text, a.ticketId)).length,
      1,
      "a's failure was relayed once",
    );
  });
});

test("CX3: a start that throws during Recovery does not stop the pass; the other Ticket is started and completes", TEST_OPTIONS, async () => {
  const cluster = createCluster(["a", "b"]);
  const crash = barrierCrash("ticket.after-start-commit", 2);
  const asks = [] as Awaited<ReturnType<typeof emitAsk>>[];
  const first = await cluster.open(crash);
  asks.push(await emitAsk(first.pivot.messenger, "a"));
  asks.push(await emitAsk(first.pivot.messenger, "b"));
  await fell(first.pivot, crash);
  assert.equal(cluster.executor.starts.length, 0, "both Tickets were cut off before their first start");

  cluster.executor.failStart(isA, 1);
  cluster.exec.release("b");
  const { pivot, telemetry } = await cluster.open();
  try {
    const [a, b] = asks as [(typeof asks)[number], (typeof asks)[number]];
    await settled(pivot, telemetry, [b]);
    const threadA = (await pivot.core.read({ kind: "ticket", ticketId: a.ticketId }))!.startThread;
    await until(telemetry, "a's failure note in a's thread", () => textsIn(pivot.messenger, threadA).some((text) => text.includes("start failed for do a")));

    const pass = telemetry.inner.getSpans().find((span) => span.name === "pivot.recovery");
    assert.equal(pass?.attributes?.assignments, 2);
    assert.equal(cluster.executor.startsOf(a.ticketId).length, 1);
    assert.equal(cluster.executor.startsOf(b.ticketId).length, 1);
    assert.equal((await pivot.core.read({ kind: "ticket", ticketId: a.ticketId }))?.latestReport?.state, "failed");
    assert.equal(cluster.main.calls.filter((last) => relayNames(last.text, a.ticketId)).length, 1, "a's failure was relayed once");
    const threadB = (await pivot.core.read({ kind: "ticket", ticketId: b.ticketId }))!.startThread;
    assert.deepEqual(textsIn(pivot.messenger, threadB).slice(1), [resultOf("b")]);
    assert.equal(textsIn(pivot.messenger, threadB).length, 2);
    assert.equal((await pivot.core.read({ kind: "ticket", ticketId: b.ticketId }))?.assignments, 1);
    assert.deepEqual(await pivot.probe.pendingReceipts(), []);
  } finally {
    await pivot.stop();
  }
});
