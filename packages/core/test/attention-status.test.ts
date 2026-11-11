import assert from "node:assert/strict";
import { test } from "node:test";
import { MemoryStorage } from "@earendil-works/pi-durable/storage/memory";
import type { Trigger } from "@pivot/extension-api";
import { createFakeExecutor, createFakeMessenger } from "@pivot/extension-api/testing";
import { triggerRefOf } from "../src/ids.ts";
import type { TicketView } from "../src/index.ts";
import { execForFollowUps, mainForFollowUps, reopenUntilFaulted } from "./follow-kit.ts";
import { parseCandidates } from "./follow-format.ts";
import {
  deferred,
  failingExecutorScript,
  observedTelemetry,
  parseReport,
  parseTrigger,
  say,
  scripted,
  SOURCE,
  startPivot,
  withPivot,
  withTimeout,
  type ObservedTelemetry,
  type Started,
} from "./kit.ts";
import { crashAt, fell, profileExecutor, shield, TEST_OPTIONS, TICKET_ID } from "./recovery-kit.ts";

function watchedMain() {
  const relays = new Map<string, ReturnType<typeof deferred<string>>>();
  const slot = (ref: string) => {
    let entry = relays.get(ref);
    if (!entry) {
      entry = deferred<string>();
      relays.set(ref, entry);
    }
    return entry;
  };
  const main = scripted((last) => {
    const trigger = parseTrigger(last.text);
    if (trigger) slot(trigger.ref).resolve(last.text);
    return say("ok");
  });
  return {
    main,
    relayOf: (trigger: Trigger) => withTimeout(slot(triggerRefOf(SOURCE, trigger.triggerId)).promise, `the relay of ${trigger.triggerId}`),
  };
}

async function openTicket(pivot: Started, telemetry: ObservedTelemetry, index: number) {
  const trigger = await pivot.messenger.emit({ text: `start ${index}`, addressed: false });
  const { ticketId, startThread } = await pivot.core.createTicket({ source: SOURCE, triggerId: trigger.triggerId, brief: `work ${index}` });
  await telemetry.waitEnded("pivot.outbox.send", index + 1);
  return { ticketId, startThread };
}

const cardsOf = async (pivot: Started, relayOf: (trigger: Trigger) => Promise<string>, thread: string, text = "how is it going?") =>
  parseCandidates(await relayOf(await pivot.messenger.emit({ text, inThread: thread as never }))).cards;

test("ST1: an open Ticket's card carries its status and questions; working and ended cards do not", TEST_OPTIONS, async () => {
  const { main, relayOf } = watchedMain();
  const telemetry = observedTelemetry();
  await withPivot({ main, executor: createFakeExecutor(), telemetry }, async (pivot) => {
    const working = await openTicket(pivot, telemetry, 0);
    const asking = await openTicket(pivot, telemetry, 1);
    const ended = await openTicket(pivot, telemetry, 2);
    await pivot.core.report({ ticketId: working.ticketId, state: "progress", text: "halfway" });
    await pivot.core.report({ ticketId: asking.ticketId, state: "progress", text: "partial", question: "limit to after 2020?" });
    await pivot.core.report({ ticketId: ended.ticketId, state: "ready", text: "done" });
    await telemetry.waitEnded("pivot.ticket");

    assert.deepEqual(await cardsOf(pivot, relayOf, working.startThread), [
      { ticketId: working.ticketId, stage: "open", title: "work 0", via: ["start-thread"], latest: "progress: halfway", delivery: "continue" },
    ]);

    const [asked] = await cardsOf(pivot, relayOf, asking.startThread);
    assert.equal(asked!.stage, "open");
    assert.equal(asked!.status, "attention");
    assert.deepEqual(asked!.question, [{ id: "q1", blocking: false, text: "limit to after 2020?" }]);
    assert.equal(asked!.delivery, "continue");

    const [done] = await cardsOf(pivot, relayOf, ended.startThread);
    assert.equal(done!.stage, "completed");
    assert.equal(done!.status, undefined);
    assert.equal(done!.question, undefined);
  });
});

test("ST2: blocked and idle cards, an open card ahead of an ended one", TEST_OPTIONS, async () => {
  const { main, relayOf } = watchedMain();
  const telemetry = observedTelemetry();
  await withPivot({ main, executor: createFakeExecutor(), telemetry }, async (pivot) => {
    const blocked = await openTicket(pivot, telemetry, 0);
    const idle = await openTicket(pivot, telemetry, 1);
    const ended = await openTicket(pivot, telemetry, 2);
    await pivot.core.report({ ticketId: blocked.ticketId, state: "blocked", text: "need the range", question: "which range?" });
    await pivot.core.report({ ticketId: idle.ticketId, state: "idle", text: "waiting for the build" });
    await pivot.core.report({ ticketId: ended.ticketId, state: "ready", text: "done" });
    await telemetry.waitEnded("pivot.ticket");

    const pointing = `see {thread:${ended.startThread}} and {thread:${blocked.startThread}} and {thread:${idle.startThread}}`;
    const cards = parseCandidates(await relayOf(await pivot.messenger.emit({ text: pointing })))
      .cards;
    assert.equal(cards.length, 3);
    assert.equal(cards[2]!.ticketId, ended.ticketId, "the ended Ticket comes after the open ones");
    const byId = new Map(cards.map((card) => [card.ticketId, card]));

    const blockedCard = byId.get(blocked.ticketId)!;
    assert.equal(blockedCard.status, "blocked");
    assert.equal(blockedCard.delivery, "continue");
    assert.deepEqual(blockedCard.question, [{ id: "q1", blocking: true, text: "which range?" }]);

    const idleCard = byId.get(idle.ticketId)!;
    assert.equal(idleCard.status, "idle");
    assert.equal(idleCard.delivery, "continue");
    assert.equal(idleCard.question, undefined);
  });
});

