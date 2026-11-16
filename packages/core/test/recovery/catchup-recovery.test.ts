// G5: a message posted while the process is down is caught up on reopen and acted on. The core never crashes here (the
// crash, when one is needed to reach the scenario, happens before the post); the catch-up itself is a clean-open path:
// `messenger.restart()` builds an extension object that is not started, so `emit` only records the post on the shared
// platform (fake-messenger.ts), as `platform.unacknowledged`, since no extension is attached yet to deliver it.
//
// This is cursor-based catch-up, not `quiesce()`'s unacknowledged-redelivery safety net. `create-ticket.ts` seeds a
// cursor for the Ticket's own start thread at creation (`cursors.threads[ticket.startThread] = { after: "", at }`),
// so the thread is already caught-up-from-the-start the moment it exists; on reopen, the extension's own `start()`
// reads that cursor through `context.cursors.list` and replays the backlog before the test ever calls `quiesce()`.
// Measured directly (a throwaway probe on `catchUp`/`upsertCursor`, reverted after use): the follow-up lands inside
// the reopen's own `catchUp()` call, and mutating `runtime.ts`'s `cursors.list` to return `[]` hangs all four CU
// tests, since nothing is left to replay. Verified feasible by the design review
// (.scratch/ci-rules/core-kit-design.md, "What held"); each mirrors a named e2e kill test so the kill test can be
// dropped once this check exists in core.
//
// CU1 and CU3 are strengthened (phase4-check.md's KF12/KA10 findings) to also read exact per-thread posts, the home
// channel, one Ticket, periods and seal, and Main's own dedupe, the same invariants `assertRecovered` and
// `assertFollowPosts` read for the follow area. CU3's e2e twin (KA10) kills at "quiescent": an arbitrary SIGKILL
// once the story is at rest, which core cannot name directly (its only crash primitive is a named failpoint). The
// closest honest equivalent is the one commit that puts an asked Ticket at rest, Main's reply relaying the question
// (`reply.after-receipt-commit#1`), the last write before nothing else runs until an answer arrives; `fell` still
// proves the kill is real (the session ends `kind: "failed"`).
// CU1's resume carries the follow-up in the resumed period's brief, not as a delivery (`assertFollowDeliveries`'
// own rule for every non-"live" follow variant), so its delivery count after Recovery must be 0.
import assert from "node:assert/strict";
import { test } from "node:test";
import { MemoryStorage } from "@earendil-works/pi-durable/storage/memory";
import { threadKey } from "@pivot/extension-api";
import { createFakeMessenger, type FakeMessenger } from "@pivot/extension-api/testing";
import { ticketIdOf } from "../../src/ids.ts";
import {
  ACK,
  countIn,
  execForFollowUps,
  FOLLOW_MARKER,
  FOLLOW_TEXT,
  mainForFollowUps,
  postedTexts,
  RESULT1,
  RESULT2,
  periodsSettled,
  type ExecScript,
} from "../follow-kit.ts";
import { parseCandidates } from "../follow-format.ts";
import { ANSWER_TEXT, ASK_BODY, askLine, countOf, playAttention, QUESTION, questionIds, viewOf } from "../attention-kit.ts";
import { mainForStops, replyTextFor } from "../stop-main-kit.ts";
import { gatedExec, startStopPivot, stopExecutor } from "../stop-kit.ts";
import type { Storage } from "@earendil-works/pi-durable";
import { ctx, deferred, observedTelemetry, quiesce, shownAs, SOURCE, startPivot, type Scripted } from "../kit.ts";
import { assertMainNoDuplicates, assertQuietReopen, crashAt, fell, homeChannelEmpty, profileExecutor, shield, TEST_OPTIONS, type Recovered } from "../recovery-kit.ts";
import { ackText, titleOf } from "../../src/messages.ts";

// `scanTasks` reads this just once per Ticket, so one entry = one Ticket: a resume or a catch-up that mistakenly
// created a second Ticket for the same ask would still pass every count-based check above it.
async function oneTicket(storage: Storage, ticketId: string): Promise<void> {
  const tickets = await storage.scanTasks({ kind: "pivot.ticket" }, 50, undefined, ctx);
  assert.deepEqual([...new Set(tickets.items.map((task) => (task.input as unknown as { ticketId: string }).ticketId))], [ticketId], "one Ticket, never a second");
}

