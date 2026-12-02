import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { BOT_ID, CHANNEL_ID, loadDiscordState, PERSON_ID, type DiscordCall, type DiscordState } from "./discord-persistent.ts";
import { callsPath, discordPath, readEvents, resultPath, type ChildEvent, type ChildResult } from "./events.ts";
import { askFor, HELLO, resultFor, SOURCE, START_LINE } from "./scenarios.ts";
import { ticketIdFrom } from "@pivot/core";

// The first post of a Ticket's thread is Main's own start line (scenarios.ts `mainRouter`): the core posts nothing at
// creation. Matched exactly, never by any wording the core used to post.
export { START_LINE };
export const isStartLine = (text: string): boolean => text === START_LINE;

export type CallRecord = DiscordCall & { readonly tag: string };

export interface Loaded {
  readonly dir: string;
  readonly discord: DiscordState;
  readonly events: readonly ChildEvent[];
  readonly calls: readonly CallRecord[];
  readonly result: ChildResult;
}

export function loadContext(dir: string): Loaded {
  const calls = existsSync(callsPath(dir))
    ? readFileSync(callsPath(dir), "utf8")
        .split("\n")
        .filter((line) => line.length > 0)
        .map((line) => JSON.parse(line) as CallRecord)
    : [];
  return {
    dir,
    discord: loadDiscordState(discordPath(dir)),
    events: readEvents(dir),
    calls,
    result: JSON.parse(readFileSync(resultPath(dir), "utf8")) as ChildResult,
  };
}

export interface AskSpec {
  readonly file: string;
  readonly content: string;
}

export interface InvariantOptions {
  // The Write asks the person made; default is the single hello.txt ask.
  readonly asks?: readonly AskSpec[];
}

export const isRecoverTag = (tag: string): boolean => tag.startsWith("recover");

export const callsIn = (ctx: Loaded, predicate: (tag: string) => boolean): CallRecord[] => ctx.calls.filter((call) => predicate(call.tag));

export function findAsk(discord: DiscordState, ask: AskSpec) {
  const found = discord.channels[CHANNEL_ID]!.messages.find((m) => m.author.id === PERSON_ID && m.content === askFor(ask.file, ask.content));
  assert.ok(found, `the person's ask for ${ask.file} is on the platform`);
  return found;
}

export const askMessage = (ctx: Loaded, ask: AskSpec) => findAsk(ctx.discord, ask);

// Section 4.4 of the S2 contract, applied to the final state after the clean recover.
export function assertInvariants(ctx: Loaded, options: InvariantOptions = {}): void {
  const asks = options.asks ?? [HELLO];
  const { discord, result, events } = ctx;

  assert.equal(discord.channels[CHANNEL_ID]!.messages.filter((m) => m.author.id === BOT_ID).length, 0, "the bot posted only inside Ticket threads");
  assert.equal(discord.threadCreates.length, asks.length, "one thread per start message (I1)");
  assert.equal(result.tickets.length, asks.length, "one Ticket per ask (I1)");
  assert.deepEqual(result.openTickets, [], "no open Ticket remains");
  assert.deepEqual(result.pendingReceipts, [], "every Receipt is final (I7)");

  for (const ask of asks) {
    const message = askMessage(ctx, ask);
    assert.deepEqual(
      discord.threadCreates.filter((t) => t.messageId === message.id),
      [{ channelId: CHANNEL_ID, messageId: message.id, threadId: message.id }],
      "exactly one thread, created from the start message",
    );
    const posted = (discord.channels[message.id]?.messages ?? []).filter((m) => m.author.id === BOT_ID).map((m) => m.content);
    assert.equal(posted.filter(isStartLine).length, 1, `one start line, from Main (I2); thread holds ${JSON.stringify(posted)}`);
    assert.equal(posted.filter((text) => text === resultFor(ask.file)).length, 1, `one result message (I3); thread holds ${JSON.stringify(posted)}`);
    assert.equal(posted.length, 2, `no other bot message; thread holds ${JSON.stringify(posted)}`);

    const ticket = result.tickets.find((t) => t.startThread === `discord:${message.id}`);
    assert.ok(ticket, `a Ticket started in thread discord:${message.id}`);
    assert.equal(ticket.stage, "completed");
    assert.equal(ticket.assignments, 1, "one Assignment");
    assert.equal(ticket.outcome?.text, resultFor(ask.file));
    assert.ok(ticket.outcome?.evidence?.includes(`printed: ${ask.content}`), "the evidence is what the shell printed");
    assert.equal(ticket.ack, "sent", "Main's start line reached the thread");
    assert.ok(ticket.seal, "the Ticket was probed for the seal");
    assert.equal(ticket.seal.status, "unanswered", "a sealed conversation does not answer (I4)");
    assert.equal(ticket.seal.reported, false);
    assert.equal(ticket.seal.execCallsUnchanged, true, "no model call after the seal (I4)");
  }

  const ticketIds = new Set(result.tickets.map((t) => t.ticketId));
  const mainCalls = events.filter((e) => e.t === "main.call");
  const seenTriggers = new Set<string>();
  for (const call of mainCalls) {
    assert.equal(new Set(call.triggers).size, call.triggers.length, `a Trigger reached Main twice in one conversation: ${call.triggers}`);
    assert.equal(new Set(call.reports).size, call.reports.length, `a Report reached Main twice in one conversation: ${call.reports}`);
    for (const ref of call.triggers) seenTriggers.add(ref);
    const created = /^ticket (\S+) created;/.exec(call.toolResult ?? "");
    // The result shows `<slug>-<ticketId>`; the assertion wants the bare id.
    if (created) assert.ok(ticketIds.has(ticketIdFrom(created[1]!)), `create_ticket created a Ticket that is not the expected one: ${created[1]}`);
  }
  for (const ask of asks) {
    assert.ok(seenTriggers.has(`${SOURCE.entry}:${askMessage(ctx, ask).id}`), `Main saw the ask for ${ask.file}`);
  }

  const starts = events.filter((e) => e.t === "extension.start");
  for (const pid of new Set(starts.map((e) => e.pid))) {
    for (const ticketId of ticketIds) {
      const count = starts.filter((e) => e.pid === pid && e.t === "extension.start" && e.ticketId === ticketId).length;
      assert.ok(count <= 1, `extension.start ran ${count} times for ${ticketId} in one process`);
    }
  }
  assert.equal(starts.filter((e) => e.tag === "recover2").length, 0, "a Completed Ticket is never started again (I5)");
}
