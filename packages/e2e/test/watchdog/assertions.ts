import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { BOT_ID, CHANNEL_ID, loadDiscordState, type DiscordState } from "../recovery/discord-persistent.ts";
import { discordPath, readEvents, resultPath, type ChildEvent, type ChildResult } from "../recovery/events.ts";
import { ACK_PREFIX } from "../recovery/assertions.ts";
import { MARKER, readWatchdogEvents, WATCHDOG_INSTANCE, WATCHDOG_SOURCE, type WatchdogEvent, type WatchdogResult } from "./events.ts";
import { ticketIdFrom } from "@pivot/core";

export type Scenario = "stalled" | "progress";

export interface WatchdogContext {
  readonly dir: string;
  readonly discord: DiscordState;
  readonly events: readonly ChildEvent[];
  readonly watchdog: readonly WatchdogEvent[];
  readonly result: ChildResult & { readonly watchdog: WatchdogResult };
}

export function loadWatchdog(dir: string): WatchdogContext {
  return {
    dir,
    discord: loadDiscordState(discordPath(dir)),
    events: readEvents(dir),
    watchdog: readWatchdogEvents(dir),
    result: JSON.parse(readFileSync(resultPath(dir), "utf8")) as WatchdogContext["result"],
  };
}

const WATCHDOG_EVENT_TYPES = new Set(["tick-done", "tick-skipped-busy", "read-failed", "raised", "receive-failed", "skipped-unknown-thread", "skipped-no-notify-thread"]);

export const receivesOf = (ctx: WatchdogContext, id: string, tag?: (tag: string) => boolean) =>
  ctx.watchdog.flatMap((e) => (e.t === "receive" && e.id === id && (tag === undefined || tag(e.tag)) ? [e] : []));

export const stalledId = (ctx: WatchdogContext): string => ctx.result.watchdog.raisedTick.raised[0]!;

export function assertWatchdog(ctx: WatchdogContext, scenario: Scenario): void {
  const { discord, result, events, watchdog } = ctx;
  const found = result.watchdog;
  const ticketId = found.ticketId;
  const threadId = found.startThread.replace(/^discord:/, "");

  assert.equal(result.tickets.length, 1, "one Ticket");
  assert.equal(found.stage, "open", "the Ticket is still open");
  assert.deepEqual(result.openTickets, [ticketId], "read open-tickets still lists the Ticket");
  assert.deepEqual(result.pendingReceipts, [], "no pending Receipt");
  assert.equal(found.ack, "sent", "the acknowledgement Receipt is sent");
  assert.equal(found.raisedTick.raised.length, 1, "the Watchdog raised exactly one finding");
  assert.deepEqual(found.lastTick, { status: "done", raised: [] }, "the Watchdog's last tick is idle");
  if (scenario === "progress") assert.ok(found.latestReport !== null, "the Ticket reported progress before the stall");
  else assert.equal(found.latestReport, null, "the Ticket never reported");

  const id = stalledId(ctx);
  assert.match(id, scenario === "stalled" ? new RegExp(`^stalled:${ticketId}:1:none$`) : new RegExp(`^stalled:${ticketId}:1:r\\d+$`));
  const raisedEverywhere = new Set(watchdog.flatMap((e) => (e.t === "tick" ? e.raised : [])));
  assert.deepEqual([...raisedEverywhere], [id], "every process raised the same one finding id (a stable id)");
  assert.equal(found.dispositions[id], "main-session", "the core relayed the notice to the Main Session");

  const posted = (discord.channels[threadId]?.messages ?? []).filter((m) => m.author.id === BOT_ID).map((m) => m.content);
  const isMarker = (text: string): boolean => text.startsWith(`${MARKER} stalled-ticket `) && ticketIdFrom(text.slice(`${MARKER} stalled-ticket `.length)) === ticketId;
  assert.equal(posted.filter((text) => text.startsWith(ACK_PREFIX)).length, 1, `one acknowledgement; thread holds ${JSON.stringify(posted)}`);
  assert.equal(posted.filter(isMarker).length, 1, `the marker is in the Ticket thread exactly once; thread holds ${JSON.stringify(posted)}`);
  assert.equal(posted.length, 2, `no other bot message; thread holds ${JSON.stringify(posted)}`);
  const everyMarker = Object.values(discord.channels)
    .flatMap((channel) => channel.messages)
    .filter((m) => m.author.id === BOT_ID && m.content.startsWith(MARKER));
  assert.equal(everyMarker.length, 1, "the marker text appears once across the whole platform state");
  assert.equal(discord.channels[CHANNEL_ID]!.messages.filter((m) => m.author.id === BOT_ID).length, 0, "the bot posted only inside the Ticket thread");

  const ref = `${WATCHDOG_SOURCE.extension}:${WATCHDOG_INSTANCE}:${id}`;
  const lastMain = events.filter((e) => e.t === "main.call").at(-1);
  assert.ok(lastMain && lastMain.t === "main.call", "Main was called");
  assert.equal(lastMain.triggers.filter((r) => r === ref).length, 1, `the Watchdog Trigger's ref appears once in Main's final conversation: ${lastMain.triggers}`);

  const accepted = receivesOf(ctx, id).filter((e) => e.result === "accepted");
  assert.ok(accepted.length <= 1, `the core accepted the Watchdog Trigger ${accepted.length} times`);
  for (const event of watchdog) {
    if (event.t === "watchdog.event") assert.ok(WATCHDOG_EVENT_TYPES.has(event.type), `unknown Watchdog event ${event.type}`);
  }
  assert.equal(watchdog.filter((e) => e.t === "notice" && (e.ticket === null || ticketIdFrom(e.ticket) !== ticketId)).length, 0, "Main only saw notices about this Ticket");
}
