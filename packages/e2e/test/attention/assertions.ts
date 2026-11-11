import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ACK_PREFIX, askMessage, callsIn, isRecoverTag, loadContext, type Loaded } from "../recovery/assertions.ts";
import { BOT_ID, CHANNEL_ID, PERSON_ID } from "../recovery/discord-persistent.ts";
import type { ChildResult } from "../recovery/events.ts";
import { ANSWER_TEXT, ASK_QUESTION, BLOCKED_TEXT, HELLO, isAnswerMessage, questionFor, resultFor, SOURCE, WORLD } from "../recovery/scenarios.ts";
import { readFollowEvents, type FollowEvent } from "../follow/events.ts";
import { readAttentionEvents, type AttentionEvent, type AttentionResult } from "./events.ts";
import { ticketIdFrom } from "@pivot/core";

export type Kind = "ask" | "block";
// resolved: the person answered and the Ticket completed. waiting: the person is away; the Ticket waits for the answer.
export type Mode = "resolved" | "waiting";

export interface AttentionContext extends Loaded {
  readonly attention: AttentionResult;
  readonly attentionEvents: readonly AttentionEvent[];
  readonly followEvents: readonly FollowEvent[];
  readonly ticketId: string;
  readonly askId: string;
  readonly answers: readonly { readonly id: string; readonly channelId: string }[];
}

export function loadAttention(dir: string): AttentionContext {
  const ctx = loadContext(dir);
  const attention = (ctx.result as ChildResult & { attention?: AttentionResult }).attention;
  assert.ok(attention, "the child wrote the S5 reads");
  const askId = askMessage(ctx, HELLO).id;
  const ticket = ctx.result.tickets.find((t) => t.startThread === `discord:${askId}`);
  assert.ok(ticket, "the Ticket exists");
  const answers = Object.entries(ctx.discord.channels).flatMap(([channelId, channel]) =>
    channel.messages.filter((m) => m.author.id === PERSON_ID && isAnswerMessage(m.content)).map((m) => ({ id: m.id, channelId })),
  );
  return { ...ctx, attention, attentionEvents: readAttentionEvents(dir), followEvents: readFollowEvents(dir), ticketId: ticket.ticketId, askId, answers };
}

export const botTexts = (ctx: Loaded, channelId: string): string[] =>
  (ctx.discord.channels[channelId]?.messages ?? []).filter((m) => m.author.id === BOT_ID).map((m) => m.content);

const count = (texts: readonly string[], match: (text: string) => boolean): number => texts.filter(match).length;

export const relaysOf = (ctx: AttentionContext) => ctx.attentionEvents.flatMap((e) => (e.t === "relay" ? [e] : []));
const statusesOf = (ctx: AttentionContext) => ctx.attentionEvents.flatMap((e) => (e.t === "status" ? [e] : []));

// How many user turns of the Executor model's last call carry the answer: the conversation holds it once or never.
export function answerTurns(ctx: AttentionContext): number {
  const last = ctx.followEvents.filter((e) => e.t === "exec.users").at(-1);
  assert.ok(last && last.t === "exec.users", "the Executor model was called");
  return last.users.filter((text) => text.includes(ANSWER_TEXT)).length;
}

export const waitingStatus = (kind: Kind): string => (kind === "ask" ? "attention" : "blocked");
const askedText = (kind: Kind): string => questionFor(kind === "ask" ? ASK_QUESTION : BLOCKED_TEXT);

// The statuses the child read, in order, with repeats folded. Each scenario allows exactly these moves; the waiting status
// and completed are each entered at most once.
function assertStatusSequence(ctx: AttentionContext, kind: Kind, mode: Mode): void {
  const waiting = waitingStatus(kind);
  const folded: string[] = [];
  for (const e of statusesOf(ctx)) if (folded.at(-1) !== e.status) folded.push(e.status);
  const allowed = new Set([`working>${waiting}`, `${waiting}>working`, `${waiting}>completed`, "working>completed"]);
  for (let i = 1; i < folded.length; i++) {
    assert.ok(allowed.has(`${folded[i - 1]}>${folded[i]}`), `status moved ${folded[i - 1]} -> ${folded[i]}; sequence ${folded}`);
  }
  for (const status of [waiting, "completed"]) assert.ok(folded.filter((s) => s === status).length <= 1, `${status} was entered twice; sequence ${folded}`);
  assert.ok(!folded.includes(kind === "ask" ? "blocked" : "attention"), `the other waiting status appeared; sequence ${folded}`);
  assert.ok(!folded.includes("idle"), `idle appeared; sequence ${folded}`);
  if (mode === "resolved") assert.equal(folded.at(-1), "completed", `the last status read is completed; sequence ${folded}`);
  else assert.equal(folded.at(-1), waiting, `the last status read is ${waiting}; sequence ${folded}`);
}

