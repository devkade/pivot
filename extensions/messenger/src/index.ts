import { createHash } from "node:crypto";
import {
  definePivotExtension,
  definePivotExtensionDefinition,
  entryId,
  threadKey,
  type ChannelAPI,
  type CheckResult,
  type HealthEntry,
  type HostServices,
  type HealthStatus,
  type ExtensionHandle,
  type Receive,
  type SendAttempt,
  type SourceContext,
  type ThreadKey,
  type Trigger,
  type TriggerAPI,
} from "@pivot/extension-api";
import { definePivotExtensionFacet } from "@pivot/extension-api/chord";
import { createAgentMessengerTransport } from "./agent-messenger-transport.ts";
import { agentMessengerTokenSource, type BotTokenSource } from "./bot-token.ts";
import { snowflakeAt } from "./rest.ts";
import { messengerSettings, type MessengerSettings } from "./settings.ts";
import { threadNameOf } from "./thread-name.ts";
import {
  DiscordGoneError,
  type ConnectionState,
  type DiscordMessageEvent,
  type DiscordTransport,
  type TransportConnection,
} from "./transport.ts";

export const EXTENSION_NAME = "@pivot/extension-messenger";
export const DISCORD_EXTENSION_NAME = "discord";

export { DiscordGoneError } from "./transport.ts";
export { agentMessengerTokenSource, type BotTokenSource } from "./bot-token.ts";
export { snowflakeAt } from "./rest.ts";
export { messengerSettings, type MessengerSettings } from "./settings.ts";
export { setup, SetupError } from "./setup.ts";
export type {
  ConnectionState,
  DiscordAuthor,
  DiscordChannelInfo,
  DiscordMessageEvent,
  DiscordTransport,
  TransportConnection,
  TransportHandlers,
} from "./transport.ts";

export interface DiscordMessengerConfig {
  // The entry id this messenger's own Triggers carry as their source (02): identity, not a deployment name.
  readonly entry: string;
  readonly guildId: string;
  // The home channel: Watchdog notices go here, and a first start seeds it.
  readonly channelId: string;
  // More channels watched exactly like the home channel: each top-level message can open a Ticket's thread.
  readonly extraChannelIds?: readonly string[];
  // Watched channels where no mention is needed, whatever `requireMention` says.
  readonly freeResponseChannelIds?: readonly string[];
  // false: a person's message in the watched channel is addressed without a mention or reply. Default true.
  readonly requireMention?: boolean;
  // With requireMention false: a message that @mentions others but not the bot is not addressed. Default true.
  readonly ignoreNoMention?: boolean;
  getToken(): Promise<string>;
  // When set, start fails if the token belongs to another bot.
  readonly expectedBotId?: string;
  readonly catchUp?: {
    // Messages read per Thread in one catch-up (and per in-doubt history lookup) at most. Default 500.
    readonly maxPerThread?: number;
    // Delay before a Thread whose delivery was rejected is caught up again. Default 5000.
    readonly retryMs?: number;
    // Runs `fn` after `ms`; tests inject one so no real timer is needed. Default setTimeout (unref'd).
    readonly schedule?: (fn: () => void, ms: number) => void;
  };
  readonly now?: () => number;
  // How long after an attempt Discord's nonce is trusted to dedupe a repost. Default 120_000 (Discord says "a few minutes").
  readonly nonceWindowMs?: number;
}

// Both halves (issue 04 splits today's fused MessengerExtension): the Discord package returns one object under both
// the `trigger` and `channel` keys of ExtensionAPIs, so it implements both interfaces at once.
export interface DiscordMessenger extends TriggerAPI, ChannelAPI {
  // Narrowed from TriggerAPI/ChannelAPI's optional `name?`/`health?`: this messenger always has both.
  readonly name: string;
  readonly health: () => readonly HealthEntry[];
  // Resolves when every live event, catch-up and scheduled retry so far has been processed. For tests.
  whenIdle(): Promise<void>;
}

