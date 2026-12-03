import { createHash } from "node:crypto";
import {
  definePivotExtension,
  definePivotExtensionDefinition,
  entryId,
  type ChannelAPI,
  type ChannelPost,
  type ChannelSendResult,
  type CheckResult,
  type HealthEntry,
  type HostServices,
  type SendAttempt,
  type TextLimit,
  type ThreadKey,
  type Trigger,
  type TriggerAPI,
} from "@pivot/extension-api";
import { splitText } from "@pivot/extension-api";
import { definePivotExtensionFacet } from "@pivot/extension-api/chord";
import { createAgentMessengerTransport } from "./agent-messenger-transport.ts";
import { agentMessengerTokenSource, type BotTokenSource } from "./bot-token.ts";
import { channelOf, discordThreadKey } from "./keys.ts";
import { findOwnChunks } from "./own-chunks.ts";
import { referencesIn } from "./references.ts";
import { isPivotMessage, replyTargetOf } from "./reply.ts";
import { createReceiver } from "./receiver.ts";
import { DISCORD_EPOCH_MS } from "./rest.ts";
import { messengerSettings, type MessengerSettings } from "./settings.ts";
import { threadNameOf } from "./thread-name.ts";
import { DiscordGoneError, type DiscordMessageEvent, type DiscordPostedMessage, type DiscordTransport } from "./transport.ts";

export const EXTENSION_NAME = "@pivot/extension-messenger";
export const DISCORD_EXTENSION_NAME = "discord";

export { DiscordGoneError } from "./transport.ts";
export { discordThreadKey } from "./keys.ts";
export { ACK_EMOJI } from "./receiver.ts";
export { MAX_REFERENCES } from "./references.ts";
export { agentMessengerTokenSource, type BotTokenSource } from "./bot-token.ts";
export { snowflakeAt } from "./rest.ts";
export { messengerSettings, type MessengerSettings } from "./settings.ts";
export { setup, SetupError } from "./setup.ts";
export type {
  ConnectionState,
  DiscordAuthor,
  DiscordChannelInfo,
  DiscordMessageEvent,
  DiscordPostedMessage,
  DiscordReference,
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
    // Messages read per Thread in one catch-up pass at most; a Thread with more left is read again after retryMs.
    // Default 500.
    readonly maxPerThread?: number;
    // Delay before a Thread whose delivery was rejected, or whose catch-up stopped at maxPerThread, is caught up
    // again. Default 5000.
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
  latestPost(key: ThreadKey): Promise<ChannelPost | null | undefined>;
  // Resolves when every live event, catch-up and scheduled retry so far has been processed. For tests.
  whenIdle(): Promise<void>;
}

const DEFAULT_CONTEXT_LIMIT = 50;
const DEFAULT_MAX_PER_THREAD = 500;
const DEFAULT_RETRY_MS = 5000;
const DEFAULT_NONCE_WINDOW_MS = 120_000;
// Discord refuses a message whose content is over 2000 characters (HTTP 400, "Invalid Form Body"). The platform's size
// limit is the messenger's: the core says "send this text to this thread" and hears one answer for the whole text.
// Measured 2026-11-17 against the live API: the 2000 counts Unicode code points, not UTF-16 units or bytes — 2000 emoji
// (4000 UTF-16 units, 8000 bytes) were accepted and 2001 code points refused, for emoji, combining marks, ZWJ sequences
// and Hangul jamo alike. The declared unit is therefore code points.
export const DISCORD_TEXT_LIMIT: TextLimit = { max: 2000, unit: "code-points" };
// What a piece is actually cut to: 100 code points under the platform's limit, so a unit miscount or an off-by-one in a
// platform release never turns a send into a rejected message.
export const DISCORD_CHUNK_LIMIT: TextLimit = { max: DISCORD_TEXT_LIMIT.max - 100, unit: DISCORD_TEXT_LIMIT.unit };
// Clock skew allowed between the core's attempt time and Discord's message time in the in-doubt history lookup.
export const LOOKUP_SKEW_MS = 60_000;

// Discord accepts a nonce of at most 25 characters; the same messageId always yields the same nonce.
export function nonceFor(messageId: string): string {
  return createHash("sha256").update(messageId).digest("hex").slice(0, 25);
}

