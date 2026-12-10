import type { ThreadKey } from "@pivot/extension-api";
import type { SurfaceContractAdapter } from "@pivot/extension-api/testing";
import { createDiscordMessenger, discordThreadKey, type DiscordMessenger, type DiscordMessengerConfig } from "../src/index.ts";
import { DISCORD_EPOCH_MS } from "../src/rest.ts";
import {
  DiscordGoneError,
  type DiscordMessageEvent,
  type DiscordTransport,
  type TransportHandlers,
} from "../src/transport.ts";

export const BOT_ID = "bot-1";
export const CHANNEL_ID = "100";

export function sentEvidence(message: DiscordMessageEvent) {
  return { status: "sent", post: { order: message.id, postedAt: message.timestamp } };
}

interface Channel {
  parentId?: string;
  ownerId?: string;
  messages: DiscordMessageEvent[];
  gone: boolean;
}

export interface FakeTransport extends DiscordTransport {
  readonly handlers: TransportHandlers | undefined;
  readonly sends: { channelId: string; text: string; nonce: string; replyTo?: string }[];
  readonly reactions: { channelId: string; messageId: string; emoji: string }[];
  failReactions(on: boolean): void;
  readonly threadCreates: { channelId: string; messageId: string; name: string }[];
  post(channelId: string, event: Partial<DiscordMessageEvent> & { content: string }): Promise<DiscordMessageEvent>;
  addChannel(id: string, parentId?: string): void;
  deleteChannel(id: string): void;
  messagesIn(channelId: string): readonly DiscordMessageEvent[];
  failNextSend(error: Error): void;
  // The `n`th message posted from now on throws, as a 5xx would: a long text's first piece lands and the second fails.
  failPost(n: number): void;
  failNextHistory(error: Error): void;
  // The next channel lookup of `channelId` throws, as a 5xx or a timeout would.
  failNextChannelLookup(channelId: string, error: Error): void;
  // The next single-message read throws, as a 5xx or a timeout would.
  failNextMessageLookup(error: Error): void;
  readonly messageReads: { channelId: string; messageId: string }[];
  // Events are recorded on the platform but not delivered to the extension (a dropped gateway).
  dropGatewayEvents(on: boolean): void;
  // Discord forgets every nonce (the window passed): a repost with the same nonce posts again.
  expireNonces(): void;
  // The platform clock, which also stamps message ids like snowflakes.
  now(): number;
  advance(ms: number): void;
  readonly historyReads: { channelId: string; afterId: string; limit: number }[];
}