// Builds the `Recovered`-shaped object `assertQuietReopen` needs, wired to `startPivot`: every G5 story but the stop one
// resumes through Main's S4 router, so the same open/reopen closure serves them.
function followOpener(main: Scripted, exec: ExecScript, executor: ReturnType<typeof profileExecutor>, base: MemoryStorage) {
  const open = async (platform: FakeMessenger): Promise<Recovered> => {
    const telemetry = observedTelemetry();
    const pivot = await startPivot({ main, exec, executor: executor.extension, messenger: platform, storage: shield(base), telemetry });
    return { pivot, messenger: platform, telemetry, storage: base, conversations: executor.conversations, main, exec, reopen: () => open(platform.restart()) };
  };
  return open;
}

const countersOf = (main: Scripted, exec: Scripted, conversations: readonly unknown[]) => () => ({
  mainCalls: main.calls.length,
  execCalls: exec.calls.length,
  starts: conversations.length,
});

test("CU1: a follow-up posted in the Ticket's thread while down reaches Main once and resumes the Ticket once (KF12, CP-D1)", TEST_OPTIONS, async () => {
  const main = mainForFollowUps();
  const exec = execForFollowUps();
  const executor = profileExecutor({ submit: true });
  const messenger = createFakeMessenger();
  const base = new MemoryStorage();
  const crash = crashAt("settle.after-seal", 1);
  const telemetry = observedTelemetry();
  const first = await startPivot({ main, exec, executor: executor.extension, messenger, storage: crash.wrap(base), testHooks: crash.hooks, telemetry });
  const trigger = await messenger.emit({ text: "start work", addressed: false });
  const { ticketId, startThread } = await first.core.createTicket({ source: SOURCE, triggerId: trigger.triggerId, brief: "work" });
  await fell(first, crash);

  const open = followOpener(main, exec, executor, base);
  const restarted = messenger.restart();
  const followTrigger = await restarted.emit({ text: `FOLLOW: ${FOLLOW_TEXT}`, inThread: threadKey(startThread), addressed: true });
  const recovered = await open(restarted);
  const { pivot, telemetry: telemetry2 } = recovered;

  await telemetry2.waitFor(periodsSettled(pivot, ticketId, 2), "the follow-up to resume and reseal");
  await quiesce(pivot, recovered.messenger);

  assert.equal(main.calls.filter((call) => call.text.includes(followTrigger.triggerId)).length, 1, "the follow-up reached Main exactly once");
  assert.equal(executor.starts.filter((assignment) => assignment.number === 2).length, 1, "the Ticket resumed exactly once (Assignment 2 started once)");
  assert.deepEqual((await pivot.probe.periods(ticketId)).map((period) => period.status), ["completed", "completed"]);
  // A Resume carries the follow-up in the resumed period's brief, not a delivery (e2e assertFollow, `assertFollowDeliveries`'
  // own rule for every non-"live" follow variant): KF12's gap was that nothing here read this.
  assert.equal(executor.deliveries.length, 0, "a resume carries the follow-up in its brief, not as a delivery");
  assert.equal(await pivot.probe.sealed(ticketId), true, "the conversation ends sealed");
  assertMainNoDuplicates(main);
  homeChannelEmpty(recovered.messenger);
  await oneTicket(recovered.storage, ticketId);
  const ack = ackText(shownAs(ticketId, "work"), titleOf("work"));
  assert.deepEqual(postedTexts(pivot, startThread).sort(), [ack, ACK, RESULT1, RESULT2].sort(), "the start thread holds exactly the ack, the follow-up's acknowledgement and both results");
  assert.equal(countIn(exec.lastRequest(), FOLLOW_MARKER), 1, "the Executor saw the follow-up once");
  const view = await pivot.core.read({ kind: "ticket", ticketId });
  assert.equal(view?.assignments, 2);
  assert.equal(view?.outcome?.text, RESULT2);

  const again = await assertQuietReopen(recovered, countersOf(main, exec, executor.conversations), ticketId);
  await again.pivot.stop();
});

