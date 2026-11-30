import assert from "node:assert/strict";
import { test } from "node:test";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { MemoryStorage } from "@earendil-works/pi-durable/storage/memory";
import { threadKey, type Trigger } from "@pivot/extension-api";
import { createFakeMessenger } from "@pivot/extension-api/testing";
import { ticketIdOf } from "../src/ids.ts";
import {
  askFor,
  askOf,
  assertAllCompleted,
  MAIN_START,
  mainForAsks,
  profileExecutorPerTicket,
  resultOf,
  settled,
  TEST_OPTIONS,
  textsIn,
  threadOf,
  until,
  withCluster,
} from "./concurrent-kit.ts";
import { deferred, observedTelemetry, parseReport, parseTrigger, say, scripted, SOURCE, startPivot, withTimeout } from "./kit.ts";
import { crashAt, fell, shield } from "./recovery-kit.ts";

const REUSED_PROVIDER_CALL_ID = "call_1";

const ticketSpans = (telemetry: { readonly inner: { getSpans(): readonly { name: string; settled?: boolean; attributes?: Record<string, unknown> }[] } }) =>
  telemetry.inner.getSpans().filter((span) => span.name === "pivot.ticket");

test("CF1: two Tickets run at once, each in its own thread, and neither sees the other's result", TEST_OPTIONS, async () => {
  await withCluster(["a", "b"], async ({ cluster, pivot, telemetry }) => {
    const a = await askFor(pivot, telemetry, "a");
    const b = await askFor(pivot, telemetry, "b");
    await cluster.exec.whenAllFirstCalls(["a", "b"]);
    assert.equal((await pivot.core.read({ kind: "open-tickets" })).length, 2, "both Tickets are open at once");
    assert.notEqual(a.thread, b.thread);

    cluster.exec.release("b");
    await settled(pivot, telemetry, [b]);
    assert.equal((await pivot.core.read({ kind: "ticket", ticketId: a.ticketId }))?.stage, "open", "a is still running while b is done");
    cluster.exec.release("a");
    await settled(pivot, telemetry, [a, b]);

    await assertAllCompleted(pivot, [a, b]);
    for (const [own, other] of [
      [a, b],
      [b, a],
    ] as const) {
      const texts = textsIn(pivot.messenger, own.thread);
      assert.equal(texts.length, 2);
      assert.equal(texts[0], MAIN_START, "Main's own start line opens the thread");
      assert.equal(texts[1], resultOf(own.name));
      assert.ok(!texts.includes(resultOf(other.name)));
    }

    const relayed = cluster.main.calls.map((last) => last.text);
    assert.equal(relayed.filter((text) => text.startsWith("[trigger ")).length, 2, "each Trigger was relayed once");
    const reports = relayed.flatMap((text) => {
      const report = parseReport(text);
      return report ? [report] : [];
    });
    assert.equal(reports.length, 2, "each Report was relayed once");
    for (const ask of [a, b]) {
      assert.equal(reports.find((report) => report.ticketId === ask.ticketId)?.thread, ask.thread, "a Report names its own Ticket's thread");
    }

    await telemetry.waitEnded("pivot.ticket", 2);
    const spans = ticketSpans(telemetry);
    assert.equal(spans.length, 2);
    assert.equal(new Set(spans.map((span) => span.attributes?.ticketId)).size, 2, "distinct ticketId attributes");
    assert.ok(spans.every((span) => span.settled && span.attributes?.outcome === "completed"));

    const dirs = [a, b].map((ask) => cluster.executor.workDirs.get(ask.ticketId));
    assert.notEqual(dirs[0], dirs[1]);
    for (const [index, ask] of [a, b].entries()) assert.ok(dirs[index]?.includes(ask.ticketId), "the work directory is named by its ticket id");
  });
});

