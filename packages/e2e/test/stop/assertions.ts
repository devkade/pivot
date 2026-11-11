import assert from "node:assert/strict";
import { ACK_PREFIX, askMessage, isRecoverTag, type AskSpec } from "../recovery/assertions.ts";
import { BOT_ID, CHANNEL_ID } from "../recovery/discord-persistent.ts";
import type { ChildResult } from "../recovery/events.ts";
import { FAILED_TEXT, followAckFor, HELLO, resultFor, retryAckFor, SOURCE, stopConfirmFor } from "../recovery/scenarios.ts";
import { botTexts, loadFollow, type FollowContext } from "../follow/assertions.ts";
import { readStopEvents, type StopEvent, type StopResult } from "./events.ts";

export interface StopContext extends FollowContext {
  readonly stop: StopResult;
  readonly stopEvents: readonly StopEvent[];
}

export function loadStop(dir: string): StopContext {
  const ctx = loadFollow(dir);
  const stop = (ctx.result as ChildResult & { stop?: StopResult }).stop;
  assert.ok(stop, "the child wrote the S6 reads");
  return { ...ctx, stop, stopEvents: readStopEvents(dir) };
}

type CardsEvent = Extract<StopEvent, { readonly t: "cards" }>;

const count = (texts: readonly string[], match: (text: string) => boolean): number => texts.filter(match).length;

export const ticketsOf = (ctx: StopContext, ask: AskSpec) => ctx.result.tickets.filter((t) => t.startThread === `discord:${askMessage(ctx, ask).id}`);

function startsOf(ctx: StopContext, ticketId: string) {
  return ctx.stopEvents.flatMap((e) => (e.t === "start" && e.ticketId === ticketId ? [e] : []));
}

// What holds after every point, whatever was killed: nothing is open or pending, the bot spoke only inside Ticket threads
// and said nothing twice, Main never saw a Trigger twice in one conversation, and no process after the clean recover did
// any work.
function assertSettled(ctx: StopContext, options: { readonly topAsks: number; readonly distinctTexts: boolean }): void {
  const { discord, result, events, stopEvents } = ctx;
  assert.equal(discord.channels[CHANNEL_ID]!.messages.filter((m) => m.author.id === BOT_ID).length, 0, "the bot posted only inside threads");
  assert.equal(discord.threadCreates.length, options.topAsks, "one thread per start message");
  assert.deepEqual(result.openTickets, [], "no open Ticket remains");
  assert.deepEqual(result.pendingReceipts, [], "every Receipt is final");
  if (options.distinctTexts) {
    for (const channelId of Object.keys(discord.channels)) {
      if (channelId === CHANNEL_ID) continue;
      const texts = botTexts(ctx, channelId);
      assert.equal(new Set(texts).size, texts.length, `a bot message was posted twice; thread ${channelId} holds ${JSON.stringify(texts)}`);
    }
  }
  for (const e of events) {
    if (e.t === "main.call") assert.equal(new Set(e.triggers).size, e.triggers.length, `a Trigger reached Main twice in one conversation: ${e.triggers}`);
  }
  const lateWork = stopEvents.filter((e) => e.tag === "recover2" && (e.t === "start" || e.t === "deliver" || e.t === "model-call"));
  assert.deepEqual(lateWork, [], "the second recover did no Executor work");
  for (const pid of new Set(stopEvents.map((e) => e.pid))) {
    const starts = stopEvents.flatMap((e) => (e.t === "start" && e.pid === pid ? [`${e.ticketId}#${e.number}`] : []));
    assert.equal(new Set(starts).size, starts.length, `extension.start ran twice for one Assignment in one process: ${starts}`);
  }
}

export interface StopExpectation {
  // The ask whose Ticket thread got the person's `stop`.
  readonly target: AskSpec;
  // The Ticket had a Resume period (RESULT1, a follow-up, a held second run) before the stop.
  readonly resumed?: boolean;
  // A second Ticket that must have Completed untouched.
  readonly other?: AskSpec;
}

