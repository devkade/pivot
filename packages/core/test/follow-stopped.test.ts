import assert from "node:assert/strict";
import { test } from "node:test";
import { MemoryStorage } from "@earendil-works/pi-durable/storage/memory";
import { createFakeMessenger, type FakeMessenger } from "@pivot/extension-api/testing";
import { CoreError } from "../src/errors.ts";
import {
  countIn,
  deliverInput,
  execForFollowUps,
  mainForFollowUps,
  newTicket,
  periodsSettled,
  post,
  reopenUntilFaulted,
  RESULT2,
  withFollow,
} from "./follow-kit.ts";
import { deferred, observedTelemetry, SOURCE, startPivot, withTimeout, type Started, subscriptionsOf } from "./kit.ts";
import { crashAt, fell, profileExecutor, shield, TEST_OPTIONS } from "./recovery-kit.ts";

const stopped = (promise: Promise<unknown>) =>
  assert.rejects(promise, (error: unknown) => error instanceof CoreError && error.code === "ticket_stopped" && !error.retryable);

const statusOf = async (pivot: Started, ticketId: string) => (await pivot.probe.periods(ticketId)).at(-1)?.status;

test("SP1: a stopped ticket refuses messages, writes nothing, and still refuses after a reopen (I9)", TEST_OPTIONS, async () => {
  const hold = deferred();
  const main = mainForFollowUps();
  const exec = execForFollowUps({ gates: { 0: hold.promise } });
  const executor = profileExecutor({ submit: true });
  const base = new MemoryStorage();
  const messenger = createFakeMessenger();
  const telemetry = observedTelemetry();
  const first = await startPivot({ main, exec, executor: executor.extension, messenger, storage: shield(base), telemetry });
  let second: Started | undefined;
  try {
    const { ticketId, startThread } = await newTicket(first, () => executor.whenStarted(1));
    await withTimeout(exec.whenCalls(1), "the Executor's first model call, held at the gate");
    await first.probe.abortTicket(ticketId);
    hold.resolve();
    await telemetry.waitFor(async () => (await statusOf(first, ticketId)) === "stopped", "the ticket to stop");

    const trigger = await post(first, startThread, `ASK:${ticketId} please do it`);
    // Main's calls: the message (deliver), the tool result (reply), the reply's result.
    await withTimeout(main.whenCalls(3), "Main to try the deliver tool");
    assert.equal(main.calls[1]!.role, "toolResult");
    assert.match(main.calls[1]!.text, /^ticket_stopped: /);
    await stopped(first.core.deliver(deliverInput(ticketId, trigger)));

    const nothingWritten = async (pivot: Started) => {
      assert.deepEqual(await pivot.probe.periods(ticketId), [{ reason: "start", hasPrev: false, status: "stopped" }]);
      assert.deepEqual(subscriptionsOf(await pivot.core.read({ kind: "thread", threadKey: startThread as never })), { threadKey: startThread, tickets: [ticketId] });
      const disposition = await pivot.core.read({ kind: "disposition", source: SOURCE, triggerId: trigger.triggerId });
      assert.deepEqual(disposition?.kind === "main-session" ? disposition.delivered : undefined, []);
      assert.equal(executor.deliveries.length, 0);
      assert.equal(executor.starts.length, 1);
    };
    await nothingWritten(first);

    await first.stop();
    second = await startPivot({ main, exec, executor: executor.extension, messenger: messenger.restart(), storage: shield(base) });
    await stopped(second.core.deliver(deliverInput(ticketId, trigger)));
    await nothingWritten(second);
  } finally {
    hold.resolve();
    await second?.stop();
    await first.stop().catch(() => undefined);
  }
});