test("CF2: five Tickets run at once and finish independently in reverse order", TEST_OPTIONS, async () => {
  const names = ["n1", "n2", "n3", "n4", "n5"];
  await withCluster(names, async ({ cluster, pivot, telemetry }) => {
    const asks = [];
    for (const name of names) asks.push(await askFor(pivot, telemetry, name));
    await cluster.exec.whenAllFirstCalls(names);
    assert.equal((await pivot.core.read({ kind: "open-tickets" })).length, 5);

    for (const ask of [...asks].reverse()) {
      cluster.exec.release(ask.name);
      await settled(pivot, telemetry, [ask]);
    }

    assert.deepEqual(await pivot.core.read({ kind: "open-tickets" }), []);
    assert.equal(new Set(asks.map((ask) => ask.thread)).size, 5);
    await assertAllCompleted(pivot, asks);
    assert.deepEqual(await pivot.probe.pendingReceipts(), [], "the outbox index is empty");
    await telemetry.waitEnded("pivot.ticket", 5);
    assert.equal(ticketSpans(telemetry).filter((span) => span.attributes?.outcome === "completed").length, 5);
    let acks = 0;
    let replies = 0;
    for (const ask of asks) {
      for (const post of pivot.messenger.posts(ask.thread)) {
        if (post.text === MAIN_START) acks += 1;
        if (post.messageId!.startsWith("r_")) replies += 1;
      }
    }
    // Every post is Main's own `reply`: its start line and the relayed result. Nothing was posted by the core.
    assert.deepEqual([acks, replies], [5, 10]);
  });
});

test("CF3: one Trigger can start two Tickets in one Main message; they share one Start Thread", TEST_OPTIONS, async () => {
  const main = scripted((last) => {
    const trigger = parseTrigger(last.text);
    if (trigger) {
      return fauxAssistantMessage(
        [
          fauxToolCall("create_ticket", { triggerRef: trigger.ref, brief: "do a", index: 0 }),
          fauxToolCall("create_ticket", { triggerRef: trigger.ref, brief: "do b", index: 1 }),
        ],
        { stopReason: "toolUse" },
      );
    }
    const report = parseReport(last.text);
    if (report) return fauxAssistantMessage([fauxToolCall("reply", { threadKey: report.thread, text: report.body })], { stopReason: "toolUse" });
    return say("ok");
  });
  const messenger = createFakeMessenger();
  const opened: string[] = [];
  const inner = messenger.openThread!.bind(messenger);
  (messenger as { openThread: typeof inner }).openThread = async (trigger, title) => {
    const key = await inner(trigger, title);
    opened.push(key);
    return key;
  };
  await withCluster(
    ["a", "b"],
    async ({ cluster, pivot, telemetry }) => {
      const trigger = await pivot.messenger.emit({ text: "please do both" });
      const idA = ticketIdOf(SOURCE, trigger.triggerId, 0);
      const idB = ticketIdOf(SOURCE, trigger.triggerId, 1);
      assert.notEqual(idA, idB);
      await cluster.exec.whenAllFirstCalls(["a", "b"]);
      const threadA = await threadOf(pivot.core, idA);
      const threadB = await threadOf(pivot.core, idB);
      assert.equal(threadA, threadB, "one Start Thread");
      assert.equal(pivot.messenger.openedThreads.length, 1);
      assert.ok(opened.length >= 2 && opened.every((key) => key === threadA), "every openThread call answered the same thread");
      assert.deepEqual([...((await pivot.core.read({ kind: "thread", threadKey: threadA }))?.tickets ?? [])].sort(), [idA, idB].sort());
      const disposition = await pivot.core.read({ kind: "disposition", source: SOURCE, triggerId: trigger.triggerId });
      assert.equal(disposition?.kind, "main-session");
      assert.deepEqual(disposition?.kind === "main-session" ? [...disposition.started].sort() : [], [idA, idB].sort());

      cluster.exec.releaseAll();
      await until(telemetry, "both results in the shared thread", () => {
        const texts = textsIn(pivot.messenger, threadA);
        return texts.includes(resultOf("a")) && texts.includes(resultOf("b"));
      });
      const texts = textsIn(pivot.messenger, threadA);
      assert.ok(!texts.some((text) => text.startsWith("On it:")), "the core posted no start notice for either Ticket");
      assert.equal(texts.filter((text) => text === resultOf("a")).length, 1);
      assert.equal(texts.filter((text) => text === resultOf("b")).length, 1);
    },
    { main, messenger },
  );
});

