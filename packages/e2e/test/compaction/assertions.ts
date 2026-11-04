import assert from "node:assert/strict";
import { loadContext, type Loaded } from "../recovery/assertions.ts";
import { BOT_ID, CHANNEL_ID } from "../recovery/discord-persistent.ts";
import type { ChildResult } from "../recovery/events.ts";
import { againFor, COMPACT_A, COMPACT_B, COMPACT_C, FILLER_PAD, FILLER_TURN, fillerReplyFor, resultFor } from "../recovery/scenarios.ts";
import { readCompactionEvents, type CompactionEvent, type CompactionResult } from "./events.ts";

export interface CompactionContext extends Loaded {
  readonly compaction: CompactionResult;
  readonly compactionEvents: readonly CompactionEvent[];
  readonly a: string;
  readonly b: string;
  readonly c: string;
}

export function loadCompaction(dir: string): CompactionContext {
  const ctx = loadContext(dir);
  const compaction = (ctx.result as ChildResult & { compaction?: CompactionResult }).compaction;
  assert.ok(compaction, "the child wrote the S8 reads");
  const id = (file: string): string => {
    const found = compaction.ticketByFile[file];
    assert.ok(found, `a Ticket for ${file}`);
    return found;
  };
  return { ...ctx, compaction, compactionEvents: readCompactionEvents(dir), a: id(COMPACT_A.file), b: id(COMPACT_B.file), c: id(COMPACT_C.file) };
}

const botMessages = (ctx: Loaded) =>
  Object.entries(ctx.discord.channels).flatMap(([channelId, channel]) =>
    channel.messages.filter((m) => m.author.id === BOT_ID).map((m) => ({ channelId, content: m.content })),
  );
const channelBotTexts = (ctx: Loaded): string[] => botMessages(ctx).flatMap((m) => (m.channelId === CHANNEL_ID ? [m.content] : []));

export function statusReplies(ctx: Loaded): string[] {
  return channelBotTexts(ctx).filter((text) => text.startsWith("status:"));
}

// K5: no message twice on the platform, no Trigger twice in one Main conversation, the completed Ticket stays sealed.
export function assertNoDuplicates(ctx: CompactionContext): void {
  const seen = new Set<string>();
  for (const m of botMessages(ctx)) {
    const key = `${m.channelId}\u0000${m.content}`;
    assert.ok(!seen.has(key), `the bot posted twice in ${m.channelId}: ${m.content}`);
    seen.add(key);
  }
  for (const call of ctx.events) {
    if (call.t !== "main.call") continue;
    assert.equal(new Set(call.triggers).size, call.triggers.length, `a Trigger reached Main twice in one conversation: ${call.triggers}`);
    assert.equal(new Set(call.reports).size, call.reports.length, `a Report reached Main twice in one conversation: ${call.reports}`);
  }
  const c = ctx.result.tickets.find((t) => t.ticketId === ctx.c);
  assert.ok(c?.seal, "the completed Ticket was probed for the seal");
  assert.equal(c.seal.status, "unanswered", "a sealed conversation does not answer");
  assert.equal(c.seal.reported, false);
  assert.equal(c.seal.execCallsUnchanged, true, "no model call after the seal");
  assert.deepEqual(ctx.result.pendingReceipts, [], "every Receipt is final");
}

// K1 to K3: one compaction, each filler answered once, STATUS? lists A and B (not C), OLD:invoice resumed C.
export function assertCompactStory(ctx: CompactionContext, options: { readonly fillerTurn?: boolean } = {}): void {
  assert.equal(ctx.compaction.compactions, 1, "exactly one compaction entry");
  const texts = channelBotTexts(ctx);
  assert.equal(texts.filter((t) => t === fillerReplyFor(FILLER_PAD)).length, 1, "the padding filler answered once");
  if (options.fillerTurn !== false) assert.equal(texts.filter((t) => t === fillerReplyFor(FILLER_TURN)).length, 1, "the filler turn answered once");
  const replies = statusReplies(ctx);
  assert.equal(replies.length, 1, `one status reply; saw ${JSON.stringify(replies)}`);
  const listed = replies[0]!.slice("status:".length).trim().split(/\s+/).sort();
  assert.deepEqual(listed, [ctx.a, ctx.b].sort(), "the status reply lists exactly A and B");
  assert.equal(texts.filter((t) => t === `resumed ${ctx.c}`).length, 1, "OLD:invoice resumed C once");
  const cThread = botMessages(ctx).filter((m) => m.content === resultFor(COMPACT_C.file) || m.content === againFor(COMPACT_C.file));
  assert.equal(cThread.length, 2, "C reported ready once per Assignment");
  assert.equal(ctx.compaction.statuses[ctx.a], "attention");
  assert.equal(ctx.compaction.statuses[ctx.b], "attention");
  assert.equal(ctx.compaction.stages[ctx.c], "completed");
  assert.equal(ctx.compaction.health.status, "ok", "the compaction entry is ok at the end");
}

export const compactedEvents = (ctx: CompactionContext) => ctx.compactionEvents.flatMap((e) => (e.t === "compacted" ? [e] : []));
export const healthEvents = (ctx: CompactionContext) => ctx.compactionEvents.flatMap((e) => (e.t === "health" ? [e] : []));
