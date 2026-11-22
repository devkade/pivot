import type { ThreadKey } from "@pivot/extension-api";
import { discordThreadKey } from "./keys.ts";

// A message link (https://discord.com/channels/<guild>/<channel>[/<message>]) or a thread mention (<#id>).
const REFERENCE_PATTERN =
  /https?:\/\/(?:[a-z]+\.)?discord(?:app)?\.com\/channels\/([^\s/]+)\/(\d+)(?:\/(\d+))?|<#(\d{15,25})>/g;
export const MAX_REFERENCES = 10;

// Pure: reads only the text. A link to a message in the watched channel also points at the thread started from it
// (a thread has its start message's id); a key the core does not know creates no candidate.
export function referencesIn(text: string, guildId: string, isTop: (channelId: string) => boolean): ThreadKey[] {
  const found: ThreadKey[] = [];
  const add = (id: string) => {
    const key = discordThreadKey(id);
    if (found.length < MAX_REFERENCES && !found.includes(key)) found.push(key);
  };
  for (const match of text.matchAll(REFERENCE_PATTERN)) {
    const [, guild, channel, message, mention] = match;
    if (mention !== undefined) add(mention);
    else if (guild === guildId) {
      add(channel!);
      if (message !== undefined && isTop(channel!)) add(message);
    }
  }
  return found;
}