function assertMain(ctx: AttentionContext, kind: Kind, mode: Mode): void {
  const results: string[] = [];
  for (const e of ctx.events) {
    if (e.t !== "main.call") continue;
    assert.equal(new Set(e.triggers).size, e.triggers.length, `a Trigger reached Main twice in one conversation: ${e.triggers}`);
    assert.ok(e.reports.length <= 2, `Main was shown more Reports than the question and the result: ${e.reports}`);
    if (e.toolResult !== null) results.push(e.toolResult);
  }
  const seen = new Set(ctx.events.flatMap((e) => (e.t === "main.call" ? e.triggers : [])));
  assert.ok(seen.has(`${SOURCE.extension}:${SOURCE.instance}:${ctx.askId}`), "Main saw the ask");
  const relays = relaysOf(ctx).filter((r) => r.ticketId === ctx.ticketId);
  const opened = relays.filter((r) => r.opened.length > 0);
  assert.equal(opened.length, 1, `exactly one Report relay opened an item; saw ${JSON.stringify(relays)}`);
  assert.equal(opened[0]!.opened.length, 1, "the relay opened one item");
  assert.equal(opened[0]!.status, waitingStatus(kind), "the relay carried the waiting status");
  assert.equal(relays.filter((r) => r.status === "blocked").length, kind === "block" ? 1 : 0, `blocked relays: ${JSON.stringify(relays)}`);
  assert.equal(relays.filter((r) => r.status === "attention").length, kind === "ask" ? 1 : 0, `attention relays: ${JSON.stringify(relays)}`);
  if (mode === "waiting") return;
  for (const answer of ctx.answers) assert.ok(seen.has(`${SOURCE.extension}:${SOURCE.instance}:${answer.id}`), "Main saw the answer");
  const delivered = results.filter((text) => {
    const shown = /^ticket (\S+) delivered; answered (\S+)/.exec(text);
    return shown !== null && ticketIdFrom(shown[1]!) === ctx.ticketId && shown[2] === opened[0]!.opened[0];
  });
  assert.ok(delivered.length >= 1, `Main's deliver linked the answer to ${opened[0]!.opened[0]}; it saw ${JSON.stringify(results)}`);
  assert.ok(!results.some((text) => text.startsWith("invalid_input")), "no tool call was rejected");
  assert.ok(relays.some((r) => r.status === "completed"), "the ending Report was relayed as completed");
}

