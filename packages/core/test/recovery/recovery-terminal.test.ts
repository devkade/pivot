import type { TriggerAPI } from "@pivot/extension-api";
import assert from "node:assert/strict";
import { test } from "node:test";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import { MemoryStorage } from "@earendil-works/pi-durable/storage/memory";
import { createFakeMessenger } from "@pivot/extension-api/testing";
import { ticketIdOf } from "../../src/ids.ts";
import { call, observedTelemetry, parseReport, parseTrigger, say, scripted, SOURCE, startPivot } from "../kit.ts";
import {
  armedBy,
  assertRecovered,
  crashAt,
  execThatReports,
  fell,
  fellArmed,
  homeChannelEmpty,
  mainThatRelays,
  profileExecutor,
  RESULT_TEXT,
  shield,
  TEST_OPTIONS,
  TICKET_ID,
  ticketTerminal,
} from "../recovery-kit.ts";
import type { FakeMessenger } from "@pivot/extension-api/testing";
import type { Storage } from "@earendil-works/pi-durable";
import { ctx } from "../kit.ts";

test("an aborted Ticket is not started again after a reopen", TEST_OPTIONS, async () => {
  const main = scripted(() => say("ok"));
  const exec = scripted(() => say("unused"));
  const { extension, conversations, whenStarted } = profileExecutor({ submit: false });
  const messenger = createFakeMessenger();
  const base = new MemoryStorage();
  const telemetry = observedTelemetry();

  const first = await startPivot({ main, exec, executor: extension, messenger, storage: shield(base), telemetry });
  const trigger = await messenger.emit({ text: "quiet", addressed: false });
  const ticketId = ticketIdOf(SOURCE, trigger.triggerId, 0);
  await first.core.createTicket({ source: SOURCE, triggerId: trigger.triggerId, brief: "work" });
  await whenStarted(1);
  assert.equal(conversations.length, 1);
  await first.probe.abortTicket(ticketId);
  await telemetry.waitFor(() => ticketTerminal(base), "the aborted Ticket to end");
  assert.equal((await first.core.read({ kind: "ticket", ticketId }))?.stage, "stopped");
  const posts = messenger.posts(messenger.openedThreads[0]!.threadKey).length;
  await first.stop();

  const second = await startPivot({ main, exec, executor: extension, messenger: messenger.restart(), storage: shield(base) });
  try {
    assert.equal(conversations.length, 1, "extension.start was not called for an aborted Ticket (I5)");
    assert.equal((await second.core.read({ kind: "ticket", ticketId }))?.stage, "stopped");
    assert.deepEqual(await second.core.read({ kind: "open-tickets" }), []);
    assert.equal(messenger.posts(messenger.openedThreads[0]!.threadKey).length, posts, "no new message");
  } finally {
    await second.stop();
  }
});

// CP-T2: the e2e twin (packages/e2e/test/recovery/terminal.kill.test.ts) SIGKILLs right after the abort's terminal
// commit, with the Executor's model call still live. The clean test above only closes with `first.stop()`, never a
// true crash; this one arms the storage once the abort's commit is durable, so every later commit
// (including Recovery's own) rejects, exactly what `crashAt`/`fell` do for a named failpoint.
test("an abort that crashes right after its terminal commit is not started again, posts nothing new, and leaves no open Ticket or pending Receipt", TEST_OPTIONS, async () => {
  const main = scripted(() => say("ok"));
  // Held for good: the Executor's model call is still in flight when the abort lands, as CP-T2's `holdExec` scenario requires.
  const exec = scripted(() => new Promise<AssistantMessage>(() => {}));
  const { extension, conversations, whenStarted } = profileExecutor({ submit: true });
  const messenger = createFakeMessenger();
  const base = new MemoryStorage();
  const { storage, arm } = armedBy(base);
  const telemetry = observedTelemetry();

  const first = await startPivot({ main, exec, executor: extension, messenger, storage, telemetry });
  const trigger = await messenger.emit({ text: "quiet", addressed: false });
  const ticketId = ticketIdOf(SOURCE, trigger.triggerId, 0);
  await first.core.createTicket({ source: SOURCE, triggerId: trigger.triggerId, brief: "work" });
  await whenStarted(1);
  assert.equal(conversations.length, 1, "the Assignment was started once before the abort");
  await first.probe.abortTicket(ticketId);
  await telemetry.waitFor(async () => (await first.core.read({ kind: "ticket", ticketId }))?.stage === "stopped", "the abort's terminal commit to land");
  arm();
  const posts = messenger.posts(messenger.openedThreads[0]!.threadKey).length;
  await fellArmed(first, Promise.resolve());

  const second = await startPivot({ main, exec, executor: extension, messenger: messenger.restart(), storage: shield(base) });
  try {
    assert.equal(conversations.length, 1, "extension.start was not called again for the aborted Ticket (I5)");
    assert.equal((await second.core.read({ kind: "ticket", ticketId }))?.stage, "stopped");
    assert.deepEqual(await second.core.read({ kind: "open-tickets" }), [], "the aborted Ticket is not open");
    assert.deepEqual(await second.probe.pendingReceipts(), []);
    assert.equal(messenger.posts(messenger.openedThreads[0]!.threadKey).length, posts, "no new message after the crash");
    homeChannelEmpty(second.messenger as FakeMessenger);
  } finally {
    await second.stop();
  }
});