// The state after the clean recover and the idempotent second one, for every KS point.
export function assertStop(ctx: StopContext, expectation: StopExpectation): void {
  const { target, resumed, other } = expectation;
  assertSettled(ctx, { topAsks: other ? 2 : 1, distinctTexts: true });

  const [ticket] = ticketsOf(ctx, target);
  assert.ok(ticket && ticketsOf(ctx, target).length === 1, "one Ticket for the stopped ask");
  const ticketId = ticket.ticketId;
  assert.equal(ticket.stage, "stopped", "the Ticket is Stopped");
  assert.equal(ctx.stop.status[ticketId], "stopped");
  assert.equal(ticket.outcome, null, "no result invented for a stopped Ticket");
  assert.equal(ticket.ack, "sent");
  assert.equal(ctx.follow.sealed[ticketId], true, "the lane is sealed");
  assert.deepEqual(
    ctx.follow.periods[ticketId]?.map((p) => [p.reason, p.hasPrev, p.status]),
    resumed ? [["start", false, "completed"], ["resume", true, "stopped"]] : [["start", false, "stopped"]],
    "periods of the Ticket",
  );

  const where = botTexts(ctx, askMessage(ctx, target).id);
  assert.equal(count(where, (t) => t === stopConfirmFor(ticketId)), 1, `one confirmation; thread holds ${JSON.stringify(where)}`);
  assert.equal(count(where, (t) => t.startsWith(ACK_PREFIX)), 1, `one acknowledgement; thread holds ${JSON.stringify(where)}`);
  assert.equal(count(where, (t) => t === resultFor(target.file)), resumed ? 1 : 0, `the first result once for a resumed Ticket, none otherwise; thread holds ${JSON.stringify(where)}`);
  assert.equal(count(where, (t) => t === followAckFor(ticketId)), resumed ? 1 : 0);
  assert.equal(where.length, resumed ? 4 : 2, `no other bot message; thread holds ${JSON.stringify(where)}`);

  const messages = Object.values(ctx.stop.messages);
  assert.equal(messages.length, 1, "one stop message");
  assert.deepEqual(messages[0], { kind: "main-session", started: [], delivered: [] }, "Main handled the stop by tool call, nothing started or delivered");

  const intent = ctx.stopEvents.findIndex((e) => e.t === "failpoint" && e.name === "stop.after-intent-commit");
  assert.ok(intent >= 0, "the stop passed its intent commit");
  const after = ctx.stopEvents.slice(intent + 1);
  assert.deepEqual(
    after.filter((e) => e.t === "model-call" && e.file === target.file),
    [],
    "no Executor model call for the stopped Ticket after the intent commit",
  );
  assert.deepEqual(
    after.filter((e) => (e.t === "start" || e.t === "deliver") && e.ticketId === ticketId),
    [],
    "no start or deliver for the stopped Ticket after the intent commit, in any process",
  );

  if (other) {
    const [done] = ticketsOf(ctx, other);
    assert.ok(done, "the other Ticket exists");
    assert.equal(done.stage, "completed", "the other Ticket Completed");
    assert.equal(done.outcome?.text, resultFor(other.file));
    assert.ok(done.outcome?.evidence?.includes(`printed: ${other.content}`), "the evidence is what the shell printed");
    assert.equal(done.seal?.status, "unanswered");
    assert.equal(done.seal?.execCallsUnchanged, true);
    assert.equal(ctx.follow.sealed[done.ticketId], true);
    assert.deepEqual(ctx.follow.periods[done.ticketId]?.map((p) => [p.reason, p.status]), [["start", "completed"]]);
    const there = botTexts(ctx, askMessage(ctx, other).id);
    assert.equal(count(there, (t) => t === resultFor(other.file)), 1, `the other result once; thread holds ${JSON.stringify(there)}`);
    assert.equal(there.length, 2, `no other bot message in the other thread; it holds ${JSON.stringify(there)}`);
  }
}

// KS6, after the person wrote a new ask in the stopped Ticket's thread and one more recover ran.
export function assertAskAfterStop(ctx: StopContext, newAsk: { readonly id: string; readonly file: string; readonly content: string }): void {
  // Only the first ask is top-level; the later one is written inside its thread, so it opens no thread of its own.
  assertSettled(ctx, { topAsks: 1, distinctTexts: true });
  // Discord cannot open a thread from a message inside one, so the later ask's Ticket starts in the first thread too.
  const hello = ticketsOf(ctx, HELLO);
  assert.equal(hello.length, 2, "both Tickets start in the first thread");
  const stopped = hello.find((t) => t.stage === "stopped");
  const fresh = hello.find((t) => t !== stopped);
  assert.ok(stopped, "the first Ticket is still Stopped");
  assert.ok(fresh && fresh.stage === "completed", "the later ask started a new Ticket that Completed");
  assert.equal(ctx.result.tickets.length, 2, "exactly one new Ticket");
  assert.equal(fresh.outcome?.text, resultFor(newAsk.file), "the new Ticket produced its own result");
  const stoppedId: string = stopped.ticketId;
  assert.equal(ctx.follow.sealed[stoppedId], true, "the stopped Ticket stays sealed");

  const ref = `${SOURCE.extension}:${SOURCE.instance}:${newAsk.id}`;
  const shown: CardsEvent[] = [];
  for (const e of ctx.stopEvents) if (e.t === "cards" && e.ref === ref) shown.push(e);
  assert.ok(shown.length > 0, "Main was shown the later ask");
  for (const e of shown) {
    const card: CardsEvent["cards"][number] | undefined = e.cards.find((c) => c.ticketId === stoppedId);
    assert.ok(card, "the stopped Ticket is a candidate");
    assert.equal(card.stage, "stopped");
    assert.equal(card.delivery, "refused", "a stopped Ticket's card refuses delivery");
  }
  assert.deepEqual(
    ctx.stopEvents.filter((e) => (e.t === "start" || e.t === "deliver") && e.ticketId === stopped.ticketId && isRecoverTag(e.tag)),
    [],
    "the stopped Ticket was never started or delivered to in a recover",
  );
  assert.equal(startsOf(ctx, fresh.ticketId).length, 1, "the new Ticket started once");
  const where = botTexts(ctx, askMessage(ctx, HELLO).id);
  assert.equal(count(where, (t) => t === stopConfirmFor(stoppedId)), 1, `one confirmation; thread holds ${JSON.stringify(where)}`);
  assert.equal(count(where, (t) => t === resultFor(HELLO.file)), 0, "no result for the stopped work");
  assert.equal(count(where, (t) => t === resultFor(newAsk.file)), 1, `the new result once; thread holds ${JSON.stringify(where)}`);
  assert.equal(
    count(where, (t) => t.startsWith("On it:") && t.includes(fresh.ticketId)),
    1,
    `the new Ticket acknowledged once in that thread; it holds ${JSON.stringify(where)}`,
  );
}

