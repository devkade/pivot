import { DiscordBotCredentialManager } from "agent-messenger/discordbot";
import type { SetupContext, SetupResult } from "@pivot/extension-api";
import { DISCORD_API } from "./rest.ts";
import type { MessengerSettings } from "./settings.ts";

const TEXT_CHANNEL = 0;
const REGISTER = "register it with: agent-discordbot auth set <token>";

// Messages name files, bot ids and HTTP statuses, never a token.
export class SetupError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SetupError";
  }
}

export interface SetupDeps {
  readonly fetch?: typeof fetch;
  // agent-messenger's store directory, for tests. The default is agent-messenger's own, the same one the messenger
  // reads at runtime (it honours AGENT_MESSENGER_CONFIG_DIR).
  readonly configDir?: string;
}

// Read through agent-messenger's own API, never by parsing its file, so setup and runtime see the same store.
async function registeredBots(configDir: string | undefined) {
  try {
    return await new DiscordBotCredentialManager(configDir).listAll();
  } catch {
    // The library's error can quote the file, so it is dropped.
    throw new SetupError(`agent-messenger's discordbot credential store cannot be read; fix it or ${REGISTER}`);
  }
}

export async function setup(context: SetupContext, deps: SetupDeps = {}): Promise<SetupResult> {
  const doFetch = deps.fetch ?? fetch;
  const bots = await registeredBots(deps.configDir);
  const botId = context.options.bot ?? bots.find((bot) => bot.is_current)?.bot_id;
  if (botId === undefined || botId === "") {
    throw new SetupError(`no bot selected: pass --bot <id>; agent-messenger lists ${bots.map((bot) => bot.bot_id).join(", ") || "no bots"}`);
  }
  const token = bots.find((bot) => bot.bot_id === botId)?.token;
  if (token === undefined || token === "") throw new SetupError(`agent-messenger has no token for bot ${botId}; ${REGISTER}`);

  async function get<T>(route: string): Promise<T> {
    const response = await doFetch(`${DISCORD_API}${route}`, { headers: { Authorization: `Bot ${token}` } });
    if (!response.ok) throw new SetupError(`Discord answered HTTP ${response.status} for ${route}`);
    return (await response.json()) as T;
  }

  const me = await get<{ id?: unknown; bot?: unknown; username?: unknown }>("/users/@me");
  if (me.bot !== true) throw new SetupError(`the token stored for bot ${botId} is not a bot token`);
  if (me.id !== botId) throw new SetupError(`the token stored for bot ${botId} belongs to a different bot`);

  const guilds = await get<{ id: string; name: string }[]>("/users/@me/guilds");
  if (guilds.length === 0) throw new SetupError(`bot ${botId} is in no server`);
  const guildId = await context.choose(
    "Which server should Pivot work in?",
    guilds.map((guild) => ({ label: `${guild.name} (${guild.id})`, value: guild.id })),
  );
  const channels = (await get<{ id: string; name: string; type: number; position?: number }[]>(`/guilds/${guildId}/channels`))
    .filter((channel) => channel.type === TEXT_CHANNEL)
    .sort((a, b) => (a.position ?? 0) - (b.position ?? 0));
  if (channels.length === 0) throw new SetupError(`server ${guildId} has no text channel the bot can list`);
  const channelId = await context.choose(
    "Which channel should Pivot watch?",
    channels.map((channel) => ({ label: `#${channel.name} (${channel.id})`, value: channel.id })),
  );

  const settings: MessengerSettings = { botId, guildId, channelId };
  return { settings };
}