async function faultedTickets(storage: Storage): Promise<number> {
  const page = await storage.scanTasks({ kind: "pivot.ticket" }, 20, undefined, ctx);
  return page.items.filter((task) => task.state.status === "terminal" && task.state.outcome.status === "faulted").length;
}

test("a Ticket cut off at the restart limit ends faulted: nothing duplicates on the way and Main is told exactly once", TEST_OPTIONS, async () => {
  const LIMIT = 2;
  const faults: string[] = [];
  const sources: TriggerAPI[] = [{ name: "audit", async start(_receive, context) {
    const stop = context.observe!((event) => { if (event.kind === "faulted") faults.push(event.ticketId); });
    return { async stop() { stop(); } };
  } }];
  const main = scripted((last) => {
    const trigger = parseTrigger(last.text);
    if (trigger) return call("create_ticket", { triggerRef: trigger.ref, brief: "write hello.txt containing hi" });
    const report = parseReport(last.text);
    if (report) return call("reply", { threadKey: report.thread, text: report.body });
    const fault = /^\[fault ticket (\S+)\] reply in thread (\S+)/.exec(last.text);
    if (fault) return call("reply", { threadKey: fault[2]!, text: "Sorry, the work did not finish." });
    return say("ok");
  });
  const exec = execThatReports();
  const { extension } = profileExecutor({ submit: true });
  const base = new MemoryStorage();
  let messenger: FakeMessenger = createFakeMessenger();

  const firstCrash = crashAt("settle.before-seal");
  const first = await startPivot({ main, exec, executor: extension, messenger, storage: firstCrash.wrap(base), testHooks: firstCrash.hooks, restartLimit: LIMIT });
  void messenger.emit({ text: "please write hello.txt" }).catch(() => undefined);
  await fell(first, firstCrash);
  let kills = 1;

  for (;;) {
    assert.ok(kills <= LIMIT + 2, "the Ticket faulted within the bound");
    messenger = messenger.restart();
    const crash = crashAt("settle.before-seal");
    const telemetry = observedTelemetry();
    const opened = await startPivot({ main, exec, executor: extension, messenger, storage: crash.wrap(base), testHooks: crash.hooks, restartLimit: LIMIT, telemetry, sources }).then(
      (started) => ({ started }),
      (error: unknown) => ({ error }),
    );
    if ("error" in opened) {
      await crash.hit;
      kills += 1;
      continue;
    }
    const next = opened.started;
    const outcome = await Promise.race([
      crash.hit.then(() => "crashed" as const),
      telemetry.waitFor(async () => (await faultedTickets(base)) === 1, "the Ticket to fault").then(() => "faulted" as const),
    ]);
    if (outcome === "crashed") {
      await fell(next, crash);
      kills += 1;
      continue;
    }
    try {
      const thread = messenger.openedThreads[0]!.threadKey;
      await telemetry.waitFor(async () => messenger.posts(thread).some((post) => post.text.startsWith("Sorry")), "Main to tell the person");
      assert.ok(kills >= LIMIT && kills <= LIMIT + 1, `faulted after ${kills} kills with restartLimit ${LIMIT}`);
      const posts = messenger.posts(thread);
      // This Main says nothing after create_ticket, and the core posts no start notice for it.
      assert.equal(posts.filter((post) => post.text.startsWith("On it:")).length, 0, "no core start notice on the way");
      assert.equal(posts.filter((post) => post.text === RESULT_TEXT).length, 1, "one result on the way");
      assert.equal(posts.filter((post) => post.text.startsWith("Sorry")).length, 1, "one tell-the-person message");
      assert.equal(main.calls.filter((last) => last.text.startsWith("[fault ticket")).length, 1, "one fault note");
      assert.deepEqual(await next.core.read({ kind: "open-tickets" }), [], "a faulted Ticket is out of open-tickets");
      assert.ok(await next.core.read({ kind: "ticket", ticketId: TICKET_ID }));
    } finally {
      await next.stop();
    }
    break;
  }

  const again = await startPivot({ main, exec, executor: extension, messenger: messenger.restart(), storage: shield(base), restartLimit: LIMIT, sources });
  try {
    await again.probe.sweepOutbox();
    assert.deepEqual(faults, [TICKET_ID]);
    assert.equal(main.calls.filter((last) => last.text.startsWith("[fault ticket")).length, 1, "a later open does not note the fault again");
    assert.equal(messenger.posts(messenger.openedThreads[0]!.threadKey).length, 2, "the result and the one message about the fault; nothing else (this Main says no start line, and the core posts none)");
  } finally {
    await again.stop();
  }
});

