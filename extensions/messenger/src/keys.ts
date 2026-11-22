import { threadKey, type ThreadKey } from "@pivot/extension-api";

export const KEY_PREFIX = "discord:";

export function discordThreadKey(channelId: string): ThreadKey {
  return threadKey(`${KEY_PREFIX}${channelId}`);
}

export function channelOf(key: ThreadKey): string {
  if (!key.startsWith(KEY_PREFIX)) throw new TypeError(`not a Discord thread key: ${key}`);
  return key.slice(KEY_PREFIX.length);
}