test("CU2: a new ask in a stopped Ticket's thread posted while down makes a new Ticket; the stopped one stays stopped and sealed (KS6)", TEST_OPTIONS, async () => {
  const main = mainForFollowUps();
  const exec = execForFollowUps();
  const executor = profileExecutor({ submit: true });
  const messenger = createFakeMessenger();
  const base = new MemoryStorage();
  const telemetry = observedTelemetry();
  const first = await startPivot({ main, exec, executor: executor.extension, messenger, storage: shield(base), telemetry });
  const trigger = await messenger.emit({ text: "start work", addressed: false });
  const { ticketId: stoppedId, startThread } = await first.core.createTicket({ source: SOURCE, triggerId: trigger.triggerId, brief: "work" });
  await executor.whenStarted(1);
  await first.core.stop({ ticketId: stoppedId });
  await telemetry.waitFor(async () => (await first.probe.periods(stoppedId)).at(-1)?.status === "stopped", "the first Ticket to stop");
  await quiesce(first, messenger);
  await first.stop();

  const open = followOpener(main, exec, executor, base);
  const restarted = messenger.restart();
  const newAsk = await restarted.emit({ text: "FOLLOW: a new unrelated ask", inThread: threadKey(startThread), addressed: true });
  const recovered = await open(restarted);
  const { pivot, telemetry: telemetry2 } = recovered;

  await telemetry2.waitFor(async () => main.calls.some((call) => call.text.includes(newAsk.triggerId)), "Main to see the new ask");
  const relay = main.calls.find((call) => call.text.includes(newAsk.triggerId))!;
  const { cards } = parseCandidates(relay.text);
  const stoppedCard = cards.find((card) => card.ticketId === stoppedId);
  assert.ok(stoppedCard, "the stopped Ticket is shown as a candidate");
  assert.equal(stoppedCard!.stage, "stopped");
  assert.equal(stoppedCard!.delivery, "refused", "a stopped Ticket's card refuses delivery");

  const newTicketId = ticketIdOf(SOURCE, newAsk.triggerId, 0);
  await telemetry2.waitFor(async () => (await pivot.core.read({ kind: "ticket", ticketId: newTicketId }))?.stage === "completed", "the new Ticket to complete");
  await quiesce(pivot, recovered.messenger);

  assert.deepEqual(await pivot.core.read({ kind: "open-tickets" }), []);
  const newView = await pivot.core.read({ kind: "ticket", ticketId: newTicketId });
  assert.equal(newView?.outcome?.text, RESULT1, "the new Ticket produced its own result");
  const newThread = pivot.messenger.openedThreads.find((opened) => opened.startTriggerId === newAsk.triggerId)!;
  assert.equal(countIn(postedTexts(pivot, newThread.threadKey), RESULT1), 1);

  const stoppedView = await viewOf(pivot, stoppedId);
  assert.equal(stoppedView.status, "stopped");
  assert.equal(stoppedView.stage, "stopped");
  assert.equal(await pivot.probe.sealed(stoppedId), true, "the stopped Ticket's lane stays sealed");
  assert.deepEqual((await pivot.probe.periods(stoppedId)).map((period) => period.status), ["stopped"], "the stopped Ticket's period is unchanged");
  assert.equal(executor.starts.filter((assignment) => assignment.ticketId === stoppedId).length, 1, "the stopped Ticket was never started again");

  const again = await assertQuietReopen(recovered, countersOf(main, exec, executor.conversations), newTicketId);
  await again.pivot.stop();
});

