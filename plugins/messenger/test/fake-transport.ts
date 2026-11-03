import type { ThreadKey } from "@pivot/plugin-sdk";
import type { MessengerContractAdapter } from "@pivot/plugin-sdk/testing";
import { createDiscordMessenger, discordThreadKey, type DiscordMessengerConfig } from "../src/index.ts";
import {
  DiscordGoneError,
  type DiscordMessageEvent,
  type DiscordTransport,
  type TransportHandlers,
} from "../src/transport.ts";

export const BOT_ID = "bot-1";
export const CHANNEL_ID = "100";

interface Channel {
  parentId?: string;
  messages: DiscordMessageEvent[];
  gone: boolean;
}

export interface FakeTransport extends DiscordTransport {
  readonly handlers: TransportHandlers | undefined;
  readonly sends: { channelId: string; text: string; nonce: string }[];
  readonly threadCreates: { channelId: string; messageId: string; name: string }[];
  post(channelId: string, event: Partial<DiscordMessageEvent> & { content: string }): Promise<DiscordMessageEvent>;
  addChannel(id: string, parentId?: string): void;
  deleteChannel(id: string): void;
  messagesIn(channelId: string): readonly DiscordMessageEvent[];
  failNextSend(error: Error): void;
}

export function createFakeTransport(): FakeTransport {
  const channels = new Map<string, Channel>([[CHANNEL_ID, { messages: [], gone: false }]]);
  const nonces = new Map<string, string>();
  let handlers: TransportHandlers | undefined;
  let seq = 1000;
  let clock = 1_700_000_000_000;
  let nextSendError: Error | undefined;
  const sends: FakeTransport["sends"] = [];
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
    threadCreates,

    async connect(h) {
      handlers = h;
      h.connection("connected");
      return {
        botUserId: BOT_ID,
        async close() {
          handlers = undefined;
        },
      };
    },

    async sendMessage(channelId, text, nonce) {
      if (nextSendError) {
        const error = nextSendError;
        nextSendError = undefined;
        throw error;
      }
      const target = channel(channelId);
      sends.push({ channelId, text, nonce });
      const existing = nonces.get(`${channelId}:${nonce}`);
      if (existing) return { id: existing };
      const event: DiscordMessageEvent = {
        id: String(++seq),
        channelId,
        author: { id: BOT_ID, name: "Pivot", bot: true },
        content: text,
        timestamp: ++clock,
        mentions: [],
      };
      target.messages.push(event);
      nonces.set(`${channelId}:${nonce}`, event.id);
      await handlers?.message(event);
      return { id: event.id };
    },

    async createThreadFromMessage(channelId, messageId, name) {
      channel(channelId);
      threadCreates.push({ channelId, messageId, name });
      if (!channels.has(messageId)) channels.set(messageId, { parentId: channelId, messages: [], gone: false });
      return { id: messageId };
    },

    async getMessages(channelId, limit) {
      return [...channel(channelId).messages].reverse().slice(0, limit);
    },

    async getChannel(channelId) {
      const c = channel(channelId);
      return { id: channelId, ...(c.parentId !== undefined ? { parentId: c.parentId } : {}) };
    },

    async post(channelId, partial) {
      const event: DiscordMessageEvent = {
        id: String(++seq),
        channelId,
        author: { id: "person-1", name: "Person" },
        timestamp: ++clock,
        mentions: [],
        ...partial,
      };
      channel(channelId).messages.push(event);
      await handlers?.message(event);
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
  };
  return fake;
}

export const TEST_CONFIG: DiscordMessengerConfig = {
  instance: "test",
  guildId: "g-1",
  channelId: CHANNEL_ID,
  getToken: async () => "unused",
};

function channelIdOf(key: ThreadKey): string {
  return key.slice("discord:".length);
}

export function adapterOnFakeTransport(): MessengerContractAdapter & { transport: FakeTransport } {
  const transport = createFakeTransport();
  const plugin = createDiscordMessenger(TEST_CONFIG, transport);
  return {
    plugin,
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
      async posts(key) {
        return transport.messagesIn(channelIdOf(key)).filter((m) => m.author.id === BOT_ID).map((m) => ({ text: m.content }));
      },
      async setConnection(up) {
        transport.handlers?.connection(up ? "connected" : "disconnected");
      },
      async settle() {},
    },
  };
}
