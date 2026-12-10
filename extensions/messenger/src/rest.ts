import { PAGE } from "./paging.ts";
import { DiscordGoneError, type DiscordAuthor, type DiscordChannelInfo, type DiscordMessageEvent, type DiscordReference } from "./transport.ts";

export const DISCORD_API = "https://discord.com/api/v10";

const UNKNOWN_CHANNEL = 10003;
export const DISCORD_EPOCH_MS = 1420070400000;

// The smallest snowflake at or after `ms`: an `after` bound that selects messages posted at or after that time.
export function snowflakeAt(ms: number): string {
  return String(BigInt(Math.max(0, Math.floor(ms - DISCORD_EPOCH_MS))) << 22n);
}
const THREAD_ALREADY_CREATED = 160004;
const MESSAGE_REFERENCE_FORWARD = 1;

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

// Discord's top-level `message` is often just "Invalid Form Body": the reason a field was refused is in `errors`, keyed by
// field and nesting `_errors`. The first such message is worth keeping, so a failure says "Must be 2000 or fewer in
// length" instead of nothing a person can act on.
function refusalOf(errors: unknown, depth = 0): string | undefined {
  if (depth > 3 || errors === null || typeof errors !== "object") return undefined;
  const node = errors as { message?: unknown; _errors?: unknown };
  if (typeof node.message === "string" && node.message !== "") return node.message;
  const nested = Array.isArray(node._errors) ? node._errors : Object.values(node);
  for (const child of nested) {
    const found = refusalOf(child, depth + 1);
    if (found !== undefined) return found;
  }
  return undefined;
}

type RawAuthor = { id: string; username?: string; global_name?: string | null; bot?: boolean };

export interface RawMessage {
  id: string;
  channel_id: string;
  author: RawAuthor;
  content: string;
  timestamp: string;
  mentions?: { id: string }[];
  // `type` 1 is a forward; absent or 0 is a reply. The message's own `type` cannot tell: the pinned gateway client
  // overwrites it with the event name.
  message_reference?: { message_id?: string; channel_id?: string; type?: number };
  // The replied-to message, embedded by Discord on a reply: null when the target was deleted.
  referenced_message?: { author?: RawAuthor; content?: string } | null;
  // Discord sends an integer or a string, and only in the create response and the gateway's create event.
  nonce?: string | number | null;
}

function authorFromRaw(raw: RawAuthor): DiscordAuthor {
  const name = raw.global_name ?? raw.username;
  return { id: raw.id, ...(name ? { name } : {}), ...(raw.bot ? { bot: true } : {}) };
}

function referenceFromRaw(raw: RawMessage): DiscordReference | undefined {
  const refId = raw.message_reference?.message_id;
  const refChannel = raw.message_reference?.channel_id;
  const target = raw.referenced_message;
  const refAuthor = target?.author?.id;
  if (refId === undefined && refAuthor === undefined) return undefined;
  const message = target === null ? null : target?.author !== undefined ? { author: authorFromRaw(target.author), content: target.content ?? "" } : undefined;
  return {
    ...(refId !== undefined ? { messageId: refId } : {}),
    ...(refChannel !== undefined ? { channelId: refChannel } : {}),
    ...(refAuthor !== undefined ? { authorId: refAuthor } : {}),
    ...(message !== undefined ? { message } : {}),
    ...(raw.message_reference?.type === MESSAGE_REFERENCE_FORWARD ? { forward: true as const } : {}),
  };
}

function messageStampFromRaw(raw: Pick<RawMessage, "id" | "timestamp">): { id: string; timestamp: number } {
  const timestamp = Date.parse(raw.timestamp);
  if (typeof raw.id !== "string" || !/^\d+$/.test(raw.id) || !Number.isFinite(timestamp)) {
    throw new Error("discord: invalid message id or timestamp");
  }
  return { id: raw.id, timestamp };
}

export function messageEventFromRaw(raw: RawMessage): DiscordMessageEvent {
  const reference = referenceFromRaw(raw);
  return {
    ...messageStampFromRaw(raw),
    channelId: raw.channel_id,
    author: authorFromRaw(raw.author),
    content: raw.content,
    mentions: (raw.mentions ?? []).map((m) => m.id),
    ...(reference !== undefined ? { reference } : {}),
    ...(raw.nonce !== undefined && raw.nonce !== null ? { nonce: String(raw.nonce) } : {}),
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
        const err = (await response.json()) as { code?: number; message?: string; errors?: unknown };
        code = err.code;
        const refusal = refusalOf(err.errors);
        if (err.message) message = refusal !== undefined ? `${err.message}: ${refusal}` : err.message;
        else if (refusal !== undefined) message = refusal;
      } catch {
        // A non-JSON error body still carries the status.
      }
      if (response.status === 404 || code === UNKNOWN_CHANNEL) throw new DiscordGoneError(message);
      throw new DiscordHttpError(response.status, code, message);
    }
    return (response.status === 204 ? undefined : await response.json()) as T;
  }

  return {
    async sendMessage(channelId: string, content: string, nonce: string, replyToMessageId?: string): Promise<{ id: string; timestamp: number }> {
      const posted = await call<Pick<RawMessage, "id" | "timestamp">>("POST", `/channels/${channelId}/messages`, {
        content,
        nonce,
        enforce_nonce: true,
        allowed_mentions: { parse: [] },
        ...(replyToMessageId !== undefined ? { message_reference: { message_id: replyToMessageId, fail_if_not_exists: false } } : {}),
      });
      return messageStampFromRaw(posted);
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

    async getMessages(channelId: string, limit: number, beforeId?: string): Promise<DiscordMessageEvent[]> {
      const capped = Math.max(1, Math.min(PAGE, Math.floor(limit)));
      const raw = await call<RawMessage[]>("GET", `/channels/${channelId}/messages?limit=${capped}${beforeId === undefined ? "" : `&before=${beforeId}`}`);
      return raw.map(messageEventFromRaw);
    },

    async getMessagesAfter(channelId: string, afterId: string, limit: number): Promise<DiscordMessageEvent[]> {
      const capped = Math.max(1, Math.min(PAGE, Math.floor(limit)));
      const raw = await call<RawMessage[]>("GET", `/channels/${channelId}/messages?after=${afterId}&limit=${capped}`);
      // Discord's order for `after` is not relied on.
      return raw
        .map(messageEventFromRaw)
        .sort((a, b) => (BigInt(a.id) < BigInt(b.id) ? -1 : BigInt(a.id) > BigInt(b.id) ? 1 : 0));
    },

    getMessage: async (channelId: string, messageId: string): Promise<DiscordMessageEvent> => messageEventFromRaw(await call<RawMessage>("GET", `/channels/${channelId}/messages/${messageId}`)),

    async lastMessageId(channelId: string): Promise<string | null | undefined> {
      const raw = await call<{ last_message_id?: string | null }>("GET", `/channels/${channelId}`);
      return raw.last_message_id;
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