const KEY_PREFIX = "discord:";
const DEFAULT_CONTEXT_LIMIT = 50;
const PAGE = 100;
const DEFAULT_MAX_PER_THREAD = 500;
const DEFAULT_RETRY_MS = 5000;
const DEFAULT_NONCE_WINDOW_MS = 120_000;
// Discord refuses a message whose content is over 2000 characters (HTTP 400, "Invalid Form Body"). The platform's size
// limit is the messenger's: the core says "send this text to this thread" and hears one answer for the whole text.
export const DISCORD_TEXT_MAX = 2000;
// Under the limit, and low enough that a chunk never has to be trimmed to fit.
export const CHUNK_MAX_CHARS = 1900;
// Where a line longer than the limit is cut: at the last space, while that keeps at least this share of the chunk.
const CHUNK_MIN_FILL_SHARE = 0.6;
// Put on a message addressed to Pivot as soon as it is taken in, so the sender sees it was seen.
export const ACK_EMOJI = "\u{1F440}";
// Clock skew allowed between the core's attempt time and Discord's message time in the in-doubt history lookup.
export const LOOKUP_SKEW_MS = 60_000;

export function discordThreadKey(channelId: string): ThreadKey {
  return threadKey(`${KEY_PREFIX}${channelId}`);
}

// A message link (https://discord.com/channels/<guild>/<channel>[/<message>]) or a thread mention (<#id>).
const REFERENCE_PATTERN =
  /https?:\/\/(?:[a-z]+\.)?discord(?:app)?\.com\/channels\/([^\s/]+)\/(\d+)(?:\/(\d+))?|<#(\d{15,25})>/g;
export const MAX_REFERENCES = 10;

function channelOf(key: ThreadKey): string {
  if (!key.startsWith(KEY_PREFIX)) throw new TypeError(`not a Discord thread key: ${key}`);
  return key.slice(KEY_PREFIX.length);
}

// Discord accepts a nonce of at most 25 characters; the same messageId always yields the same nonce.
export function nonceFor(messageId: string): string {
  return createHash("sha256").update(messageId).digest("hex").slice(0, 25);
}

// The nonce of one chunk of a message. Chunk 0 keeps the whole message's nonce, so a Receipt that was already in doubt
// before a text was ever split still dedupes on exactly the value its earlier attempt posted with.
export function chunkNonce(messageId: string, index: number): string {
  return index === 0 ? nonceFor(messageId) : nonceFor(`${messageId}#${index}`);
}

// A line longer than the limit still has to go out: cut at the last space when that keeps most of the chunk (so a long
// paragraph breaks between words), else hard at the limit (a URL, a table row, a blob with no space left).
function cutAt(text: string, limit: number): number {
  const space = text.slice(0, limit).lastIndexOf(" ");
  return space + 1 >= Math.floor(limit * CHUNK_MIN_FILL_SHARE) ? space + 1 : limit;
}

/**
 * The pieces one text goes out in, in order, each at most `limit` characters. Lines are the unit: a chunk ends at a line
 * break, and only a single line longer than the limit is cut. Newlines at a chunk's edges are dropped, so a chunk never
 * starts a message with a blank line and its text is exactly what was posted (what the next attempt compares against).
 * Nothing but newlines at the edges is dropped: the text a person reads is the text Main wrote.
 */
export function splitText(text: string, limit: number = CHUNK_MAX_CHARS): string[] {
  if (limit <= 0) throw new RangeError(`splitText: limit ${limit} must be positive`);
  if (text.length <= limit) return [text];
  const chunks: string[] = [];
  let current = "";
  const take = (line: string): void => {
    if (current.length + line.length <= limit) {
      current += line;
      return;
    }
    if (current !== "") {
      chunks.push(current);
      current = "";
    }
    let rest = line;
    while (rest.length > limit) {
      const cut = cutAt(rest, limit);
      chunks.push(rest.slice(0, cut));
      rest = rest.slice(cut);
    }
    current = rest;
  };
  // A line with its own line break, so joining the chunks gives the text back.
  for (const line of text.match(/[^\n]*\n|[^\n]+$/g) ?? []) take(line);
  if (current !== "") chunks.push(current);
  const trimmed = chunks.map((chunk) => chunk.replace(/^\n+|\n+$/g, ""));
  return trimmed.filter((chunk) => chunk !== "");
}

function laterThan(id: string, than: string | undefined): boolean {
  return than === undefined || BigInt(id) > BigInt(than);
}

function defaultSchedule(fn: () => void, ms: number): void {
  setTimeout(fn, ms).unref?.();
}

