import type { DiscordMessageEvent, DiscordTransport, TransportHandlers } from "@pivot/extension-messenger";
import { DiscordGoneError } from "@pivot/extension-messenger";
import { withTimeout } from "../kit.ts";

// A network-free Discord: channels, threads made from messages, nonce dedupe, and a connection the test can drop.
export const BOT_ID = "bot-e2e";
export const CHANNEL_ID = "100";

export interface FakeDiscord extends DiscordTransport {
  readonly threadCreates: { channelId: string; messageId: string }[];
  post(channelId: string, content: string, options?: { addressed?: boolean }): Promise<DiscordMessageEvent>;
  // Reconnect catch-up: the gateway hands an already-seen message over again.
  replay(event: DiscordMessageEvent): Promise<void>;
  addThread(id: string, parentId: string): void;
  botMessages(channelId: string): readonly DiscordMessageEvent[];
  setConnection(up: boolean): void;
  // Resolves once predicate holds; checked after every bot send.
  waitUntil(predicate: () => boolean, what: string): Promise<void>;
}

export function createFakeDiscord(): FakeDiscord {
  const channels = new Map<string, { parentId?: string; messages: DiscordMessageEvent[] }>([[CHANNEL_ID, { messages: [] }]]);
  const nonces = new Map<string, string>();
  const waiters: { predicate: () => boolean; resolve: () => void }[] = [];
  const threadCreates: FakeDiscord["threadCreates"] = [];
  let handlers: TransportHandlers | undefined;
  let seq = 1000;
  let clock = 1_700_000_000_000;

  const channel = (id: string) => {
    const found = channels.get(id);
    if (!found) throw new DiscordGoneError(`unknown channel ${id}`);
    return found;
  };
  const notify = () => {
    for (const waiter of [...waiters]) {
      if (waiter.predicate()) {
        waiters.splice(waiters.indexOf(waiter), 1);
        waiter.resolve();
      }
    }
  };

  return {
    threadCreates,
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
    async addReaction() {},

    async sendMessage(channelId, text, nonce) {
      const target = channel(channelId);
      const existing = nonces.get(`${channelId}:${nonce}`);
      if (existing) return target.messages.find((message) => message.id === existing)!;
      const event: DiscordMessageEvent = { id: String(++seq), channelId, author: { id: BOT_ID, name: "Pivot", bot: true }, content: text, timestamp: ++clock, mentions: [] };
      target.messages.push(event);
      nonces.set(`${channelId}:${nonce}`, event.id);
      await handlers?.message(event);
      notify();
      return event;
    },
    async createThreadFromMessage(channelId, messageId) {
      // Discord refuses to start a thread from a message that is itself in a thread.
      if (channel(channelId).parentId !== undefined) throw new Error(`fake Discord: cannot start a thread from a message in thread ${channelId}`);
      threadCreates.push({ channelId, messageId });
      if (!channels.has(messageId)) channels.set(messageId, { parentId: channelId, messages: [] });
      return { id: messageId };
    },
    async getMessages(channelId, limit) {
      return [...channel(channelId).messages].reverse().slice(0, limit);
    },
    async getMessagesAfter(channelId, afterId, limit) {
      const after = BigInt(afterId);
      return channel(channelId)
        .messages.filter((m) => BigInt(m.id) > after)
        .slice(0, limit);
    },
    async getMessage(channelId, messageId) {
      const found = channel(channelId).messages.find((m) => m.id === messageId);
      if (!found) throw new DiscordGoneError(`unknown message ${messageId}`);
      return found;
    },
    async getChannel(channelId) {
      const c = channel(channelId);
      return { id: channelId, ...(c.parentId !== undefined ? { parentId: c.parentId } : {}) };
    },
    async lastMessageId(channelId) {
      return channel(channelId).messages.at(-1)?.id ?? null;
    },
    async post(channelId, content, options = {}) {
      const event: DiscordMessageEvent = {
        id: String(++seq),
        channelId,
        author: { id: "person-1", name: "Person" },
        content,
        timestamp: ++clock,
        mentions: options.addressed === false ? [] : [BOT_ID],
      };
      channel(channelId).messages.push(event);
      await handlers?.message(event);
      return event;
    },
    async replay(event) {
      await handlers?.message(event);
    },
    addThread(id, parentId) {
      channels.set(id, { parentId, messages: [] });
    },
    botMessages(channelId) {
      return (channels.get(channelId)?.messages ?? []).filter((m) => m.author.id === BOT_ID);
    },
    setConnection(up) {
      handlers?.connection(up ? "connected" : "disconnected");
    },
    waitUntil(predicate, what) {
      if (predicate()) return Promise.resolve();
      return withTimeout(new Promise<void>((resolve) => waiters.push({ predicate, resolve })), what);
    },
  };
}
