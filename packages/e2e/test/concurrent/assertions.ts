import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ACK_PREFIX, askMessage, isRecoverTag, type AskSpec, type Loaded } from "../recovery/assertions.ts";
import { BOT_ID } from "../recovery/discord-persistent.ts";
import { resultFor } from "../recovery/scenarios.ts";

const botTexts = (ctx: Loaded, threadId: string): string[] =>
  (ctx.discord.channels[threadId]?.messages ?? []).filter((m) => m.author.id === BOT_ID).map((m) => m.content);

export function ticketOf(ctx: Loaded, ask: AskSpec) {
  const threadId = askMessage(ctx, ask).id;
  const ticket = ctx.result.tickets.find((t) => t.startThread === `discord:${threadId}`);
  assert.ok(ticket, `a Ticket started in the thread of ${ask.file}`);
  return { ticket, threadId };
}

// Each ask's file sits in its own Ticket's work directory with its own content.
export function assertWorkFiles(ctx: Loaded, asks: readonly AskSpec[]): void {
  const dirs = new Set<string>();
  for (const ask of asks) {
    const { ticket } = ticketOf(ctx, ask);
    dirs.add(ticket.ticketId);
    assert.equal(readFileSync(join(ctx.dir, "work", ticket.ticketId, ask.file), "utf8"), ask.content, `${ask.file} in its own work directory`);
  }
  assert.equal(dirs.size, asks.length, "one work directory per Ticket");
}

// KC5: one Ticket completed, the other aborted (stopped) before the kill. The abort did not spread and is not undone.
export function assertMixed(ctx: Loaded, done: AskSpec, stopped: AskSpec): void {
  const { result, discord, events } = ctx;
  assert.equal(discord.threadCreates.length, 2, "one thread per ask");
  assert.equal(result.tickets.length, 2, "one Ticket per ask");
  assert.deepEqual(result.openTickets, [], "no open Ticket remains");
  assert.deepEqual(result.pendingReceipts, [], "every Receipt is final");

  const a = ticketOf(ctx, done);
  const posted = botTexts(ctx, a.threadId);
  assert.deepEqual(
    [posted.filter((t) => t.startsWith(ACK_PREFIX)).length, posted.filter((t) => t === resultFor(done.file)).length, posted.length],
    [1, 1, 2],
    `the completed Ticket's thread holds one ack and one result; it holds ${JSON.stringify(posted)}`,
  );
  assert.equal(a.ticket.stage, "completed");
  assert.equal(a.ticket.assignments, 1);
  assert.equal(a.ticket.outcome?.text, resultFor(done.file));
  assert.ok(a.ticket.outcome?.evidence?.includes(`printed: ${done.content}`), "the evidence is what the shell printed");
  assert.equal(a.ticket.ack, "sent");
  assert.equal(a.ticket.seal?.status, "unanswered", "the completed Ticket is sealed");
  assert.equal(a.ticket.seal?.execCallsUnchanged, true);

  const b = ticketOf(ctx, stopped);
  const held = botTexts(ctx, b.threadId);
  assert.equal(held.length, 1, `the stopped Ticket's thread holds only its ack; it holds ${JSON.stringify(held)}`);
  assert.ok(held[0]!.startsWith(ACK_PREFIX));
  assert.equal(b.ticket.stage, "stopped");
  assert.equal(b.ticket.outcome, null, "no result invented for the stopped Ticket");
  assert.equal(b.ticket.ack, "sent");

  const starts = events.filter((e) => e.t === "extension.start");
  assert.equal(starts.filter((e) => e.ticketId === b.ticket.ticketId && isRecoverTag(e.tag)).length, 0, "the stopped Ticket is never started in a recover (I5)");
  assert.equal(starts.filter((e) => e.ticketId === b.ticket.ticketId && e.tag === "run").length, 1, "the stopped Ticket was started once before the abort");
  for (const e of events) {
    if (e.t === "main.call") assert.ok(!e.reports.includes(b.ticket.ticketId), "no Report of the stopped Ticket reached Main");
  }
}