export function createDiscordMessenger(
  config: DiscordMessengerConfig,
  transport: DiscordTransport = createAgentMessengerTransport({ getToken: () => config.getToken() }),
): DiscordMessenger {
  const source = { entry: entryId(config.entry) };
  const now = config.now ?? Date.now;
  const maxPerThread = config.catchUp?.maxPerThread ?? DEFAULT_MAX_PER_THREAD;
  const retryMs = config.catchUp?.retryMs ?? DEFAULT_RETRY_MS;
  const schedule = config.catchUp?.schedule ?? defaultSchedule;
  const nonceWindowMs = config.nonceWindowMs ?? DEFAULT_NONCE_WINDOW_MS;
  const topChannels = [config.channelId, ...(config.extraChannelIds ?? [])];
  const watched = new Set<string>(topChannels);
  const freeResponse = new Set<string>(config.freeResponseChannelIds ?? []);
  const isTop = (channelId: string): boolean => topChannels.includes(channelId);
  const openedThreads = new Map<string, string>();
  const botMessageIds = new Set<string>();
  const sentIds = new Set<string>();
  // The newest message addressed to Pivot per channel: what Pivot's next post there replies to (used once). Memory only; after a
  // restart the first post is a plain message until the next one arrives.
  const replyTarget = new Map<string, string>();
  let botUserId: string | undefined;
  let connection: { state: ConnectionState; detail?: string; at: number } = {
    state: "disconnected",
    detail: "not started",
    at: now(),
  };
  // High-water mark per channel of what this object delivered: drops a message seen both live and in a catch-up. The
  // persisted truth is the core's cursor (SourceContext.cursors).
  const cursor = new Map<string, string>();
  // Channels whose delivery the core rejected: live events for them are dropped until a catch-up from the cursor
  // delivers in order again (CP-D3).
  const behind = new Set<string>();
  let catchUpAt = now();
  let queue: Promise<void> = Promise.resolve();
  const retries = new Set<Promise<void>>();

  function isOpened(channelId: string): boolean {
    for (const id of openedThreads.values()) if (id === channelId) return true;
    return false;
  }

  // Memory first; after a restart the thread's owner tells (Pivot creates its threads as the bot).
  async function isPivotThread(channelId: string): Promise<boolean> {
    if (isOpened(channelId)) return true;
    if (isTop(channelId) || botUserId === undefined) return false;
    try {
      return (await transport.getChannel(channelId)).ownerId === botUserId;
    } catch {
      return false;
    }
  }

  async function isAddressed(event: DiscordMessageEvent): Promise<boolean> {
    if (botUserId !== undefined && event.mentions.includes(botUserId)) return true;
    const ref = event.reference;
    if (ref?.authorId !== undefined && ref.authorId === botUserId) return true;
    if (ref?.messageId !== undefined && botMessageIds.has(ref.messageId)) return true;
    const mentionFree = config.requireMention === false || freeResponse.has(event.channelId);
    if (mentionFree && isTop(event.channelId) && event.author.bot !== true) {
      return config.ignoreNoMention === false || event.mentions.length === 0;
    }
    return isPivotThread(event.channelId);
  }

  async function toTrigger(event: DiscordMessageEvent): Promise<Trigger> {
    return {
      source,
      triggerId: event.id,
      threadKeys: [discordThreadKey(event.channelId)],
      author: { id: event.author.id, ...(event.author.name !== undefined ? { name: event.author.name } : {}) },
      text: event.content,
      receivedAt: event.timestamp,
      addressed: await isAddressed(event),
      raw: { messageId: event.id, channelId: event.channelId, guildId: config.guildId },
    };
  }

  async function inScope(channelId: string): Promise<boolean> {
    if (watched.has(channelId) || isOpened(channelId)) return true;
    const info = await transport.getChannel(channelId);
    if (info.parentId !== undefined && watched.has(info.parentId)) {
      watched.add(channelId);
      return true;
    }
    return false;
  }

  function isOwn(event: DiscordMessageEvent): boolean {
    return botUserId !== undefined && event.author.id === botUserId;
  }

  // Which chunks of one message already landed: the thread is read once and each of Pivot's messages is matched to the
  // earliest chunk not yet accounted for, so a repeated text pairs with the right index and a chunk whose post failed is
  // never taken for its neighbour.
  async function findOwnChunks(channelId: string, chunks: readonly string[], since: number): Promise<Map<number, string>> {
    if (botUserId === undefined) throw new Error("discord messenger: cannot verify an earlier send before start");
    const landed = new Map<number, string>();
    let from = 0;
    let after = snowflakeAt(since);
    for (let read = 0; read < maxPerThread; ) {
      const limit = Math.min(PAGE, maxPerThread - read);
      const page = await transport.getMessagesAfter(channelId, after, limit);
      for (const message of page) {
        if (message.author.id === botUserId) {
          const index = chunks.findIndex((chunk, at) => at >= from && !landed.has(at) && chunk === message.content);
          if (index >= 0) {
            landed.set(index, message.id);
            from = index + 1;
          }
        }
        after = message.id;
      }
      read += page.length;
      if (page.length < limit) break;
    }
    return landed;
  }

  const extension: DiscordMessenger = {
    name: DISCORD_EXTENSION_NAME,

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

      function markBehind(channelId: string): void {
        if (behind.has(channelId)) return;
        behind.add(channelId);
        catchUpAt = now();
        let done!: () => void;
        const retry = new Promise<void>((resolve) => (done = resolve));
        retries.add(retry);
        schedule(() => {
          void enqueue(() => catchUp(channelId)).finally(() => {
            retries.delete(retry);
            done();
          });
        }, retryMs);
      }

      // Best effort: a failed reaction or an unusable reply target never blocks delivery. Only top-level messages
      // addressed in a Pivot thread or by mention/reply are marked; the reply target follows the same message.
      async function acknowledge(event: DiscordMessageEvent): Promise<void> {
        replyTarget.set(event.channelId, event.id);
        try {
          await transport.addReaction(event.channelId, event.id, ACK_EMOJI);
        } catch (error) {
          console.error(`discord messenger: reaction failed for message ${event.id}:`, error instanceof Error ? error.message : error);
        }
      }

      // false: the core rejected it; the channel is now behind and the caller stops reading it.
      async function ingest(event: DiscordMessageEvent): Promise<boolean> {
        const channelId = event.channelId;
        if (isOwn(event) || event.author.id === open?.botUserId) return true;
        if (!laterThan(event.id, cursor.get(channelId))) return true;
        if (!(await inScope(channelId))) return true;
        try {
          const trigger = await toTrigger(event);
          await receive(trigger);
          if (trigger.addressed) await acknowledge(event);
        } catch (error) {
          console.error(`discord messenger: receive failed for message ${event.id}:`, error instanceof Error ? error.message : error);
          markBehind(channelId);
          return false;
        }
        cursor.set(channelId, event.id);
        return true;
      }

      async function catchUpChannel(channelId: string, from: string): Promise<void> {
        behind.delete(channelId);
        // "" is "from the start of the Thread": a thread's id is its start message id; the channel starts at 0.
        let after = from !== "" ? from : isTop(channelId) ? "0" : channelId;
        for (let read = 0; read < maxPerThread; ) {
          const limit = Math.min(PAGE, maxPerThread - read);
          let page: readonly DiscordMessageEvent[];
          try {
            page = await transport.getMessagesAfter(channelId, after, limit);
          } catch (error) {
            if (error instanceof DiscordGoneError) return;
            console.error(`discord messenger: catch-up failed for channel ${channelId}:`, error instanceof Error ? error.message : error);
            markBehind(channelId);
            return;
          }
          for (const message of page) {
            if (!active) return;
            if (!(await ingest(message))) return;
            after = message.id;
          }
          read += page.length;
          if (page.length < limit) break;
        }
      }

      // Every listed Thread, or only `only` (a retry). A channel with no listed cursor resumes from what this object
      // delivered, else from its start.
      async function catchUp(only?: string): Promise<void> {
        const listed = await context.cursors.list(source);
        const targets = new Map<string, string>();
        for (const c of listed) if (c.threadKey.startsWith(KEY_PREFIX)) targets.set(channelOf(c.threadKey), c.after);
        if (only !== undefined) {
          await catchUpChannel(only, targets.get(only) ?? cursor.get(only) ?? "");
        } else {
          for (const top of topChannels) if (!targets.has(top)) targets.set(top, cursor.get(top) ?? "");
          for (const [channelId, after] of targets) {
            if (!active) return;
            await catchUpChannel(channelId, after);
          }
        }
        catchUpAt = now();
      }

      open = await transport.connect({
        message(event) {
          if (!active || isOwn(event) || event.author.id === open?.botUserId) return Promise.resolve();
          return enqueue(async () => {
            if (behind.has(event.channelId)) return;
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
      if (config.expectedBotId !== undefined && open.botUserId !== config.expectedBotId) {
        active = false;
        await open.close();
        throw new Error(`discord messenger: the token agent-messenger holds for bot ${config.expectedBotId} belongs to a different bot`);
      }
      botUserId = open.botUserId;
      started = true;
      // First start of each watched channel: seed it at its newest message so older history is not ingested (CP-D4);
      // a channel added later is seeded the same way. start resolves after the catch-up, so what was posted while
      // Pivot was down arrives before anything live.
      await enqueue(async () => {
        const listed = await context.cursors.list(source);
        for (const top of topChannels) {
          const channelKey = discordThreadKey(top);
          if (listed.some((c) => c.threadKey === channelKey)) continue;
          const [newest] = await transport.getMessages(top, 1);
          await context.cursors.seed(source, channelKey, newest?.id ?? "0");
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

    async send(key, text, messageId, attempt?: SendAttempt) {
      if (sentIds.has(messageId)) return "sent";
      const channelId = channelOf(key);
      const chunks = splitText(text);
      try {
        const earlier = attempt?.earlierAttemptAt;
        // Inside the window each chunk's nonce dedupes a landed chunk; after it, look for our own messages in the thread,
        // chunk by chunk. A failed lookup throws: never post blind.
        const landed =
          earlier !== undefined && now() - earlier > nonceWindowMs
            ? await findOwnChunks(channelId, chunks, earlier - LOOKUP_SKEW_MS)
            : new Map<number, string>();
        const replyTo = replyTarget.get(channelId);
        for (const [index, chunk] of chunks.entries()) {
          const already = landed.get(index);
          if (already !== undefined) {
            botMessageIds.add(already);
            continue;
          }
          // Only the answer's first chunk is a reply to the person's message; the rest are plain messages after it.
          const posted = await transport.sendMessage(channelId, chunk, chunkNonce(messageId, index), index === 0 ? replyTo : undefined);
          botMessageIds.add(posted.id);
        }
        // One reply per call: later posts for the same request (progress, notices) are plain messages.
        replyTarget.delete(channelId);
      } catch (error) {
        if (error instanceof DiscordGoneError) return "gone";
        throw error;
      }
      sentIds.add(messageId);
      return "sent";
    },

    async openThread(trigger, title) {
      const known = openedThreads.get(trigger.triggerId);
      if (known !== undefined) return discordThreadKey(known);
      const channelId = channelOf(trigger.threadKeys[0]);
      // Only a top-level message in the watched channel gets a new thread. A message already in a thread starts its
      // Ticket there: Discord cannot start a thread from a message inside a thread.
      if (!isTop(channelId)) return trigger.threadKeys[0];
      // The title is the person's own language: it is the name as written, only cut to what Discord accepts (thread-name.ts).
      const name = threadNameOf(title);
      const thread = await transport.createThreadFromMessage(channelId, trigger.triggerId, name);
      openedThreads.set(trigger.triggerId, thread.id);
      return discordThreadKey(thread.id);
    },

    // Pure: reads only the text. A link to a message in the watched channel also points at the thread started from it
    // (a thread has its start message's id); a key the core does not know creates no candidate.
    references(trigger) {
      const found: ThreadKey[] = [];
      const add = (id: string) => {
        const key = discordThreadKey(id);
        if (found.length < MAX_REFERENCES && !found.includes(key)) found.push(key);
      };
      for (const match of trigger.text.matchAll(REFERENCE_PATTERN)) {
        const [, guild, channel, message, mention] = match;
        if (mention !== undefined) add(mention);
        else if (guild === config.guildId) {
          add(channel!);
          if (message !== undefined && isTop(channel!)) add(message);
        }
      }
      return found;
    },

    // The watched channel's top-level stream is not a conversation; its threads are.
    attachable(key) {
      return !isTop(channelOf(key));
    },

    homeThread() {
      return discordThreadKey(config.channelId);
    },

    async context(key, options) {
      const limit = options?.limit ?? DEFAULT_CONTEXT_LIMIT;
      if (limit <= 0) return [];
      const newestFirst = await transport.getMessages(channelOf(key), limit);
      return Promise.all([...newestFirst].reverse().map(toTrigger));
    },

    health(): readonly HealthEntry[] {
      const status: HealthStatus =
        connection.state === "connected" ? "ok" : connection.state === "error" ? "degraded" : "down";
      return [
        {
          key: "connection",
          status,
          ...(connection.detail !== undefined ? { detail: connection.detail } : { detail: connection.state }),
          updatedAt: connection.at,
        },
        {
          key: "catch-up",
          status: behind.size === 0 ? "ok" : "degraded",
          detail: behind.size === 0 ? "caught up" : `${behind.size} thread(s) behind`,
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
  return extension;
}

// The Chord-registrable wrapper around a built DiscordMessenger: one object implements both TriggerAPI and
// ChannelAPI, so the surface facet carries both halves under the one entry id. Exported for the e2e harnesses that
// build a DiscordMessenger directly (instead of through `pivotExtension.create`) and still need to load it as a facet.
export function discordSurfaceOf(messenger: DiscordMessenger) {
  return definePivotExtension({ kind: "surface", name: messenger.name, triggerApi: messenger, channelApi: messenger, health: () => messenger.health() });
}

export function discordMessengerFacet(config: DiscordMessengerConfig) {
  return definePivotExtensionFacet(discordSurfaceOf(createDiscordMessenger(config)), { entryId: config.entry });
}

export default discordMessengerFacet;

export interface MessengerDeps {
  readonly makeTransport?: (getToken: () => Promise<string>) => DiscordTransport;
  // Tests point this at a fake store; the default reads agent-messenger's own.
  readonly tokenSource?: BotTokenSource;
}

export function messengerFromSettings(
  settings: MessengerSettings,
  services: Pick<HostServices, "entryId">,
  deps: MessengerDeps = {},
): DiscordMessenger {
  const tokenSource = deps.tokenSource ?? agentMessengerTokenSource();
  const makeTransport = deps.makeTransport ?? ((getToken: () => Promise<string>) => createAgentMessengerTransport({ getToken }));
  const getToken = () => tokenSource(settings.botId);
  return createDiscordMessenger(
    {
      entry: services.entryId,
      guildId: settings.guildId,
      channelId: settings.channelId,
      ...(settings.extraChannelIds !== undefined ? { extraChannelIds: settings.extraChannelIds } : {}),
      ...(settings.freeResponseChannelIds !== undefined ? { freeResponseChannelIds: settings.freeResponseChannelIds } : {}),
      ...(settings.catchUpMaxPerThread !== undefined ? { catchUp: { maxPerThread: settings.catchUpMaxPerThread } } : {}),
      ...(settings.requireMention !== undefined ? { requireMention: settings.requireMention } : {}),
      ...(settings.ignoreNoMention !== undefined ? { ignoreNoMention: settings.ignoreNoMention } : {}),
      getToken,
      expectedBotId: settings.botId,
    },
    makeTransport(getToken),
  );
}

// Offline: asks agent-messenger's store, through the same reader the runtime uses on every open, whether the bot is registered.
// The token is read and dropped; nothing is sent anywhere.
export async function checkMessengerSettings(settings: MessengerSettings, tokenSource: BotTokenSource = agentMessengerTokenSource()): Promise<readonly CheckResult[]> {
  try {
    await tokenSource(settings.botId);
  } catch {
    return [{ ok: false, message: "settings.botId: the bot is not registered with agent-messenger; register it with: agent-discordbot auth set <token>" }];
  }
  return [{ ok: true, message: "settings.botId: the bot is registered with agent-messenger" }];
}

export const pivotExtension = definePivotExtensionDefinition({
  settingsSchema: messengerSettings,
  // TriggerAPI and ChannelAPI are two separate interfaces (issue 04); one client serves both directions, so the
  // same object satisfies both and is returned under both keys.
  create: (settings, services) => {
    const messenger = messengerFromSettings(settings, services);
    return { trigger: messenger, channel: messenger };
  },
  check: (settings) => checkMessengerSettings(settings),
});
