import type { CardReply, ExtensionHandle, HealthEntry, HealthStatus, Receive, SourceContext, Trigger } from "@pivot/extension-api";
import { channelOf, discordThreadKey, KEY_PREFIX } from "./keys.ts";
import { readPagesAfter } from "./paging.ts";
import { DiscordGoneError, type ConnectionState, type DiscordMessageEvent, type DiscordTransport, type TransportConnection } from "./transport.ts";

// Put on a message addressed to Pivot as soon as it is taken in, so the sender sees it was seen.
export const ACK_EMOJI = "\u{1F440}";

function laterThan(id: string, than: string | undefined): boolean {
  return than === undefined || BigInt(id) > BigInt(than);
}

// A message id is a Snowflake, so one less sits below it and above everything before it: a baseline there keeps the
// history out and still lets a read include the message itself.
function justBefore(id: string): string {
  return String(BigInt(id) - 1n);
}

function historyReader(transport: DiscordTransport, channelId: string, retry: () => void) {
  return async (after: string, limit: number) => {
    try {
      return await transport.getMessagesAfter(channelId, after, limit);
    } catch (error) {
      if (error instanceof DiscordGoneError) return undefined;
      console.error(`discord messenger: catch-up failed for channel ${channelId}:`, error instanceof Error ? error.message : error);
      retry();
      return undefined;
    }
  };
}

// What the receiving half needs from the messenger: the sending half owns the bot's identity, the reply targets and the
// address rules, because a post and an ingest both read them.
interface ReceiverDeps {
  readonly source: Trigger["source"];
  readonly transport: DiscordTransport;
  readonly topChannels: readonly string[];
  readonly maxPerThread: number;
  readonly retryMs: number;
  readonly schedule: (fn: () => void, ms: number) => void;
  readonly now: () => number;
  readonly expectedBotId: string | undefined;
  readonly isOwn: (event: DiscordMessageEvent) => boolean;
  readonly inScope: (channelId: string) => Promise<boolean>;
  readonly toTrigger: (event: DiscordMessageEvent) => Promise<Trigger>;
  // The connection is open as this bot.
  readonly connected: (botUserId: string) => void;
  // A message addressed to Pivot was taken: Pivot's next post in its channel replies to it.
  readonly addressed: (channelId: string, messageId: string) => void;
  // One of Pivot's own messages came in live: the only place its nonce is seen when the send's answer was lost.
  readonly posted: (event: DiscordMessageEvent) => void;
  // The owner-verified numbered card reply candidate for this event, when the channel has a known card generation.
  readonly cardReply?: (event: DiscordMessageEvent) => Promise<CardReply | undefined> | CardReply | undefined;
}

interface Receiver {
  start(receive: Receive, context: SourceContext): Promise<ExtensionHandle>;
  health(): readonly HealthEntry[];
  // Resolves when every live event, catch-up and scheduled retry so far has been processed.
  whenIdle(): Promise<void>;
}

