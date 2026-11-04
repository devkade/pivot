import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { SetupContext, SetupResult } from "@pivot/plugin-sdk";
import { DISCORD_API } from "./rest.ts";
import type { MessengerSettings } from "./settings.ts";

const CREDENTIAL_FILE = [".config", "agent-messenger", "discordbot-credentials.json"] as const;
const TEXT_CHANNEL = 0;

// Messages name files, bot ids and HTTP statuses, never a token.
export class SetupError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SetupError";
  }
}

export interface SetupDeps {
  readonly fetch?: typeof fetch;
}

interface CredentialFile {
  readonly current?: { readonly bot_id?: unknown };
  readonly bots?: Readonly<Record<string, { readonly token?: unknown } | undefined>>;
}

async function readCredentialFile(path: string): Promise<CredentialFile> {
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch {
    throw new SetupError(`agent-messenger credential file ${path} cannot be read; add the bot there first`);
  }
  try {
    const parsed: unknown = JSON.parse(text);
    if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) return parsed as CredentialFile;
  } catch {
    // Falls through: the parser's message can quote the file.
  }
  throw new SetupError(`agent-messenger credential file ${path} is not a JSON object`);
}

function credentialName(username: unknown, botId: string): string {
  const slug = typeof username === "string" ? username.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") : "";
  return `discord-${slug || botId}`;
}

export async function setup(context: SetupContext, deps: SetupDeps = {}): Promise<SetupResult> {
  const doFetch = deps.fetch ?? fetch;
  const path = join(context.homeDir, ...CREDENTIAL_FILE);
  const file = await readCredentialFile(path);
  const bots = file.bots ?? {};
  const botId = context.options.bot ?? (typeof file.current?.bot_id === "string" ? file.current.bot_id : undefined);
  if (botId === undefined || botId === "") {
    throw new SetupError(`no bot selected: pass --bot <id>; ${path} lists ${Object.keys(bots).join(", ") || "no bots"}`);
  }
  const token = bots[botId]?.token;
  if (typeof token !== "string" || token === "") throw new SetupError(`${path} has no token for bot ${botId}`);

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

  const name = context.options.credential ?? credentialName(me.username, botId);
  const settings: MessengerSettings = { botId, guildId, channelId, credential: name };
  return { credential: { name, value: token }, settings };
}