test("a Completed Ticket is not started again by any later open", TEST_OPTIONS, async () => {
  const main = mainThatRelays();
  const exec = execThatReports();
  const { extension, conversations } = profileExecutor({ submit: true });
  const messenger = createFakeMessenger();
  const base = new MemoryStorage();
  const telemetry = observedTelemetry();
  const first = await startPivot({ main, exec, executor: extension, messenger, storage: shield(base), telemetry });
  await messenger.emit({ text: "please write hello.txt" });
  await telemetry.waitFor(async () => (await ticketTerminal(base)) && (await first.probe.pendingReceipts()).length === 0, "the Ticket to complete");
  const started = conversations.length;
  await first.stop();

  const second = observedTelemetry();
  const reopened = await startPivot({ main, exec, executor: extension, messenger: messenger.restart(), storage: shield(base), telemetry: second });
  try {
    await assertRecovered({
      pivot: reopened,
      messenger: reopened.messenger as FakeMessenger,
      telemetry: second,
      storage: base,
      conversations,
      main,
      exec,
      reopen: () => Promise.reject(new Error("not used")),
    });
    assert.equal(conversations.length, started, "extension.start was not called again");
    const pass = second.inner.getSpans().find((span) => span.name === "pivot.recovery");
    assert.equal(pass?.attributes?.assignments, 0);
  } finally {
    await reopened.stop();
  }
});

// RL-below: the e2e twin (packages/e2e/test/recovery/restart-limit.kill.test.ts, "below the limit the Ticket still
// completes") kills the same Ticket twice at settle.before-seal with a restart limit of 3, two kills short of the
// limit, and expects a plain completion with no fault note. The test above ("ends faulted") only proves the boundary
// at or past the limit; this proves a Ticket crashed more than once, but still below it, converges normally.
test("a Ticket cut off twice below the restart limit still completes with full invariants", TEST_OPTIONS, async () => {
  const LIMIT = 3;
  const main = mainThatRelays();
  const exec = execThatReports();
  const { extension, conversations } = profileExecutor({ submit: true });
  const base = new MemoryStorage();
  let messenger: FakeMessenger = createFakeMessenger();

  const firstCrash = crashAt("settle.before-seal");
  const first = await startPivot({ main, exec, executor: extension, messenger, storage: firstCrash.wrap(base), testHooks: firstCrash.hooks, restartLimit: LIMIT });
  void messenger.emit({ text: "please write hello.txt" }).catch(() => undefined);
  await fell(first, firstCrash);

  for (let kill = 1; kill < LIMIT - 1; kill++) {
    messenger = messenger.restart();
    const crash = crashAt("settle.before-seal");
    const opened = await startPivot({ main, exec, executor: extension, messenger, storage: crash.wrap(base), testHooks: crash.hooks, restartLimit: LIMIT }).then(
      (started) => ({ started }),
      (error: unknown) => ({ error }),
    );
    if ("error" in opened) {
      await crash.hit;
      continue;
    }
    await fell(opened.started, crash);
  }

  const telemetry = observedTelemetry();
  const reopened = await startPivot({ main, exec, executor: extension, messenger: messenger.restart(), storage: shield(base), telemetry, restartLimit: LIMIT });
  try {
    await assertRecovered({
      pivot: reopened,
      messenger: reopened.messenger as FakeMessenger,
      telemetry,
      storage: base,
      conversations,
      main,
      exec,
      reopen: () => Promise.reject(new Error("not used")),
    });
    const posts = reopened.messenger.posts(reopened.messenger.openedThreads[0]!.threadKey);
    assert.ok(!posts.some((post) => post.text.startsWith("Sorry")), "below the limit, Main was never told about a fault");
    assert.equal(await faultedTickets(base), 0, "no Ticket ends faulted below the limit");
  } finally {
    await reopened.stop();
  }
});
