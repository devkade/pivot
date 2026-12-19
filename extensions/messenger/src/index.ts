import {
  definePivotExtension,
  definePivotExtensionDefinition,
  entryId,
  type AgentAPI,
  type ChannelAPI,
  type CardReply,
  type ChannelPost,
  type CheckResult,
  type HealthEntry,
  type ExtensionStore,
  type HostServices,
  type ThreadKey,
  type Trigger,
  type TriggerAPI,
} from "@pivot/extension-api";
import { definePivotExtensionFacet } from "@pivot/extension-api/chord";
import { createAgentMessengerTransport } from "./agent-messenger-transport.ts";
import { agentMessengerTokenSource, type BotTokenSource } from "./bot-token.ts";
import { channelOf, discordThreadKey } from "./keys.ts";
import { historyAgent } from "./history.ts";
import { referencesIn } from "./references.ts";
import { isPivotMessage, replyTargetOf } from "./reply.ts";
import { createReceiver } from "./receiver.ts";
import { DISCORD_EPOCH_MS } from "./rest.ts";
import { messengerSettings, type MessengerSettings } from "./settings.ts";
import { renderPlans, type RenderPlans } from "./render-plans.ts";
import { createSender, DISCORD_TEXT_LIMIT } from "./sender.ts";
import { threadNameOf } from "./thread-name.ts";
import type { DiscordMessageEvent, DiscordTransport } from "./transport.ts";

export const EXTENSION_NAME = "@pivot/extension-messenger";
export const DISCORD_EXTENSION_NAME = "discord";

export { DiscordGoneError } from "./transport.ts";
export { discordThreadKey } from "./keys.ts";
export { chunkNonce, DISCORD_CHUNK_LIMIT, DISCORD_TEXT_LIMIT, LOOKUP_SKEW_MS, nonceFor } from "./sender.ts";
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
  readonly viewCatalogs?: HostServices["viewCatalogs"];
  // The entry id this messenger's own Triggers carry as their source (02): identity, not a deployment name.
  readonly entry: string;
  readonly guildId: string;
  // The home channel: Watchdog notices go here, and a first start seeds it.
  readonly channelId: string;
  // The Discord user id of the person allowed to answer numbered question cards directly. Optional: without it a
  // channel owner id reported by Discord can still authorize, else numbered replies remain ordinary messages.
  readonly ownerId?: string;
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
  readonly agent: AgentAPI;
  latestPost(key: ThreadKey): Promise<ChannelPost | null | undefined>;
  // Resolves when every live event, catch-up and scheduled retry so far has been processed. For tests.
  whenIdle(): Promise<void>;
}