export function createFakeTransport(): FakeTransport {
  const channels = new Map<string, Channel>([[CHANNEL_ID, { messages: [], gone: false }]]);
  const nonces = new Map<string, DiscordMessageEvent>();
  let handlers: TransportHandlers | undefined;
  let seq = 1000;
  let clock = 1_700_000_000_000;
  let nextSendError: Error | undefined;
  let postFailureAt: number | undefined;
  let nextHistoryError: Error | undefined;
  const channelLookupErrors = new Map<string, Error>();
  let nextMessageLookupError: Error | undefined;
  const messageReads: FakeTransport["messageReads"] = [];
  let dropping = false;
  const historyReads: FakeTransport["historyReads"] = [];
  // Snowflake-like: time in the high bits, so `after` bounds from snowflakeAt work on the fake as on Discord.
  const nextId = () => String((BigInt(clock - DISCORD_EPOCH_MS) << 22n) + BigInt(++seq));
  const deliver = async (event: DiscordMessageEvent) => {
    if (!dropping) await handlers?.message(event);
  };
  const sends: FakeTransport["sends"] = [];
  const reactions: FakeTransport["reactions"] = [];
  let reactionsFail = false;
  const threadCreates: FakeTransport["threadCreates"] = [];

  function channel(id: string): Channel {
    const found = channels.get(id);
    if (!found || found.gone) throw new DiscordGoneError(`unknown channel ${id}`);
    return found;
  }

  const fake: FakeTransport = {
    get handlers() {
      return handlers;
    },
    sends,
    reactions,
    failReactions(on) {
      reactionsFail = on;
    },
    threadCreates,

    async addReaction(channelId, messageId, emoji) {
      if (reactionsFail) throw new Error("fake Discord: reaction refused");
      channel(channelId);
      reactions.push({ channelId, messageId, emoji });
    },

    historyReads,

    async connect(h) {
      handlers = h;
      h.connection("connected");
      return {
        botUserId: BOT_ID,
        async close() {
          if (handlers === h) handlers = undefined;
        },
      };
    },

    async sendMessage(channelId, text, nonce, replyToMessageId) {
      if (nextSendError) {
        const error = nextSendError;
        nextSendError = undefined;
        throw error;
      }
      if (postFailureAt !== undefined) {
        postFailureAt -= 1;
        if (postFailureAt <= 0) {
          postFailureAt = undefined;
          throw new Error("fake Discord: send failed");
        }
      }
      const target = channel(channelId);
      sends.push({ channelId, text, nonce, ...(replyToMessageId !== undefined ? { replyTo: replyToMessageId } : {}) });
      const existing = nonces.get(`${channelId}:${nonce}`);
      if (existing) return existing;
      ++clock;
      const event: DiscordMessageEvent = {
        id: nextId(),
        channelId,
        author: { id: BOT_ID, name: "Pivot", bot: true },
        content: text,
        timestamp: clock,
        mentions: [],
      };
      target.messages.push(event);
      nonces.set(`${channelId}:${nonce}`, event);
      // As on Discord: the gateway's create event carries the nonce, a history read of the same message does not.
      await deliver({ ...event, nonce });
      return event;
    },

    async createThreadFromMessage(channelId, messageId, name) {
      // Discord refuses to start a thread from a message that is itself in a thread.
      if (channel(channelId).parentId !== undefined) throw new Error(`fake Discord: cannot start a thread from a message in thread ${channelId}`);
      threadCreates.push({ channelId, messageId, name });
      if (!channels.has(messageId)) channels.set(messageId, { parentId: channelId, ownerId: BOT_ID, messages: [], gone: false });
      return { id: messageId };
    },

    async getMessages(channelId, limit, beforeId) {
      const messages = channel(channelId).messages;
      return (beforeId === undefined ? [...messages] : messages.filter((message) => BigInt(message.id) < BigInt(beforeId))).reverse().slice(0, limit);
    },

    async getMessagesAfter(channelId, afterId, limit) {
      historyReads.push({ channelId, afterId, limit });
      if (nextHistoryError) {
        const error = nextHistoryError;
        nextHistoryError = undefined;
        throw error;
      }
      const after = BigInt(afterId);
      return channel(channelId).messages.filter((m) => BigInt(m.id) > after).slice(0, Math.max(1, Math.min(100, limit)));
    },

    messageReads,

    async getMessage(channelId, messageId) {
      messageReads.push({ channelId, messageId });
      if (nextMessageLookupError) {
        const error = nextMessageLookupError;
        nextMessageLookupError = undefined;
        throw error;
      }
      const found = channel(channelId).messages.find((m) => m.id === messageId);
      if (!found) throw new DiscordGoneError(`unknown message ${messageId}`);
      return found;
    },

    async getChannel(channelId) {
      const lookupError = channelLookupErrors.get(channelId);
      if (lookupError) {
        channelLookupErrors.delete(channelId);
        throw lookupError;
      }
      const c = channel(channelId);
      return {
        id: channelId,
        ...(c.parentId !== undefined ? { parentId: c.parentId } : {}),
        ...(c.ownerId !== undefined ? { ownerId: c.ownerId } : {}),
      };
    },

    async post(channelId, partial) {
      ++clock;
      const event: DiscordMessageEvent = {
        id: nextId(),
        channelId,
        author: { id: "person-1", name: "Person" },
        timestamp: clock,
        mentions: [],
        ...partial,
      };
      channel(channelId).messages.push(event);
      await deliver(event);
      return event;
    },

    addChannel(id, parentId) {
      channels.set(id, { ...(parentId !== undefined ? { parentId } : {}), messages: [], gone: false });
    },

    deleteChannel(id) {
      const c = channels.get(id);
      if (c) c.gone = true;
    },

    messagesIn(channelId) {
      return channels.get(channelId)?.messages ?? [];
    },

    failNextSend(error) {
      nextSendError = error;
    },

    failPost(n) {
      postFailureAt = n;
    },

    failNextHistory(error) {
      nextHistoryError = error;
    },

    failNextChannelLookup(channelId, error) {
      channelLookupErrors.set(channelId, error);
    },

    failNextMessageLookup(error) {
      nextMessageLookupError = error;
    },

    dropGatewayEvents(on) {
      dropping = on;
    },

    expireNonces() {
      nonces.clear();
    },

    now: () => clock,

    advance(ms) {
      clock += ms;
    },
  };
  return fake;
}

export const TEST_CONFIG: DiscordMessengerConfig = {
  entry: "test",
  guildId: "g-1",
  channelId: CHANNEL_ID,
  getToken: async () => "unused",
};

function channelIdOf(key: ThreadKey): string {
  return key.slice("discord:".length);
}

// Retries run on the next turn of the queue instead of a timer; the extension's whenIdle waits for them.
const immediateSchedule = (fn: () => void) => queueMicrotask(fn);

export function testConfig(overrides: Partial<DiscordMessengerConfig> = {}): DiscordMessengerConfig {
  return { ...TEST_CONFIG, catchUp: { schedule: immediateSchedule }, ...overrides };
}

export function adapterOnFakeTransport(): SurfaceContractAdapter & { transport: FakeTransport } {
  const transport = createFakeTransport();
  let extension: DiscordMessenger = createDiscordMessenger(testConfig(), transport);
  return {
    get extension() {
      return extension;
    },
    transport,
    driver: {
      channelThread: () => discordThreadKey(CHANNEL_ID),
      async personPosts(post) {
        const where = post.inThread ? channelIdOf(post.inThread) : CHANNEL_ID;
        await transport.post(where, { content: post.text, mentions: post.addressed ? [BOT_ID] : [] });
      },
      async botPosts(post) {
        const where = post.inThread ? channelIdOf(post.inThread) : CHANNEL_ID;
        await transport.post(where, { content: post.text, author: { id: BOT_ID, name: "Pivot", bot: true } });
      },
      async deleteThread(key) {
        transport.deleteChannel(channelIdOf(key));
      },
      failPost(n) {
        transport.failPost(n);
      },
      async posts(key) {
        return transport.messagesIn(channelIdOf(key)).filter((m) => m.author.id === BOT_ID).map((m) => ({ text: m.content }));
      },
      async setConnection(up) {
        transport.dropGatewayEvents(!up);
        transport.handlers?.connection(up ? "connected" : "disconnected");
      },
      async restart() {
        extension = createDiscordMessenger(testConfig(), transport);
        return extension;
      },
      async settle() {
        await extension.whenIdle();
      },
      referenceText: (key) => `see https://discord.com/channels/${TEST_CONFIG.guildId}/${channelIdOf(key)}`,
      async attachableExamples() {
        return { stream: discordThreadKey(CHANNEL_ID), conversation: discordThreadKey("555") };
      },
    },
  };
}
