// A Discord that survives a SIGKILL: the whole platform state lives in one JSON file that is rewritten synchronously
// (temp file + rename) on every mutation, so a kill can never lose what the platform already accepted. The test parent can
// load the same file to play a person posting while Pivot is down.
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import type { DiscordMessageEvent, DiscordTransport, TransportHandlers } from "@pivot/extension-messenger";
import { DiscordGoneError } from "@pivot/extension-messenger";

export const BOT_ID = "bot-kill";
export const PERSON_ID = "person-1";
// Messages that existed before Pivot's first start (CP-D4); their author is not the live person.
export const OLD_PERSON_ID = "person-old";
export const CHANNEL_ID = "100";

const DISCORD_EPOCH_MS = 1_420_070_400_000n;

export interface DiscordChannelState {
  parentId?: string;
  ownerId?: string;
  messages: DiscordMessageEvent[];
}

export interface DiscordState {
  seq: number;
  lastTimestamp: number;
  // How long a repeated nonce returns the original message (the platform side of the extension's nonceWindowMs).
  nonceWindowMs: number;
  channels: Record<string, DiscordChannelState>;
  nonces: Record<string, { id: string; at: number }>;
  // Every thread that was actually created (a repeat answers the existing one and adds nothing).
  threadCreates: { channelId: string; messageId: string; threadId: string }[];
}

export interface InitDiscordOptions {
  readonly nonceWindowMs?: number;
  // Person messages that already exist before Pivot's first start.
  readonly history?: readonly string[];
}

// Ids are Discord snowflakes (time in the high bits), because the messenger's in-doubt history lookup compares message
// ids with `snowflakeAt(time)`.
function nextId(state: DiscordState, timestamp: number): string {
  state.seq += 1;
  return String(((BigInt(timestamp) - DISCORD_EPOCH_MS) << 22n) + BigInt(state.seq));
}

function nextTimestamp(state: DiscordState): number {
  state.lastTimestamp = Math.max(Date.now(), state.lastTimestamp + 1);
  return state.lastTimestamp;
}

export function saveDiscordState(path: string, state: DiscordState): void {
  const temp = `${path}.tmp`;
  writeFileSync(temp, JSON.stringify(state));
  renameSync(temp, path);
}

export function loadDiscordState(path: string): DiscordState {
  return JSON.parse(readFileSync(path, "utf8")) as DiscordState;
}

export function initDiscordState(path: string, options: InitDiscordOptions = {}): void {
  const state: DiscordState = {
    seq: 0,
    lastTimestamp: 0,
    nonceWindowMs: options.nonceWindowMs ?? 120_000,
    channels: { [CHANNEL_ID]: { messages: [] } },
    nonces: {},
    threadCreates: [],
  };
  for (const text of options.history ?? []) appendPersonMessage(state, CHANNEL_ID, text, { authorId: OLD_PERSON_ID });
  saveDiscordState(path, state);
}

// Appends a person's message to the state (no delivery). The test parent uses it between two runs.
export function appendPersonMessage(
  state: DiscordState,
  channelId: string,
  content: string,
  options: { readonly addressed?: boolean; readonly authorId?: string } = {},
): DiscordMessageEvent {
  const channel = state.channels[channelId];
  if (!channel) throw new Error(`unknown channel ${channelId}`);
  const timestamp = nextTimestamp(state);
  const event: DiscordMessageEvent = {
    id: nextId(state, timestamp),
    channelId,
    author: { id: options.authorId ?? PERSON_ID, name: "Person" },
    content,
    timestamp,
    mentions: options.addressed === false ? [] : [BOT_ID],
  };
  channel.messages.push(event);
  return event;
}

export function postWhileDown(path: string, channelId: string, content: string, options?: { readonly addressed?: boolean }): DiscordMessageEvent {
  const state = loadDiscordState(path);
  const event = appendPersonMessage(state, channelId, content, options);
  saveDiscordState(path, state);
  return event;
}

export type DiscordCall =
  | { readonly kind: "send"; readonly channelId: string; readonly text: string; readonly nonce: string; readonly result: "posted" | "deduped" }
  | { readonly kind: "history"; readonly channelId: string; readonly afterId: string; readonly limit: number }
  | { readonly kind: "thread"; readonly channelId: string; readonly messageId: string; readonly result: "created" | "existing" };