// The state after the clean recover and the idempotent second one, for every KA point that ends with an answered Ticket.
function assertResolved(ctx: AttentionContext, kind: Kind): void {
  const { discord, result, ticketId, askId, attention } = ctx;
  assert.equal(discord.channels[CHANNEL_ID]!.messages.filter((m) => m.author.id === BOT_ID).length, 0, "the bot posted only inside the Ticket thread");
  assert.deepEqual(
    discord.threadCreates,
    [{ channelId: CHANNEL_ID, messageId: askId, threadId: askId }],
    "exactly one thread, created from the start message",
  );
  assert.equal(result.tickets.length, 1, "one Ticket");
  assert.deepEqual(result.openTickets, [], "no open Ticket remains");
  assert.deepEqual(result.pendingReceipts, [], "every Receipt is final");

  const texts = botTexts(ctx, askId);
  assert.equal(count(texts, (t) => t.startsWith(ACK_PREFIX)), 1, `one acknowledgement; thread holds ${JSON.stringify(texts)}`);
  assert.equal(count(texts, (t) => t === askedText(kind)), 1, `the question once; thread holds ${JSON.stringify(texts)}`);
  assert.equal(count(texts, (t) => t === resultFor(WORLD.file)), 1, `the result once; thread holds ${JSON.stringify(texts)}`);
  assert.equal(texts.length, 3, `no other bot message; thread holds ${JSON.stringify(texts)}`);

  const ticket = result.tickets[0]!;
  assert.equal(ticket.stage, "completed");
  assert.equal(ticket.outcome?.text, resultFor(WORLD.file));
  assert.ok(ticket.outcome?.evidence?.includes(`printed: ${WORLD.content}`), "the evidence is what the shell printed");
  assert.equal(ticket.ack, "sent");
  assert.equal(ticket.assignments, 1, "the answer joined the open Ticket; no new Assignment");
  assert.equal(ticket.seal?.status, "unanswered", "a sealed conversation does not answer (I4)");
  assert.equal(ticket.seal?.reported, false);
  assert.equal(ticket.seal?.execCallsUnchanged, true, "no model call after the seal (I4)");
  assert.equal(attention.sealed[ticketId], true, "sealed at the end");
  assert.deepEqual(attention.periods[ticketId]?.map((p) => [p.reason, p.hasPrev, p.status]), [["start", false, "completed"]], "one period");
  assert.deepEqual(attention.views[ticketId]?.questions, [], "no question is open at the end");

  assert.equal(ctx.answers.length, 1, "one answer message");
  assert.equal(ctx.answers[0]!.channelId, askId, "the answer sits in the Ticket thread");
  assert.deepEqual(attention.answers[ctx.answers[0]!.id], { kind: "main-session", started: [], delivered: [ticketId] }, "the answer was delivered, not started");
  assert.equal(readFileSync(join(ctx.dir, "work", ticketId, HELLO.file), "utf8"), HELLO.content);
  assert.equal(readFileSync(join(ctx.dir, "work", ticketId, WORLD.file), "utf8"), WORLD.content);
  assert.equal(answerTurns(ctx), 1, "the answer is in the Executor conversation exactly once");

  for (const pid of new Set(ctx.events.filter((e) => e.t === "extension.start").map((e) => e.pid))) {
    const starts = ctx.events.filter((e) => e.t === "extension.start" && e.pid === pid).length;
    assert.ok(starts <= 1, `extension.start ran ${starts} times for the Ticket in one process`);
  }
  assert.equal(ctx.events.filter((e) => e.t === "extension.start" && e.tag === "recover2").length, 0, "a Completed Ticket is never started again (I5)");
  for (const e of [...ctx.events, ...ctx.followEvents]) {
    if (e.tag !== "recover2") continue;
    assert.ok(e.t !== "main.call" && e.t !== "exec.call" && e.t !== "deliver", `the second recover did work: ${e.t}`);
  }
  assertMain(ctx, kind, "resolved");
  assertStatusSequence(ctx, kind, "resolved");
}

// The state after recovers when the person never answered: the Ticket still waits, and the recovers did no work.
function assertWaiting(ctx: AttentionContext, kind: Kind): void {
  const { discord, result, ticketId, askId, attention } = ctx;
  assert.equal(discord.channels[CHANNEL_ID]!.messages.filter((m) => m.author.id === BOT_ID).length, 0, "the bot posted only inside the Ticket thread");
  assert.equal(result.tickets.length, 1, "one Ticket");
  assert.deepEqual(result.openTickets, [ticketId], "the Ticket is still open");
  assert.deepEqual(result.pendingReceipts, [], "every Receipt is final");
  assert.equal(ctx.answers.length, 0, "no answer was posted");

  const texts = botTexts(ctx, askId);
  assert.equal(count(texts, (t) => t.startsWith(ACK_PREFIX)), 1, `one acknowledgement; thread holds ${JSON.stringify(texts)}`);
  assert.equal(count(texts, (t) => t === askedText(kind)), 1, `the question once; thread holds ${JSON.stringify(texts)}`);
  assert.equal(texts.length, 2, `no other bot message; thread holds ${JSON.stringify(texts)}`);

  const view = attention.views[ticketId]!;
  assert.equal(view.stage, "open");
  assert.equal(view.status, waitingStatus(kind), "the Ticket still waits");
  assert.equal(view.questions.length, 1, "one open question");
  assert.equal(view.questions[0]!.blocking, kind === "block");
  assert.equal(result.tickets[0]!.outcome, null, "no result invented");

  const recovered = ctx.events.filter((e) => isRecoverTag(e.tag));
  assert.equal(recovered.filter((e) => e.t === "main.call" || e.t === "exec.call").length, 0, "no model call after the restart");
  assert.equal(callsIn(ctx, isRecoverTag).filter((c) => c.kind === "send").length, 0, "no post after the restart");
  assertMain(ctx, kind, "waiting");
  assertStatusSequence(ctx, kind, "waiting");
}

export function assertAttention(ctx: AttentionContext, kind: Kind, mode: Mode = "resolved"): void {
  if (mode === "resolved") assertResolved(ctx, kind);
  else assertWaiting(ctx, kind);
}