const DEFAULT_CONTEXT_LIMIT = 50;
const DEFAULT_MAX_PER_THREAD = 500;
const DEFAULT_RETRY_MS = 5000;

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
  const topChannels = [config.channelId, ...(config.extraChannelIds ?? [])];
  const watched = new Set<string>(topChannels);
  const freeResponse = new Set<string>(config.freeResponseChannelIds ?? []);
  const isTop = (channelId: string): boolean => topChannels.includes(channelId);
  const openedThreads = new Map<string, string>();
  const botMessageIds = new Set<string>();
  // The nonce of each of Pivot's own messages this process posted or saw come in live, by message id. Memory only, like
  // botMessageIds: it tells the in-doubt lookup which Receipt a message with a common text belongs to.
  const postedNonces = new Map<string, string>();
  // The newest message addressed to Pivot per channel: what Pivot's next post there replies to (used once). Memory only; after a
  // restart the first post is a plain message until the next one arrives.
  const replyTarget = new Map<string, string>();
  // The last numbered question card sent per channel (owner, generation and post ids), persisted in the extension store so a
  // restart between the card and the owner's numeric reply still resolves the same card.
  const newestPost = (ids: readonly string[]) => ids.reduce((max, id) => /^\d+$/.test(id) && BigInt(id) > max ? BigInt(id) : max, 0n);
  const cards = new Map<string, { card: CardReply; posts: readonly string[] }>();
  let cardsStore: ExtensionStore | undefined;
  async function loadCards(store: ExtensionStore): Promise<void> {
    cardsStore = store;
    try {
      const saved = await store.read("cards");
      if (saved === undefined) return;
      for (const [channelId, value] of Object.entries(saved)) {
        if (typeof value !== "object" || value === null || Array.isArray(value)) continue;
        const { scope, ticketId, pv, posts } = value as Record<string, unknown>;
        if (typeof pv !== "number" || !Number.isSafeInteger(pv) || pv < 1) continue;
        const card = scope === "main" && ticketId === undefined ? { scope, pv } as const
          : scope === undefined && typeof ticketId === "string" && ticketId ? { ticketId, pv } : undefined;
        if (card) cards.set(channelId, { card, posts: Array.isArray(posts) ? posts.filter(id => typeof id === "string") : [] });
      }
    } catch {
      // A corrupt or unavailable store leaves the card memory empty; numeric replies fall back to ordinary messages.
    }
  }
  async function rememberCard(channelId: string, card: CardReply, posts: readonly string[]): Promise<void> {
    if (newestPost(cards.get(channelId)?.posts ?? []) > newestPost(posts)) return;
    cards.delete(channelId);
    cards.set(channelId, { card, posts });
    while (cards.size > 200) {
      const oldest = cards.keys().next().value;
      if (oldest === undefined) break;
      cards.delete(oldest);
    }
    if (cardsStore === undefined) return;
    try {
      await cardsStore.commit("cards", () => Object.fromEntries([...cards].map(([channel, { card, posts }]) => [channel, { ...card, posts: [...posts] }])));
    } catch {
      // Persisting the card index is best effort; the in-memory card still lets this process answer correctly.
    }
  }
  const ownerCache = new Map<string, string | null>();
  async function ownerOf(channelId: string): Promise<string | undefined> {
    if (config.ownerId !== undefined) return config.ownerId;
    if (ownerCache.has(channelId)) return ownerCache.get(channelId) ?? undefined;
    let found: string | undefined;
    try {
      const info = await transport.getChannel(channelId);
      const parent = info.parentId === undefined ? undefined : await transport.getChannel(info.parentId);
      found = [info.ownerId, parent?.ownerId].find((id): id is string => typeof id === "string" && id !== "" && id !== botUserId);
    } catch {
      return undefined;
    }
    ownerCache.set(channelId, found ?? null);
    return found;
  }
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
    cardReply: async (event) => {
      if (event.author.bot === true) return undefined;
      const owner = await ownerOf(event.channelId);
      if (owner === undefined || event.author.id !== owner) return undefined;
      const current = cards.get(event.channelId);
      if (!current) return undefined;
      // Catch-up can deliver an older number after the next card has already landed.
      if (/^\d+$/.test(event.id) && BigInt(event.id) <= newestPost(current.posts)) return undefined;
      const ref = event.reference;
      if (ref && (ref.forward || (ref.channelId && ref.channelId !== event.channelId) || !ref.messageId || !current.posts.includes(ref.messageId))) return undefined;
      return { ...current.card };
    },
  });

  // The entry's durable store is only handed to `start`, so the plans start in memory and move to the store there.
  let plans: RenderPlans = renderPlans(undefined);
  const sender = createSender({ viewCatalogs: config.viewCatalogs, renderPlans: () => plans, transport, now, nonceWindowMs: config.nonceWindowMs, botUserId: () => botUserId, botMessageIds, postedNonces, replyTarget, rememberCard });

  const extension: DiscordMessenger = {
    name: DISCORD_EXTENSION_NAME,
    agent: historyAgent(source.entry, transport, inScope),
    // What the platform carries, not what a piece is cut to: DISCORD_CHUNK_LIMIT is the messenger's private budget.
    textLimit: DISCORD_TEXT_LIMIT,

    start: async (receive, context) => {
      await loadCards(context.store);
      plans = renderPlans(context.store);
      return receiver.start(receive, context);
    },

    ...sender,

    async latestPost(key) {
      const channelId = channelOf(key);
      const [newest] = await transport.getMessages(channelId, 1);
      if (newest !== undefined) return { order: newest.id, postedAt: newest.timestamp };
      // Empty history may mean missing READ_MESSAGE_HISTORY. Check fresh channel metadata before calling it empty.
      const id = await transport.lastMessageId?.(channelId);
      if (id === undefined || id === null) return id;
      return { order: id, postedAt: Number(BigInt(id) >> 22n) + DISCORD_EPOCH_MS };
    },

    planThread(trigger) {
      const primary = trigger.threadKeys[0];
      return isTop(channelOf(primary)) ? { threadKey: discordThreadKey(trigger.triggerId), open: true } : { threadKey: primary, open: false };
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

function discordMessengerFacet(config: DiscordMessengerConfig) {
  return definePivotExtensionFacet(discordSurfaceOf(createDiscordMessenger(config)), { entryId: config.entry });
}

export default discordMessengerFacet;

interface MessengerDeps {
  readonly makeTransport?: (getToken: () => Promise<string>) => DiscordTransport;
  // Tests point this at a fake store; the default reads agent-messenger's own.
  readonly tokenSource?: BotTokenSource;
}

export function messengerFromSettings(
  settings: MessengerSettings,
  services: Pick<HostServices, "entryId" | "viewCatalogs">,
  deps: MessengerDeps = {},
): DiscordMessenger {
  const tokenSource = deps.tokenSource ?? agentMessengerTokenSource();
  const makeTransport = deps.makeTransport ?? ((getToken: () => Promise<string>) => createAgentMessengerTransport({ getToken }));
  const getToken = () => tokenSource(settings.botId);
  return createDiscordMessenger(
    {
      entry: services.entryId,
      viewCatalogs: services.viewCatalogs,
      guildId: settings.guildId,
      channelId: settings.channelId,
      ...(settings.ownerId === undefined ? {} : { ownerId: settings.ownerId }),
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
  // One transport serves the trigger, channel and Main's read-only history tool.
  create: (settings, services) => {
    const messenger = messengerFromSettings(settings, services);
    return { trigger: messenger, channel: messenger, agent: messenger.agent };
  },
  check: (settings) => checkMessengerSettings(settings),
});