export interface PersistentDiscord extends DiscordTransport {
  state(): DiscordState;
  post(channelId: string, content: string, options?: { addressed?: boolean }): Promise<DiscordMessageEvent>;
  // true: the gateway goes down; messages posted meanwhile are recorded but not delivered and not replayed.
  dropGateway(on: boolean): void;
  messages(channelId: string): readonly DiscordMessageEvent[];
  botMessages(channelId: string): readonly DiscordMessageEvent[];
}

export interface PersistentDiscordOptions {
  // Called after every mutation and every logged call: the child pokes its quiescence check from here.
  readonly onChange?: () => void;
  readonly onCall?: (call: DiscordCall) => void;
}

export function createPersistentDiscord(path: string, options: PersistentDiscordOptions = {}): PersistentDiscord {
  const state = loadDiscordState(path);
  let handlers: TransportHandlers | undefined;
  let gatewayDown = false;

  const save = (): void => saveDiscordState(path, state);
  const changed = (): void => options.onChange?.();
  const channel = (id: string): DiscordChannelState => {
    const found = state.channels[id];
    if (!found) throw new DiscordGoneError(`unknown channel ${id}`);
    return found;
  };
  const deliver = async (event: DiscordMessageEvent): Promise<void> => {
    if (!gatewayDown) await handlers?.message(event);
  };

  return {
    state: () => state,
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
      const key = `${channelId}:${nonce}`;
      const existing = state.nonces[key];
      if (existing && Date.now() - existing.at < state.nonceWindowMs) {
        options.onCall?.({ kind: "send", channelId, text, nonce, result: "deduped" });
        changed();
        return { id: existing.id };
      }
      const timestamp = nextTimestamp(state);
      const event: DiscordMessageEvent = {
        id: nextId(state, timestamp),
        channelId,
        author: { id: BOT_ID, name: "Pivot", bot: true },
        content: text,
        timestamp,
        mentions: [],
      };
      target.messages.push(event);
      state.nonces[key] = { id: event.id, at: Date.now() };
      save();
      options.onCall?.({ kind: "send", channelId, text, nonce, result: "posted" });
      await deliver(event);
      changed();
      return { id: event.id };
    },
    async createThreadFromMessage(channelId, messageId) {
      // Discord refuses to start a thread from a message that is itself in a thread.
      if (channel(channelId).parentId !== undefined) throw new Error(`fake Discord: cannot start a thread from a message in thread ${channelId}`);
      const existing = state.channels[messageId];
      if (existing) {
        options.onCall?.({ kind: "thread", channelId, messageId, result: "existing" });
        return { id: messageId };
      }
      state.channels[messageId] = { parentId: channelId, ownerId: BOT_ID, messages: [] };
      state.threadCreates.push({ channelId, messageId, threadId: messageId });
      save();
      options.onCall?.({ kind: "thread", channelId, messageId, result: "created" });
      changed();
      return { id: messageId };
    },
    async getMessages(channelId, limit) {
      return [...channel(channelId).messages].reverse().slice(0, limit);
    },
    async getMessagesAfter(channelId, afterId, limit) {
      options.onCall?.({ kind: "history", channelId, afterId, limit });
      const after = BigInt(afterId);
      return channel(channelId)
        .messages.filter((m) => BigInt(m.id) > after)
        .slice(0, limit);
    },
    async getChannel(channelId) {
      const c = channel(channelId);
      return { id: channelId, ...(c.parentId !== undefined ? { parentId: c.parentId } : {}), ...(c.ownerId !== undefined ? { ownerId: c.ownerId } : {}) };
    },
    async post(channelId, content, postOptions = {}) {
      const event = appendPersonMessage(state, channelId, content, postOptions);
      save();
      changed();
      await deliver(event);
      return event;
    },
    dropGateway(on) {
      gatewayDown = on;
      handlers?.connection(on ? "disconnected" : "connected");
    },
    messages: (channelId) => channel(channelId).messages,
    botMessages: (channelId) => channel(channelId).messages.filter((m) => m.author.id === BOT_ID),
  };
}

export type { TransportHandlers };
