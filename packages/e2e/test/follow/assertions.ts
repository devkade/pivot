import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { isStartLine, askMessage, loadContext, type Loaded } from "../recovery/assertions.ts";
import { BOT_ID, CHANNEL_ID, PERSON_ID } from "../recovery/discord-persistent.ts";
import type { ChildResult } from "../recovery/events.ts";
import { followAckFor, HELLO, isFollowMessage, resultFor, SOURCE, WORLD } from "../recovery/scenarios.ts";
import { readFollowEvents, type FollowEvent, type FollowResult } from "./events.ts";
import { ticketIdFrom } from "@pivot/core";

// resume: the follow-up reopened the ended Ticket.
export type Kind = "resume";

export interface FollowContext extends Loaded {
  readonly follow: FollowResult;
  readonly followEvents: readonly FollowEvent[];
  readonly ticketId: string;
  readonly askId: string;
  // The follow-up or link messages the person posted, with the thread each one was posted in.
  readonly followMessages: readonly { readonly id: string; readonly channelId: string }[];
}

export function loadFollow(dir: string): FollowContext {
  const ctx = loadContext(dir);
  const follow = (ctx.result as ChildResult & { follow?: FollowResult }).follow;
  assert.ok(follow, "the child wrote the S4 reads");
  const askId = askMessage(ctx, HELLO).id;
  const ticket = ctx.result.tickets.find((t) => t.startThread === `discord:${askId}`);
  assert.ok(ticket, "the Ticket exists");
  const followMessages = Object.entries(ctx.discord.channels).flatMap(([channelId, channel]) =>
    channel.messages.filter((m) => m.author.id === PERSON_ID && isFollowMessage(m.content)).map((m) => ({ id: m.id, channelId })),
  );
  return { ...ctx, follow, followEvents: readFollowEvents(dir), ticketId: ticket.ticketId, askId, followMessages };
}

export const botTexts = (ctx: Loaded, channelId: string): string[] =>
  (ctx.discord.channels[channelId]?.messages ?? []).filter((m) => m.author.id === BOT_ID).map((m) => m.content);

const count = (texts: readonly string[], match: (text: string) => boolean): number => texts.filter(match).length;
const startsOf = (ctx: FollowContext) => ctx.followEvents.flatMap((e) => (e.t === "start" ? [e] : []));
const deliversOf = (ctx: FollowContext) => ctx.followEvents.flatMap((e) => (e.t === "deliver" ? [e] : []));

export const resumeStarts = (ctx: FollowContext) => startsOf(ctx).filter((e) => e.reason === "resume");

// How many user turns of the Executor model's last call carry the follow-up: the conversation holds it once or never.
export function followUpTurns(ctx: FollowContext): number {
  const last = ctx.followEvents.filter((e) => e.t === "exec.users").at(-1);
  assert.ok(last && last.t === "exec.users", "the Executor model was called");
  return last.users.filter((text) => text.includes(`also write ${WORLD.file}`)).length;
}

function assertMain(ctx: FollowContext): void {
  const results: string[] = [];
  for (const e of ctx.events) {
    if (e.t !== "main.call") continue;
    assert.equal(new Set(e.triggers).size, e.triggers.length, `a Trigger reached Main twice in one conversation: ${e.triggers}`);
    assert.ok(e.reports.length <= 2, `Main was shown more Reports than the two periods can produce: ${e.reports}`);
    if (e.toolResult !== null) results.push(e.toolResult);
  }
  const seen = new Set(ctx.events.flatMap((e) => (e.t === "main.call" ? e.triggers : [])));
  for (const message of ctx.followMessages) {
    assert.ok(seen.has(`${SOURCE.entry}:${message.id}`), "Main saw the follow-up");
  }
  const delivered = results.filter((text) => /^ticket \S+ (?:follow-up recorded for delivery|resume recorded)/.test(text));
  assert.ok(
    delivered.some((text) => {
      const shown = /^ticket (\S+) resume recorded\b/.exec(text);
      return shown !== null && ticketIdFrom(shown[1]!) === ctx.ticketId;
    }),
    `Main's deliver confirmed the saved Resume; it saw ${JSON.stringify(delivered)}`,
  );
}