test("ST3: the stage table through real Tickets: completed, dropped, stopped", TEST_OPTIONS, async () => {
  const main = scripted(() => say("ok"));
  const telemetry = observedTelemetry();
  await withPivot({ main, executor: createFakeExecutor(), telemetry }, async (pivot) => {
    const done = await openTicket(pivot, telemetry, 0);
    const dropped = await openTicket(pivot, telemetry, 1);
    const stopped = await openTicket(pivot, telemetry, 2);
    const viewOf = async (ticketId: string): Promise<TicketView> => (await pivot.core.read({ kind: "ticket", ticketId }))!;

    await pivot.core.report({ ticketId: done.ticketId, state: "ready", text: "done" });
    await pivot.core.report({ ticketId: dropped.ticketId, state: "dropped", text: "nothing to do" });
    const recorded = await Promise.all([viewOf(done.ticketId), viewOf(dropped.ticketId)]);
    assert.deepEqual(recorded.map((view) => [view.status, view.stage]), [["completed", "completed"], ["dropped", "dropped"]], "result recorded, task still open");

    await telemetry.waitEnded("pivot.ticket", 2);
    const ended = await Promise.all([viewOf(done.ticketId), viewOf(dropped.ticketId)]);
    assert.deepEqual(ended.map((view) => [view.status, view.stage, view.questions]), [["completed", "completed", []], ["dropped", "dropped", []]], "task ended");

    await pivot.core.report({ ticketId: stopped.ticketId, state: "progress", text: "p", question: "still open when stopped?" });
    assert.equal((await viewOf(stopped.ticketId)).status, "attention");
    await pivot.probe.abortTicket(stopped.ticketId);
    await telemetry.waitFor(async () => (await viewOf(stopped.ticketId)).status === "stopped", "the stopped status");
    const final = await viewOf(stopped.ticketId);
    assert.deepEqual([final.status, final.stage, final.questions], ["stopped", "stopped", []]);
  });
});

test("ST3b: a Ticket that faulted reads status faulted and stage open", TEST_OPTIONS, async () => {
  const LIMIT = 2;
  const main = mainForFollowUps();
  const exec = execForFollowUps();
  const executor = profileExecutor({ submit: true });
  const base = new MemoryStorage();
  const first = createFakeMessenger();
  const crash = crashAt("settle.before-seal", 1);
  const telemetry = observedTelemetry();
  const opened = await startPivot({ main, exec, executor: executor.extension, messenger: first, storage: crash.wrap(base), testHooks: crash.hooks, restartLimit: LIMIT, telemetry });
  void first.emit({ text: "NEW: write hello.txt" }).catch(() => undefined);
  await fell(opened, crash);

  const messenger = await reopenUntilFaulted({ main, exec, executor, base, messenger: first, restartLimit: LIMIT, kills: 1, faults: 1 });
  const again = await startPivot({ main, exec, executor: executor.extension, messenger: messenger.restart(), storage: shield(base), restartLimit: LIMIT });
  try {
    const view = await again.core.read({ kind: "ticket", ticketId: TICKET_ID });
    assert.deepEqual([view?.status, view?.stage, view?.questions], ["faulted", "open", []]);
    assert.ok(main.calls.some((last) => last.text.startsWith("[fault ticket")), "Main was told");
  } finally {
    await again.stop();
  }
});

test("ST5: a reopen with an open question keeps status and questions and relays nothing again", TEST_OPTIONS, async () => {
  const main = scripted(() => say("ok"));
  const executor = profileExecutor({ submit: false });
  const messenger = createFakeMessenger();
  const base = new MemoryStorage();
  const firstTelemetry = observedTelemetry();
  const first = await startPivot({ main, exec: failingExecutorScript(), executor: executor.extension, messenger, storage: shield(base), telemetry: firstTelemetry });
  const trigger = await first.messenger.emit({ text: "start", addressed: false });
  const { ticketId } = await first.core.createTicket({ source: SOURCE, triggerId: trigger.triggerId, brief: "work" });
  await executor.whenStarted(1);
  await firstTelemetry.waitEnded("pivot.outbox.send");
  await first.core.report({ ticketId, state: "progress", text: "partial", question: "which format?" });
  await withTimeout(main.whenCalls(1), "the question's relay");
  const before = await first.core.read({ kind: "ticket", ticketId });
  assert.equal(before?.status, "attention");
  assert.equal(first.execFaux.state.callCount, 0, "the fake Executor made no model call");
  await first.stop();

  const secondTelemetry = observedTelemetry();
  const second = await startPivot({ main, exec: failingExecutorScript(), executor: executor.extension, messenger: messenger.restart(), storage: shield(base), telemetry: secondTelemetry });
  try {
    await secondTelemetry.waitFor(async () => executor.starts.length === 2, "Recovery to start the Assignment again");
    assert.deepEqual(await second.core.read({ kind: "ticket", ticketId }), before, "status, questions and the rest are what they were");
    assert.equal(second.execFaux.state.callCount, 0, "no model call for the finished run");

    await second.core.report({ ticketId, state: "progress", text: "after the reopen" });
    await withTimeout(main.whenCalls(2), "the next relay");
    assert.equal(parseReport(main.calls[1]!.text)?.body, "after the reopen", "the question was not relayed again");
    assert.equal(executor.starts.length, 2, "extension.start ran once per process");
  } finally {
    await second.stop();
  }
});