test("CF4: a slow Main turn never blocks a Ticket; the results wait in Main's queue and arrive once", TEST_OPTIONS, async () => {
  const hold = deferred();
  await withCluster(
    ["a", "b"],
    async ({ cluster, pivot, telemetry }) => {
      const a = await askFor(pivot, telemetry, "a");
      const b = await askFor(pivot, telemetry, "b");
      await cluster.exec.whenAllFirstCalls(["a", "b"]);
      await pivot.messenger.emit({ text: "quick hold" });
      await withTimeout(
        (async () => {
          // Main also says a start line per Ticket, so the held turn is found by its card, not by a call count.
          while (!cluster.main.calls.some((last) => last.text.startsWith("[trigger ") && askOf(last.text).includes("hold"))) await new Promise((r) => setTimeout(r, 10));
        })(),
        "Main to start the held turn",
      );

      cluster.exec.releaseAll();
      await until(telemetry, "both Tickets to complete while Main is held", async () => {
        const stages = await Promise.all([a, b].map(async (ask) => (await pivot.core.read({ kind: "ticket", ticketId: ask.ticketId }))?.stage));
        return stages.every((stage) => stage === "completed");
      });
      const heldAt = cluster.main.calls.findIndex((last) => last.text.startsWith("[trigger ") && askOf(last.text).includes("hold"));
      assert.equal(cluster.main.calls.length, heldAt + 1, "no report reached Main while its turn was held");
      for (const ask of [a, b]) assert.deepEqual(textsIn(pivot.messenger, ask.thread), [MAIN_START], "only Main's start line so far");
      assert.deepEqual(textsIn(pivot.messenger, pivot.messenger.channel), []);

      hold.resolve();
      await settled(pivot, telemetry, [a, b]);
      await until(telemetry, "the quick answer", () => textsIn(pivot.messenger, pivot.messenger.channel).length === 1);
      assert.deepEqual(textsIn(pivot.messenger, pivot.messenger.channel), ["quick:quick hold"]);
      await assertAllCompleted(pivot, [a, b]);
    },
    { main: mainForAsks({ hold }) },
  );
});

test("CF5: five receives and five createTicket calls at once lose no update", TEST_OPTIONS, async () => {
  const executor = profileExecutorPerTicket({ onStart: async () => "handled" });
  const messenger = createFakeMessenger();
  const telemetry = observedTelemetry();
  const pivot = await startPivot({ main: scripted(() => say("ok")), executor: executor.extension, messenger, telemetry });
  try {
    const triggers: Trigger[] = [0, 1, 2, 3, 4].map((index) => ({
      source: SOURCE,
      triggerId: `batch-${index}`,
      threadKeys: [threadKey(`fake:person-${index}`)],
      author: { id: `person-${index}` },
      text: `do n${index}`,
      addressed: true,
      receivedAt: index,
      raw: {},
    }));
    const received = await Promise.all(triggers.map((trigger) => pivot.core.receive(trigger)));
    assert.ok(received.every((result) => result.result === "accepted"));

    const created = await Promise.all(triggers.map((trigger) => pivot.core.createTicket({ source: SOURCE, triggerId: trigger.triggerId, brief: trigger.text })));
    assert.ok(created.every((result) => result.created));
    assert.equal(new Set(created.map((result) => result.ticketId)).size, 5);
    assert.equal(new Set(created.map((result) => result.startThread)).size, 5);

    assert.deepEqual(await pivot.probe.pendingReceipts(), [], "no pending Receipt, no lost outbox update");
    for (const [index, result] of created.entries()) {
      // Creation through the API posts nothing: only the held line exists, waiting for silence it may never see.
      assert.equal((await pivot.core.read({ kind: "receipt", messageId: `open:${result.ticketId}` }))?.status, "pending");
      assert.deepEqual((await pivot.core.read({ kind: "thread", threadKey: result.startThread }))?.tickets, [result.ticketId], "a thread subscribes its own Ticket only");
      const disposition = await pivot.core.read({ kind: "disposition", source: SOURCE, triggerId: triggers[index]!.triggerId });
      assert.deepEqual(disposition?.kind === "main-session" ? disposition.started : undefined, [result.ticketId]);
    }
    assert.equal((await pivot.core.read({ kind: "open-tickets" })).length, 5);
  } finally {
    await pivot.stop();
  }
});