// The state after the clean recover and the idempotent second one, for every KF point.
export function assertFollow(ctx: FollowContext, _kind: Kind): void {
  const { discord, result, follow, ticketId, askId } = ctx;
  assert.equal(discord.channels[CHANNEL_ID]!.messages.filter((m) => m.author.id === BOT_ID).length, 0, "the bot posted only inside threads");
  assert.equal(discord.threadCreates.length, 1, "one thread per start message");
  assert.deepEqual(
    discord.threadCreates.filter((t) => t.messageId === askId),
    [{ channelId: CHANNEL_ID, messageId: askId, threadId: askId }],
    "exactly one thread, created from the start message",
  );
  assert.equal(result.tickets.length, 1, "one Ticket, whatever the follow-up did");
  assert.deepEqual(result.openTickets, [], "no open Ticket remains");
  assert.deepEqual(result.pendingReceipts, [], "every Receipt is final");
  assert.equal(ctx.followMessages.length, 1, "one follow-up message");
  const [followMessage] = ctx.followMessages;
  const ticket = result.tickets[0]!;

  const startTexts = botTexts(ctx, askId);
  assert.equal(count(startTexts, isStartLine), 1, `one start line; thread holds ${JSON.stringify(startTexts)}`);
  assert.equal(ticket.ack, "sent");

  const followThread = followMessage!.channelId;
  assert.equal(followThread, askId, "the follow-up sits in the Ticket thread");
  assert.equal(count(startTexts, (t) => t === resultFor(HELLO.file)), 1, `the first result once; thread holds ${JSON.stringify(startTexts)}`);
  const where = botTexts(ctx, followThread);
  assert.equal(count(where, (t) => t === resultFor(WORLD.file)), 1, `the second result once in the thread that asked; thread holds ${JSON.stringify(where)}`);
  assert.equal(count(where, (t) => t === followAckFor(ticketId)), 1, `one follow-up acknowledgement; thread holds ${JSON.stringify(where)}`);
  assert.equal(startTexts.length, 4, `no other bot message; thread holds ${JSON.stringify(startTexts)}`);

  assert.equal(ticket.stage, "completed");
  assert.equal(ticket.outcome?.text, resultFor(WORLD.file));
  assert.ok(ticket.outcome?.evidence?.includes(`printed: ${WORLD.content}`), "the evidence is what the shell printed");
  assert.equal(ticket.assignments, 2, "Assignments of every period");
  assert.equal(ticket.seal?.status, "unanswered", "a sealed conversation does not answer (I4)");
  assert.equal(ticket.seal?.reported, false);
  assert.equal(ticket.seal?.execCallsUnchanged, true, "no model call after the seal (I4)");
  assert.equal(follow.sealed[ticketId], true, "sealed again at the end (I11)");

  const periods = follow.periods[ticketId]?.map((p) => [p.reason, p.hasPrev, p.status]);
  assert.deepEqual(periods, [["start", false, "completed"], ["resume", true, "completed"]], "periods of the Ticket (I8)");
  assert.deepEqual(follow.dispositions[followMessage!.id], { kind: "main-session", started: [], delivered: [ticketId] }, "delivered, not started");
  assert.deepEqual(follow.ticketThreads[ticketId], [`discord:${askId}`]);
  assert.deepEqual(follow.threads[`discord:${askId}`], [ticketId]);

  assert.equal(readFileSync(join(ctx.dir, "work", ticketId, HELLO.file), "utf8"), HELLO.content);
  assert.equal(readFileSync(join(ctx.dir, "work", ticketId, WORLD.file), "utf8"), WORLD.content);
  assert.equal(followUpTurns(ctx), 1, "the follow-up is in the Executor conversation exactly once (I10)");

  const starts = startsOf(ctx);
  assert.deepEqual([...new Set(starts.map((e) => e.number))].sort(), [1, 2], "Assignment numbers started");
  for (const e of starts) assert.equal(e.reason, e.number === 1 ? "start" : "resume");
  for (const e of resumeStarts(ctx)) assert.equal(e.sealed, false, "the conversation is unsealed whenever a period is open (I11)");
  assert.equal(deliversOf(ctx).length, 0, "a Resume carries the message in its brief, not as a delivery");
  assert.equal(deliversOf(ctx).filter((e) => e.tag === "recover2").length, 0, "the second recover delivers nothing");

  for (const pid of new Set(startsOf(ctx).map((e) => e.pid))) {
    for (const number of new Set(startsOf(ctx).map((e) => e.number))) {
      const calls = startsOf(ctx).filter((e) => e.pid === pid && e.number === number).length;
      assert.ok(calls <= 1, `extension.start ran ${calls} times for Assignment ${number} in one process`);
    }
  }
  assert.equal(startsOf(ctx).filter((e) => e.tag === "recover2").length, 0, "an ended or stopped Ticket is never started again (I5)");
  assertMain(ctx);
}