export interface RetryExpectation {
  // Where extension.start for the retry's Assignment (number 2) must have run: before the kill, after it, or both.
  readonly retryStartedIn?: "run" | "recover" | "both";
}

// The state after the clean recover and the idempotent second one, for every KR point.
export function assertRetry(ctx: StopContext, expectation: RetryExpectation = {}): void {
  assertSettled(ctx, { topAsks: 1, distinctTexts: true });
  const { result, follow, askId, ticketId } = ctx;
  assert.equal(result.tickets.length, 1, "one Ticket");
  const ticket = result.tickets[0]!;
  assert.equal(ticket.stage, "completed");
  assert.equal(ticket.assignments, 2, "the original and the retry Assignment");
  assert.equal(ticket.outcome?.text, resultFor(HELLO.file));
  assert.ok(ticket.outcome?.evidence?.includes(`printed: ${HELLO.content}`), "the evidence is what the shell printed");
  assert.equal(ticket.ack, "sent");
  assert.equal(ticket.seal?.status, "unanswered", "a sealed conversation does not answer");
  assert.equal(ticket.seal?.execCallsUnchanged, true);
  assert.equal(follow.sealed[ticketId], true);
  assert.deepEqual(follow.periods[ticketId]?.map((p) => [p.reason, p.hasPrev, p.status]), [["start", false, "completed"]], "the retry stays inside the open period");

  const where = botTexts(ctx, askId);
  assert.equal(count(where, (t) => t.startsWith(ACK_PREFIX)), 1, `one acknowledgement; thread holds ${JSON.stringify(where)}`);
  assert.equal(count(where, (t) => t === FAILED_TEXT), 1, `the failure relayed once; thread holds ${JSON.stringify(where)}`);
  assert.equal(count(where, (t) => t === retryAckFor(ticketId)), 1, `one retry acknowledgement; thread holds ${JSON.stringify(where)}`);
  assert.equal(count(where, (t) => t === resultFor(HELLO.file)), 1, `the result once; thread holds ${JSON.stringify(where)}`);
  assert.equal(where.length, 4, `no other bot message; thread holds ${JSON.stringify(where)}`);

  const messages = Object.values(ctx.stop.messages);
  assert.equal(messages.length, 1, "one retry message");
  assert.deepEqual(messages[0], { kind: "main-session", started: [], delivered: [] });

  const starts = startsOf(ctx, ticketId);
  assert.deepEqual([...new Set(starts.map((e) => e.number))].sort(), [1, 2], "Assignment numbers started: the original, then the retry");
  for (const e of starts) assert.equal(e.reason, e.number === 1 ? "start" : "retry");
  const retryStarts = starts.filter((e) => e.number === 2);
  const inRun = retryStarts.filter((e) => !isRecoverTag(e.tag)).length;
  const inRecover = retryStarts.filter((e) => isRecoverTag(e.tag)).length;
  if (expectation.retryStartedIn === "run") assert.deepEqual([inRun, inRecover], [1, 0]);
  if (expectation.retryStartedIn === "recover") assert.deepEqual([inRun, inRecover], [0, 1], "the recover process started the retry Assignment exactly once");
  if (expectation.retryStartedIn === "both") assert.ok(inRun === 1 && inRecover >= 1, "started before the kill and re-attached after it");

  const lastCall = ctx.stopEvents.filter((e) => e.t === "model-call").at(-1);
  assert.ok(lastCall && lastCall.t === "model-call", "the Executor model was called");
  assert.equal(lastCall.users, 2, "the conversation holds the brief and the retry once: assign:2 was submitted once");
}