test("CF6: a rejected receive for one thread leaves the others flowing; its catch-up delivers it once", TEST_OPTIONS, async () => {
  let failing = 2;
  const hits: string[] = [];
  await withCluster(
    [],
    async ({ pivot, telemetry }) => {
      const { messenger } = pivot;
      const threadB = threadKey("fake:thread-b");
      await messenger.emit({ text: "quick a" });
      assert.equal(messenger.receiveFailures.length, 1, "the channel's first delivery was rejected");
      await messenger.emit({ text: "quick b", inThread: threadB });
      await until(telemetry, "b's answer", () => textsIn(messenger, threadB).length === 1);
      assert.deepEqual(textsIn(messenger, threadB), ["quick:quick b"]);
      assert.deepEqual(textsIn(messenger, messenger.channel), [], "a is still undelivered");
      assert.equal(messenger.receiveFailures.length, 2, "the retry before b's post was rejected too");

      await messenger.catchUpBehind();
      await until(telemetry, "a's answer", () => textsIn(messenger, messenger.channel).length === 1);
      assert.deepEqual(textsIn(messenger, messenger.channel), ["quick:quick a"]);
      assert.deepEqual(textsIn(messenger, threadB), ["quick:quick b"], "b was answered once");
      await messenger.catchUpBehind();
      assert.equal(messenger.unacknowledged.length, 0);
      assert.equal(messenger.receiveFailures.length, 2);
    },
    {
      testHooks: {
        async failpoint(name) {
          if (name !== "receive.before-commit") return;
          hits.push(name);
          if (failing > 0) {
            failing -= 1;
            throw new Error("receive rejected (injected)");
          }
        },
      },
    },
  );
  assert.equal(hits.length, 4, "a, a again, b, a again");
});

test("CF7: two replies to different threads in different turns post twice even when the provider reuses one tool-call id", TEST_OPTIONS, async () => {
  const main = scripted((last) => {
    const trigger = parseTrigger(last.text);
    if (!trigger) return say("ok");
    return fauxAssistantMessage(
      [fauxToolCall("reply", { threadKey: trigger.thread, text: `answer in ${trigger.thread}` }, { id: REUSED_PROVIDER_CALL_ID })],
      { stopReason: "toolUse" },
    );
  });
  const threadA = threadKey("fake:thread-a");
  const threadB = threadKey("fake:thread-b");
  await withCluster(
    [],
    async ({ pivot, telemetry }) => {
      await pivot.messenger.emit({ text: "first", inThread: threadA });
      await until(telemetry, "the first reply", () => pivot.messenger.posts(threadA).length === 1);
      await pivot.messenger.emit({ text: "second", inThread: threadB });
      await until(telemetry, "the second reply", () => pivot.messenger.posts(threadB).length === 1);

      assert.deepEqual(textsIn(pivot.messenger, threadA), ["answer in fake:thread-a"]);
      assert.deepEqual(textsIn(pivot.messenger, threadB), ["answer in fake:thread-b"]);
      const ids = [...pivot.messenger.posts(threadA), ...pivot.messenger.posts(threadB)].map((post) => post.messageId);
      assert.equal(new Set(ids).size, 2, "two distinct Receipts");
      assert.ok(ids.every((id) => id?.startsWith("r_")));
    },
    { main },
  );
});

test("CF7: a reply cut off after its Receipt commit is sent once after the reopen, and a later reply with the same provider id still posts", TEST_OPTIONS, async () => {
  const main = scripted((last) => {
    const trigger = parseTrigger(last.text);
    if (!trigger) return say("ok");
    return fauxAssistantMessage(
      [fauxToolCall("reply", { threadKey: trigger.thread, text: `answer in ${trigger.thread}` }, { id: REUSED_PROVIDER_CALL_ID })],
      { stopReason: "toolUse" },
    );
  });
  const threadA = threadKey("fake:thread-a");
  const threadB = threadKey("fake:thread-b");
  const base = new MemoryStorage();
  const crash = crashAt("reply.after-receipt-commit");
  const messenger = createFakeMessenger();
  const executor = profileExecutorPerTicket();

  const first = await startPivot({ main, executor: executor.extension, messenger, storage: crash.wrap(base), testHooks: crash.hooks });
  void messenger.emit({ text: "first", inThread: threadA }).catch(() => undefined);
  await fell(first, crash);

  const telemetry = observedTelemetry();
  const platform = messenger.restart();
  const second = await startPivot({ main, executor: executor.extension, messenger: platform, storage: shield(base), telemetry });
  try {
    await until(telemetry, "the first reply after Recovery", async () => platform.posts(threadA).length === 1 && (await second.probe.pendingReceipts()).length === 0);
    await platform.emit({ text: "second", inThread: threadB });
    await until(telemetry, "the second reply", () => platform.posts(threadB).length === 1);
    assert.equal(platform.posts(threadA).length, 1, "the replayed reply posted once");
    assert.equal(platform.posts(threadB).length, 1);
    assert.deepEqual(await second.probe.pendingReceipts(), []);
  } finally {
    await second.stop();
  }
});
