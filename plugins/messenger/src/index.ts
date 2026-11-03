import { createHash } from "node:crypto";
import {
  definePivotPlugin,
  threadKey,
  type HealthEntry,
  type HealthStatus,
  type MessengerPlugin,
  type PluginHandle,
  type Receive,
  type ThreadKey,
  type Trigger,
} from "@pivot/plugin-sdk";
import { definePivotPluginFacet } from "@pivot/plugin-sdk/chord";
import { createAgentMessengerTransport } from "./agent-messenger-transport.ts";
import {
  DiscordGoneError,
  type ConnectionState,
  type DiscordMessageEvent,
  type DiscordTransport,
  type TransportConnection,
} from "./transport.ts";

export const PLUGIN_NAME = "@pivot/plugin-messenger";
export const DISCORD_PLUGIN_NAME = "discord";

export { DiscordGoneError } from "./transport.ts";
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
  readonly instance: string;
  readonly guildId: string;
  readonly channelId: string;
  getToken(): Promise<string>;
}

const KEY_PREFIX = "discord:";
const DEFAULT_CONTEXT_LIMIT = 50;
const THREAD_NAME_MAX = 100;

export function discordThreadKey(channelId: string): ThreadKey {
  return threadKey(`${KEY_PREFIX}${channelId}`);
}

function channelOf(key: ThreadKey): string {
  if (!key.startsWith(KEY_PREFIX)) throw new TypeError(`not a Discord thread key: ${key}`);
  return key.slice(KEY_PREFIX.length);
}

// Discord accepts a nonce of at most 25 characters; the same messageId always yields the same nonce.
export function nonceFor(messageId: string): string {
  return createHash("sha256").update(messageId).digest("hex").slice(0, 25);
}

export function createDiscordMessenger(
  config: DiscordMessengerConfig,
  transport: DiscordTransport = createAgentMessengerTransport({ getToken: () => config.getToken() }),
): MessengerPlugin {
  const source = { plugin: DISCORD_PLUGIN_NAME, instance: config.instance };
  const watched = new Set<string>([config.channelId]);
  const openedThreads = new Map<string, string>();
  const botMessageIds = new Set<string>();
  const sentIds = new Set<string>();
  let botUserId: string | undefined;
  let connection: { state: ConnectionState; detail?: string; at: number } = {
    state: "disconnected",
    detail: "not started",
    at: Date.now(),
  };
  // Last acknowledged message id per channel: the place for the S2 catch-up cursor (not persisted in S1a).
  const cursor = new Map<string, string>();

  function isPivotThread(channelId: string): boolean {
    for (const id of openedThreads.values()) if (id === channelId) return true;
    return false;
  }

  function isAddressed(event: DiscordMessageEvent): boolean {
    if (isPivotThread(event.channelId)) return true;
    if (botUserId !== undefined && event.mentions.includes(botUserId)) return true;
    const ref = event.reference;
    if (ref?.authorId !== undefined && ref.authorId === botUserId) return true;
    return ref?.messageId !== undefined && botMessageIds.has(ref.messageId);
  }

  function toTrigger(event: DiscordMessageEvent): Trigger {
    return {
      source,
      triggerId: event.id,
      threadKeys: [discordThreadKey(event.channelId)],
      author: { id: event.author.id, ...(event.author.name !== undefined ? { name: event.author.name } : {}) },
      text: event.content,
      receivedAt: event.timestamp,
      addressed: isAddressed(event),
      raw: { messageId: event.id, channelId: event.channelId, guildId: config.guildId },
    };
  }

  async function inScope(channelId: string): Promise<boolean> {
    if (watched.has(channelId) || isPivotThread(channelId)) return true;
    const info = await transport.getChannel(channelId);
    if (info.parentId !== undefined && watched.has(info.parentId)) {
      watched.add(channelId);
      return true;
    }
    return false;
  }

  const plugin: MessengerPlugin = definePivotPlugin({
    kind: "messenger",
    name: DISCORD_PLUGIN_NAME,

    async start(receive: Receive): Promise<PluginHandle> {
      let active = true;
      let open: TransportConnection | undefined;
      open = await transport.connect({
        async message(event) {
          if (!active) return;
          if (event.author.id === botUserId || event.author.id === open?.botUserId) return;
          try {
            if (!(await inScope(event.channelId))) return;
            await receive(toTrigger(event));
            cursor.set(event.channelId, event.id);
          } catch (error) {
            console.error(`discord messenger: receive failed for message ${event.id}:`, error instanceof Error ? error.message : error);
          }
        },
        connection(state, detail) {
          connection = { state, ...(detail !== undefined ? { detail } : {}), at: Date.now() };
        },
      });
      botUserId = open.botUserId;
      return {
        async stop() {
          if (!active) return;
          active = false;
          await open?.close();
        },
      };
    },

    async send(key, text, messageId) {
      if (sentIds.has(messageId)) return "sent";
      try {
        const posted = await transport.sendMessage(channelOf(key), text, nonceFor(messageId));
        botMessageIds.add(posted.id);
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
      const name = (title.trim() || "Pivot").slice(0, THREAD_NAME_MAX);
      const thread = await transport.createThreadFromMessage(channelId, trigger.triggerId, name);
      openedThreads.set(trigger.triggerId, thread.id);
      return discordThreadKey(thread.id);
    },

    async threadContext(key, options) {
      const limit = options?.limit ?? DEFAULT_CONTEXT_LIMIT;
      if (limit <= 0) return [];
      const newestFirst = await transport.getMessages(channelOf(key), limit);
      return [...newestFirst].reverse().map(toTrigger);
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
      ];
    },
  });
  return plugin;
}

export function discordMessengerFacet(config: DiscordMessengerConfig) {
  return definePivotPluginFacet(createDiscordMessenger(config));
}

export default discordMessengerFacet;