// The receiving half of the messenger: the gateway connection, the ordered ingest queue, catch-up from the core's
// cursors and the retry of a channel whose delivery was rejected.
export function createReceiver(deps: ReceiverDeps): Receiver {
  const { source, transport, topChannels, maxPerThread, retryMs, schedule, now, isOwn, inScope, toTrigger } = deps;
  const watched = topChannels.map(discordThreadKey);
  const isTop = (channelId: string): boolean => topChannels.includes(channelId);
  let connection: { state: ConnectionState; detail?: string; at: number } = {
    state: "disconnected",
    detail: "not started",
    at: now(),
  };
  // High-water mark per channel of what this object delivered: drops a message seen both live and in a catch-up. The
  // persisted truth is the core's cursor (SourceContext.cursors).
  const cursor = new Map<string, string>();
  // Live events for a channel that is behind wait for catch-up (CP-D3). Its optional scan position includes
  // skipped records, but is never persisted as the core's delivery cursor.
  const behind = new Map<string, string | undefined>();
  // Channels waiting for a baseline. Catch-up never reads one (from its start it would take in the history the seed
  // keeps out, CP-D4); a live message in one is taken as the baseline instead (adoptBaseline).
  const unseeded = new Set<string>();
  // When the catch-up state last changed: the health entry's age.
  let catchUpAt = now();
  let queue: Promise<void> = Promise.resolve();
  const retries = new Set<Promise<void>>();

  return {
    async start(receive: Receive, context: SourceContext): Promise<ExtensionHandle> {
      let active = true;
      let started = false;
      let dropped = false;
      let open: TransportConnection | undefined;

      function enqueue(task: () => Promise<void>): Promise<void> {
        const next = queue.then(async () => {
          if (active) await task();
        });
        queue = next.catch((error: unknown) =>
          console.error("discord messenger: ingest failed:", error instanceof Error ? error.message : error),
        );
        return queue;
      }

      // Runs `task` on the ordered queue after retryMs, and keeps whenIdle waiting until it has run.
      function retryLater(task: () => Promise<void>): void {
        let done!: () => void;
        const retry = new Promise<void>((resolve) => (done = resolve));
        retries.add(retry);
        schedule(() => {
          void enqueue(task).finally(() => {
            retries.delete(retry);
            done();
          });
        }, retryMs);
      }

      function markBehind(channelId: string): void {
        if (behind.has(channelId)) return;
        behind.set(channelId, undefined);
        catchUpAt = now();
        retryLater(() => catchUp(channelId));
      }

      // Seeds a channel with no stored cursor at its newest message, so history from before Pivot watched it stays out
      // (CP-D4). A failed read is the channel's own: it stays pending and retried, and the pass around it goes on.
      async function seed(channelId: string): Promise<void> {
        try {
          const [newest] = await transport.getMessages(channelId, 1);
          await context.cursors.seed(source, discordThreadKey(channelId), newest?.id ?? "0");
        } catch (error) {
          // A channel that is gone has no history to keep out and nothing to retry: stop waiting for it.
          if (error instanceof DiscordGoneError) {
            if (unseeded.delete(channelId)) catchUpAt = now();
            return;
          }
          console.error(`discord messenger: seeding channel ${channelId} failed:`, error instanceof Error ? error.message : error);
          unseeded.add(channelId);
          catchUpAt = now();
          retryLater(async () => {
            // A live message may have supplied the baseline while this retry waited.
            if (unseeded.has(channelId)) await seed(channelId);
          });
          return;
        }
        // The channel has its baseline: health stops naming it.
        if (unseeded.delete(channelId)) catchUpAt = now();
      }

      // A live message in a channel whose baseline never landed becomes that baseline, anchored just before itself: the
      // history from before Pivot watched it stays out, and the message is taken instead of waiting behind a baseline
      // that would land past it. false: the write failed, so the channel keeps waiting for its own seed retry.
      async function adoptBaseline(event: DiscordMessageEvent): Promise<boolean> {
        const channelId = event.channelId;
        try {
          await context.cursors.seed(source, discordThreadKey(channelId), justBefore(event.id));
        } catch (error) {
          console.error(`discord messenger: baseline for channel ${channelId} failed:`, error instanceof Error ? error.message : error);
          return false;
        }
        if (unseeded.delete(channelId)) catchUpAt = now();
        return true;
      }

      // Best effort: a failed reaction or an unusable reply target never blocks delivery. Only top-level messages
      // addressed in a Pivot thread or by mention/reply are marked; the reply target follows the same message.
      async function acknowledge(event: DiscordMessageEvent): Promise<void> {
        deps.addressed(event.channelId, event.id);
        try {
          await transport.addReaction(event.channelId, event.id, ACK_EMOJI);
        } catch (error) {
          console.error(`discord messenger: reaction failed for message ${event.id}:`, error instanceof Error ? error.message : error);
        }
      }

      // false: the lookup failed or the core rejected it; the channel is now behind and the caller stops reading it.
      async function ingest(event: DiscordMessageEvent): Promise<boolean> {
        const channelId = event.channelId;
        if (isOwn(event) || event.author.id === open?.botUserId) return true;
        if (!laterThan(event.id, cursor.get(channelId))) return true;
        try {
          if (!(await inScope(channelId))) return true;
          const base = await toTrigger(event);
          const cardReply = await deps.cardReply?.(event);
          const trigger = cardReply === undefined ? base : { ...base, cardReply };
          await receive(trigger);
          if (trigger.addressed) await acknowledge(event);
        } catch (error) {
          console.error(`discord messenger: ingest failed for message ${event.id}:`, error instanceof Error ? error.message : error);
          markBehind(channelId);
          return false;
        }
        cursor.set(channelId, event.id);
        return true;
      }

      async function catchUpChannel(channelId: string, from: string): Promise<void> {
        const scanned = behind.get(channelId);
        behind.delete(channelId);
        const read = historyReader(transport, channelId, () => markBehind(channelId));
        // "" is "from the start of the Thread": a thread's id is its start message id; the channel starts at 0.
        const start = from !== "" ? from : isTop(channelId) ? "0" : channelId;
        const after = scanned !== undefined && laterThan(scanned, start) ? scanned : start;
        const progress = await readPagesAfter(read, after, maxPerThread, async (message) => active && (await ingest(message)));
        if (progress.capped && active) markBehind(channelId);
        if (behind.has(channelId)) behind.set(channelId, progress.after);
      }

      // Every listed Thread, or only `only` (a retry). A channel with no listed cursor resumes from what this object
      // delivered, else from its start. A channel still waiting for its baseline is skipped: its seed retry owns it.
      async function catchUp(only?: string): Promise<void> {
        const listed = await context.cursors.list(source, only === undefined ? watched : [discordThreadKey(only)]);
        const targets = new Map<string, string>();
        for (const c of listed) if (c.threadKey.startsWith(KEY_PREFIX)) targets.set(channelOf(c.threadKey), c.after);
        if (only !== undefined) {
          if (!unseeded.has(only)) await catchUpChannel(only, targets.get(only) ?? cursor.get(only) ?? "");
        } else {
          for (const top of topChannels) if (!targets.has(top)) targets.set(top, cursor.get(top) ?? "");
          for (const [channelId, after] of targets) {
            if (!active) return;
            if (unseeded.has(channelId)) continue;
            await catchUpChannel(channelId, after);
          }
        }
        catchUpAt = now();
      }

      open = await transport.connect({
        message(event) {
          if (!active) return Promise.resolve();
          if (isOwn(event) || event.author.id === open?.botUserId) return Promise.resolve(deps.posted(event));
          return enqueue(async () => {
            if (behind.has(event.channelId)) return;
            if (unseeded.has(event.channelId) && !(await adoptBaseline(event))) return;
            await ingest(event);
          });
        },
        connection(state, detail) {
          connection = { state, ...(detail !== undefined ? { detail } : {}), at: now() };
          if (!started || !active) return;
          if (state !== "connected") {
            dropped = true;
          } else if (dropped) {
            dropped = false;
            void enqueue(() => catchUp());
          }
        },
      });
      if (deps.expectedBotId !== undefined && open.botUserId !== deps.expectedBotId) {
        active = false;
        await open.close();
        throw new Error(`discord messenger: the token agent-messenger holds for bot ${deps.expectedBotId} belongs to a different bot`);
      }
      deps.connected(open.botUserId);
      started = true;
      // First start of each watched channel: seed it at its newest message so older history is not ingested (CP-D4);
      // a channel added later is seeded the same way, and one whose read failed is retried without holding up the
      // others. start resolves after the catch-up, so what was posted while Pivot was down arrives before anything live.
      await enqueue(async () => {
        const listed = await context.cursors.list(source, watched);
        for (const top of topChannels) {
          if (listed.some((c) => c.threadKey === discordThreadKey(top))) {
            // A stored cursor is a baseline, whoever wrote it: never keep a channel waiting past one.
            if (unseeded.delete(top)) catchUpAt = now();
            continue;
          }
          await seed(top);
        }
        await catchUp();
      });
      return {
        async stop() {
          if (!active) return;
          active = false;
          await open?.close();
        },
      };
    },

    health(): readonly HealthEntry[] {
      const status: HealthStatus =
        connection.state === "connected" ? "ok" : connection.state === "error" ? "degraded" : "down";
      // Both ways a channel can still owe messages: a Thread behind its cursor, and a channel whose baseline never
      // landed, which no catch-up can read until it has one.
      const pending = [
        behind.size === 0 ? undefined : `${behind.size} thread(s) behind`,
        unseeded.size === 0 ? undefined : `not seeded: ${[...unseeded].join(", ")}`,
      ].filter((line): line is string => line !== undefined);
      return [
        {
          key: "connection",
          status,
          ...(connection.detail !== undefined ? { detail: connection.detail } : { detail: connection.state }),
          updatedAt: connection.at,
        },
        {
          key: "catch-up",
          status: pending.length === 0 ? "ok" : "degraded",
          detail: pending.length === 0 ? "caught up" : pending.join("; "),
          updatedAt: catchUpAt,
        },
      ];
    },

    async whenIdle() {
      for (;;) {
        const q = queue;
        await q;
        if (retries.size > 0) await Promise.all([...retries]);
        else if (q === queue) return;
      }
    },
  };
}