// The nonce of one chunk of a message. Chunk 0 keeps the whole message's nonce, so a Receipt that was already in doubt
// before a text was ever split still dedupes on exactly the value its earlier attempt posted with.
export function chunkNonce(messageId: string, index: number): string {
  return index === 0 ? nonceFor(messageId) : nonceFor(`${messageId}#${index}`);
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
  // The nonce of each of Pivot's own messages this process posted or saw come in live, by message id. Memory only, like
  // botMessageIds: it tells the in-doubt lookup which Receipt a message with a common text belongs to.
  const postedNonces = new Map<string, string>();
  const sent = new Map<string, Exclude<ChannelSendResult, "gone">>();
  // The newest message addressed to Pivot per channel: what Pivot's next post there replies to (used once). Memory only; after a
  // restart the first post is a plain message until the next one arrives.
  const replyTarget = new Map<string, string>();
  let botUserId: string | undefined;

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
    if (event.reference !== undefined && isPivotMessage(event.reference, botUserId, botMessageIds)) return true;
    const mentionFree = config.requireMention === false || freeResponse.has(event.channelId);
    if (mentionFree && isTop(event.channelId) && event.author.bot !== true) {
      return config.ignoreNoMention === false || event.mentions.length === 0;
    }
    return isPivotThread(event.channelId);
  }

  async function toTrigger(event: DiscordMessageEvent): Promise<Trigger> {
    const replyTo = await replyTargetOf(event, transport, botUserId, botMessageIds);
    return {
      source,
      triggerId: event.id,
      threadKeys: [discordThreadKey(event.channelId)],
      author: { id: event.author.id, ...(event.author.name !== undefined ? { name: event.author.name } : {}) },
      text: event.content,
      receivedAt: event.timestamp,
      addressed: await isAddressed(event),
      ...(replyTo !== undefined ? { replyTo } : {}),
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

  const receiver = createReceiver({
    source,
    transport,
    topChannels,
    maxPerThread,
    retryMs,
    schedule,
    now,
    expectedBotId: config.expectedBotId,
    isOwn,
    inScope,
    toTrigger,
    connected: (id) => {
      botUserId = id;
    },
    addressed: (channelId, messageId) => void replyTarget.set(channelId, messageId),
    posted: (event) => {
      if (event.nonce !== undefined) postedNonces.set(event.id, event.nonce);
    },
  });

  const extension: DiscordMessenger = {
    name: DISCORD_EXTENSION_NAME,
    // What the platform carries, not what a piece is cut to: DISCORD_CHUNK_LIMIT is the messenger's private budget.
    textLimit: DISCORD_TEXT_LIMIT,

    start: (receive, context) => receiver.start(receive, context),

    async send(key, text, messageId, attempt?: SendAttempt) {
      const known = sent.get(messageId);
      if (known !== undefined) return known;
      const channelId = channelOf(key);
      const chunks = splitText(text, DISCORD_CHUNK_LIMIT).map((piece, index) => ({ text: piece, nonce: chunkNonce(messageId, index) }));
      try {
        let newest: DiscordPostedMessage | undefined;
        const earlier = attempt?.earlierAttemptAt;
        // Inside the window each chunk's nonce dedupes a landed chunk; after it, look for our own messages in the thread,
        // chunk by chunk. A failed lookup throws: never post blind.
        const landed =
          earlier !== undefined && now() - earlier > nonceWindowMs
            ? await findOwnChunks({ transport, botUserId, postedNonces }, channelId, chunks, earlier - LOOKUP_SKEW_MS)
            : undefined;
        const replyTo = replyTarget.get(channelId);
        for (const [index, chunk] of chunks.entries()) {
          const match = landed?.get(index);
          let posted: DiscordPostedMessage;
          if (match === undefined) {
            // Only the first chunk replies to the person; the rest are plain messages.
            posted = await transport.sendMessage(channelId, chunk.text, chunk.nonce, index === 0 ? replyTo : undefined);
            postedNonces.set(posted.id, chunk.nonce);
          } else posted = match.message;
          botMessageIds.add(posted.id);
          // A missing middle piece can land after the final piece. Compare Snowflakes, not chunk indexes or times.
          if (match?.nonceVerified !== false && (newest === undefined || BigInt(posted.id) > BigInt(newest.id))) newest = posted;
        }
        if (chunks.length === 0) throw new Error("discord messenger: no message pieces to send");
        // One reply per call: later posts for the same request (progress, notices) are plain messages.
        replyTarget.delete(channelId);
        const result: Exclude<ChannelSendResult, "gone"> = newest?.timestamp === undefined
          ? "sent"
          : { status: "sent", post: { order: newest.id, postedAt: newest.timestamp } };
        sent.set(messageId, result);
        return result;
      } catch (error) {
        if (error instanceof DiscordGoneError) return "gone";
        throw error;
      }
    },

    async latestPost(key) {
      const channelId = channelOf(key);
      const [newest] = await transport.getMessages(channelId, 1);
      if (newest !== undefined) return { order: newest.id, postedAt: newest.timestamp };
      // Empty history may mean missing READ_MESSAGE_HISTORY. Check fresh channel metadata before calling it empty.
      const id = await transport.lastMessageId?.(channelId);
      if (id === undefined || id === null) return id;
      return { order: id, postedAt: Number(BigInt(id) >> 22n) + DISCORD_EPOCH_MS };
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

    references: (trigger) => referencesIn(trigger.text, config.guildId, isTop),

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

    health: () => receiver.health(),
    whenIdle: () => receiver.whenIdle(),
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

// Pivot is used through its console; this messenger keeps working for a deployment that configures it, and gets no new
// features.
export const DEPRECATION =
  "use the console instead; this messenger still works but gets no new features. To run console-only, remove this entry and any Watchdog entry whose notify names it.";

export const pivotExtension = definePivotExtensionDefinition({
  settingsSchema: messengerSettings,
  deprecated: DEPRECATION,
  // TriggerAPI and ChannelAPI are two separate interfaces (issue 04); one client serves both directions, so the
  // same object satisfies both and is returned under both keys.
  create: (settings, services) => {
    const messenger = messengerFromSettings(settings, services);
    return { trigger: messenger, channel: messenger };
  },
  check: (settings) => checkMessengerSettings(settings),
});
