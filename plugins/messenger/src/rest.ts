import { DiscordGoneError, type DiscordChannelInfo, type DiscordMessageEvent } from "./transport.ts";

export const DISCORD_API = "https://discord.com/api/v10";

const UNKNOWN_CHANNEL = 10003;
export const DISCORD_EPOCH_MS = 1420070400000;

// The smallest snowflake at or after `ms`: an `after` bound that selects messages posted at or after that time.
export function snowflakeAt(ms: number): string {
  return String(BigInt(Math.max(0, Math.floor(ms - DISCORD_EPOCH_MS))) << 22n);
}
const THREAD_ALREADY_CREATED = 160004;

export interface DiscordRestOptions {
  getToken(): Promise<string>;
  fetch?: typeof fetch;
  baseUrl?: string;
}

export class DiscordHttpError extends Error {
  readonly status: number;
  readonly code: number | undefined;
  constructor(status: number, code: number | undefined, message: string) {
    super(message);
    this.name = "DiscordHttpError";
    this.status = status;
    this.code = code;
  }
}

interface RawMessage {
  id: string;
  channel_id: string;
  author: { id: string; username?: string; global_name?: string | null; bot?: boolean };
  content: string;
  timestamp: string;
  mentions?: { id: string }[];
  message_reference?: { message_id?: string };
  referenced_message?: { author?: { id: string } } | null;
}

export function messageEventFromRaw(raw: RawMessage): DiscordMessageEvent {
  const name = raw.author.global_name ?? raw.author.username;
  const refId = raw.message_reference?.message_id;
  const refAuthor = raw.referenced_message?.author?.id;
  return {
    id: raw.id,
    channelId: raw.channel_id,
    author: { id: raw.author.id, ...(name ? { name } : {}), ...(raw.author.bot ? { bot: true } : {}) },
    content: raw.content,
    timestamp: Date.parse(raw.timestamp),
    mentions: (raw.mentions ?? []).map((m) => m.id),
    ...(refId !== undefined || refAuthor !== undefined
      ? { reference: { ...(refId !== undefined ? { messageId: refId } : {}), ...(refAuthor !== undefined ? { authorId: refAuthor } : {}) } }
      : {}),
  };
}

export function createDiscordRest(options: DiscordRestOptions) {
  const doFetch = options.fetch ?? fetch;
  const base = options.baseUrl ?? DISCORD_API;
  const parents = new Map<string, DiscordChannelInfo>();

  async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
    const headers: Record<string, string> = { Authorization: `Bot ${await options.getToken()}` };
    if (body !== undefined) headers["Content-Type"] = "application/json";
    const response = await doFetch(`${base}${path}`, {
      method,
      headers,
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    if (!response.ok) {
      let code: number | undefined;
      let message = `HTTP ${response.status}`;
      try {
        const err = (await response.json()) as { code?: number; message?: string };
        code = err.code;
        if (err.message) message = err.message;
      } catch {
        // A non-JSON error body still carries the status.
      }
      if (response.status === 404 || code === UNKNOWN_CHANNEL) throw new DiscordGoneError(message);
      throw new DiscordHttpError(response.status, code, message);
    }
    return (response.status === 204 ? undefined : await response.json()) as T;
  }

  return {
    async sendMessage(channelId: string, content: string, nonce: string, replyToMessageId?: string): Promise<{ id: string }> {
      const posted = await call<{ id: string }>("POST", `/channels/${channelId}/messages`, {
        content,
        nonce,
        enforce_nonce: true,
        allowed_mentions: { parse: [] },
        ...(replyToMessageId !== undefined ? { message_reference: { message_id: replyToMessageId, fail_if_not_exists: false } } : {}),
      });
      return { id: posted.id };
    },

    async addReaction(channelId: string, messageId: string, emoji: string): Promise<void> {
      await call<void>("PUT", `/channels/${channelId}/messages/${messageId}/reactions/${encodeURIComponent(emoji)}/@me`);
    },

    async createThreadFromMessage(channelId: string, messageId: string, name: string): Promise<{ id: string }> {
      try {
        const thread = await call<{ id: string }>("POST", `/channels/${channelId}/messages/${messageId}/threads`, {
          name,
          auto_archive_duration: 1440,
        });
        return { id: thread.id };
      } catch (error) {
        // A thread started from a message takes the message's id, so an existing one is found without a lookup.
        if (error instanceof DiscordHttpError && error.code === THREAD_ALREADY_CREATED) return { id: messageId };
        throw error;
      }
    },

    async getMessages(channelId: string, limit: number): Promise<DiscordMessageEvent[]> {
      const capped = Math.max(1, Math.min(100, Math.floor(limit)));
      const raw = await call<RawMessage[]>("GET", `/channels/${channelId}/messages?limit=${capped}`);
      return raw.map(messageEventFromRaw);
    },

    async getMessagesAfter(channelId: string, afterId: string, limit: number): Promise<DiscordMessageEvent[]> {
      const capped = Math.max(1, Math.min(100, Math.floor(limit)));
      const raw = await call<RawMessage[]>("GET", `/channels/${channelId}/messages?after=${afterId}&limit=${capped}`);
      // Discord's order for `after` is not relied on.
      return raw
        .map(messageEventFromRaw)
        .sort((a, b) => (BigInt(a.id) < BigInt(b.id) ? -1 : BigInt(a.id) > BigInt(b.id) ? 1 : 0));
    },

    async getChannel(channelId: string): Promise<DiscordChannelInfo> {
      const cached = parents.get(channelId);
      if (cached) return cached;
      const raw = await call<{ id: string; parent_id?: string | null; owner_id?: string | null }>("GET", `/channels/${channelId}`);
      const info: DiscordChannelInfo = {
        id: raw.id,
        ...(raw.parent_id ? { parentId: raw.parent_id } : {}),
        ...(raw.owner_id ? { ownerId: raw.owner_id } : {}),
      };
      parents.set(channelId, info);
      return info;
    },
  };
}

export type DiscordRest = ReturnType<typeof createDiscordRest>;