test("CU3: an answer to an open question posted while down closes it once and reaches the Executor once (KA10)", TEST_OPTIONS, async () => {
  // KA10 kills at "quiescent": an arbitrary SIGKILL once the story is at rest, which core cannot name directly
  // (its only crash primitive is a failpoint). The closest honest equivalent is the one commit that puts an asked
  // Ticket at rest: Main's reply relaying the question to the person (reply.after-receipt-commit#1), the last
  // write before nothing else runs until an answer arrives. Plain "ask" (not "quiet-ask") skips `playAttention`'s
  // own pre-crash quiescent wait, which would otherwise need the very commit this test crashes to have already
  // succeeded; `fell` still proves the kill is real (the session ends `kind: "failed"`).
  const story = await playAttention("reply.after-receipt-commit", 1, "ask");
  const { ticketId, startThread } = story;

  const restarted = story.messenger.restart();
  const answerTrigger = await restarted.emit({ text: `ANSWER:${ticketId} ${ANSWER_TEXT}`, inThread: threadKey(startThread), addressed: true });
  const recovered = await story.open(restarted);
  const { pivot, telemetry, main, exec, executor } = recovered;

  await telemetry.waitFor(async () => countOf(postedTexts(pivot, startThread), "RESULT:work") > 0, "the result to be posted");
  await quiesce(pivot, recovered.messenger);

  const posts = postedTexts(pivot, startThread);
  assert.deepEqual(await questionIds(pivot, ticketId), [], "the question is closed");
  assert.equal(countOf(posts, askLine("q1", QUESTION)), 1, "the person was asked exactly once (before the process went down)");
  assert.equal(countOf(posts, ACK), 1, "the answer was acknowledged once");
  assert.equal(countOf(posts, "RESULT:work"), 1, "the result was posted once");
  assert.equal(new Set(executor.deliveries.map((delivery) => delivery.key)).size, 1, "one ledger entry handed over: the answer reached the Executor once");
  assert.equal(countOf(exec.lastRequest(), ANSWER_TEXT), 1, "the Executor saw the answer text once");
  assert.equal((await viewOf(pivot, ticketId)).status, "completed");
  assertMainNoDuplicates(main);
  homeChannelEmpty(recovered.messenger);
  await oneTicket(recovered.storage, ticketId);
  const ask = ackText(shownAs(ticketId, "work"), titleOf("work"));
  assert.deepEqual(posts.sort(), [ask, `${ASK_BODY}\n${askLine("q1", QUESTION)}`, ACK, "RESULT:work"].sort(), "the start thread holds exactly the ack, the question, the answer's acknowledgement and the result");
  assert.deepEqual(await pivot.probe.periods(ticketId), [{ reason: "start", hasPrev: false, status: "completed" }], "one period, completed: an answered question resumes the same period, not a new one");
  assert.equal(await pivot.probe.sealed(ticketId), true, "the conversation ends sealed");

  const again = await assertQuietReopen(recovered, countersOf(main, exec, executor.conversations), ticketId);
  await again.pivot.stop();
});

test("CU4: a stop posted while down, after a crash right after the start, stops the Ticket once with one confirmation (KS7)", TEST_OPTIONS, async () => {
  const main = mainForStops();
  const hold = deferred();
  const exec = gatedExec({ from: { index: 0, until: hold.promise } });
  const executor = stopExecutor();
  const messenger = createFakeMessenger();
  const base = new MemoryStorage();
  const crash = crashAt("ticket.after-start-commit", 1);
  const telemetry = observedTelemetry();
  const first = await startStopPivot({ main, exec, executor: executor.extension, messenger, storage: crash.wrap(base), testHooks: crash.hooks, telemetry });
  const trigger = await messenger.emit({ text: "start work", addressed: false });
  const { ticketId, startThread } = await first.core.createTicket({ source: SOURCE, triggerId: trigger.triggerId, brief: "work" });
  await fell(first, crash);

  const open = async (platform: FakeMessenger): Promise<Recovered> => {
    const telemetry2 = observedTelemetry();
    const pivot = await startStopPivot({ main, exec, executor: executor.extension, messenger: platform, storage: shield(base), telemetry: telemetry2 });
    return { pivot, messenger: platform, telemetry: telemetry2, storage: base, conversations: executor.conversations, main, exec, reopen: () => open(platform.restart()) };
  };
  const restarted = messenger.restart();
  const stopTrigger = await restarted.emit({ text: `STOP:${ticketId}`, inThread: threadKey(startThread), addressed: true });
  const recovered = await open(restarted);
  const { pivot, telemetry: telemetry2 } = recovered;

  await telemetry2.waitFor(async () => main.results.length >= 1, "the stop_ticket result to reach Main");
  hold.resolve();
  await telemetry2.waitFor(async () => (await pivot.core.read({ kind: "ticket", ticketId }))?.status === "stopped", "the Ticket to stop");
  await quiesce(pivot, recovered.messenger);

  const posts = postedTexts(pivot, startThread);
  assert.equal(main.calls.filter((call) => call.text.includes(stopTrigger.triggerId)).length, 1, "the stop reached Main exactly once");
  assert.equal(main.results.length, 1, "Main saw one stop_ticket result");
  assert.equal(posts.filter((text) => text === replyTextFor("stop_ticket", ticketId)).length, 1, "one confirmation posted");
  assert.equal(executor.stops.filter((id) => id === ticketId).length, 1, "the Ticket was stopped exactly once");
  assert.equal((await pivot.core.read({ kind: "ticket", ticketId }))?.stage, "stopped");
  assert.equal(await pivot.probe.sealed(ticketId), true);

  const again = await assertQuietReopen(recovered, countersOf(main, exec, executor.conversations), ticketId);
  await again.pivot.stop();
});