test("SP2: Main sees the refused card and creates a new ticket from the message; the stopped one is untouched", TEST_OPTIONS, async () => {
  const hold = deferred();
  await withFollow({ gates: { 0: hold.promise } }, async ({ pivot, executor, telemetry }) => {
    const { ticketId, startThread } = await newTicket(pivot, () => executor.whenStarted(1));
    await pivot.probe.abortTicket(ticketId);
    await telemetry.waitFor(async () => (await statusOf(pivot, ticketId)) === "stopped", "the ticket to stop");

    const trigger = await post(pivot, startThread, "FOLLOW: do it again");
    await withTimeout(executor.whenStarted(2), "the new ticket's Assignment");
    const disposition = await pivot.core.read({ kind: "disposition", source: SOURCE, triggerId: trigger.triggerId });
    assert.ok(disposition?.kind === "main-session");
    assert.equal(disposition.candidates[0], ticketId);
    assert.equal(disposition.started.length, 1);
    assert.notEqual(disposition.started[0], ticketId);
    assert.deepEqual(disposition.delivered, []);
    assert.deepEqual(await pivot.probe.periods(ticketId), [{ reason: "start", hasPrev: false, status: "stopped" }]);
    assert.equal(executor.deliveries.length, 0);
    hold.resolve();
  });
});

test("SP3: attaching a thread to a stopped ticket is refused before anything is written", TEST_OPTIONS, async () => {
  const hold = deferred();
  await withFollow({ gates: { 0: hold.promise } }, async ({ pivot, executor, telemetry }) => {
    const { ticketId, startThread } = await newTicket(pivot, () => executor.whenStarted(1));
    await pivot.probe.abortTicket(ticketId);
    await telemetry.waitFor(async () => (await statusOf(pivot, ticketId)) === "stopped", "the ticket to stop");

    const other = "fake:thread:other";
    const trigger = await post(pivot, other, `see {thread:${startThread}}`);
    await stopped(pivot.core.deliver(deliverInput(ticketId, trigger, true)));
    assert.deepEqual(subscriptionsOf(await pivot.core.read({ kind: "thread", threadKey: other as never })), { threadKey: other, tickets: [] });
    assert.deepEqual((await pivot.core.read({ kind: "ticket", ticketId }))?.threads, [startThread]);
    hold.resolve();
  });
});

test("FT1: a ticket that ended by a fault resumes on a follow-up; its fault note stays single", TEST_OPTIONS, async () => {
  const LIMIT = 2;
  const main = mainForFollowUps();
  const exec = execForFollowUps();
  const executor = profileExecutor({ submit: true });
  const base = new MemoryStorage();
  let messenger: FakeMessenger = createFakeMessenger();

  const firstCrash = crashAt("settle.before-seal");
  const first = await startPivot({ main, exec, executor: executor.extension, messenger, storage: firstCrash.wrap(base), testHooks: firstCrash.hooks, restartLimit: LIMIT });
  void messenger.emit({ text: "NEW: write hello.txt" }).catch(() => undefined);
  await fell(first, firstCrash);
  messenger = await reopenUntilFaulted({ main, exec, executor, base, messenger, restartLimit: LIMIT, kills: 1, faults: 1 });

  const startThread = messenger.openedThreads[0]!.threadKey;
  const telemetry = observedTelemetry();
  const final = await startPivot({ main, exec, executor: executor.extension, messenger: messenger.restart(), storage: shield(base), restartLimit: LIMIT, telemetry });
  try {
    const ticketId = ((await final.core.read({ kind: "disposition", source: SOURCE, triggerId: "msg-1" })) as unknown as { started: string[] }).started[0]!;
    assert.deepEqual(await final.probe.periods(ticketId), [{ reason: "start", hasPrev: false, status: "faulted" }]);

    void final.messenger.emit({ text: "FOLLOW: try again", inThread: startThread }).catch(() => undefined);
    await telemetry.waitEnded("pivot.deliver");
    await telemetry.waitFor(periodsSettled(final, ticketId, 2), "the resumed period to end and seal");
    assert.deepEqual(await final.probe.periods(ticketId), [
      { reason: "start", hasPrev: false, status: "faulted" },
      { reason: "resume", hasPrev: true, status: "completed" },
    ]);
    assert.equal((await final.core.read({ kind: "ticket", ticketId }))?.outcome?.text, RESULT2);
    assert.equal(main.calls.filter((last) => last.text.startsWith("[fault ticket")).length, 1, "one fault note, none for the resumed ticket");
    assert.equal(countIn(main.calls.map((last) => last.text), "delivery: resume"), 1, "the card offered a resume");
  } finally {
    await final.stop();
  }
});
