#!/usr/bin/env node
// Raw Discord messages of a channel or thread, oldest first, read as the driver bot. Unlike `agent-discordbot message
// list` this keeps author.id, reactions and message_reference, which the proofs need. Never prints a token.
//   node messages.ts <channel-or-thread-id> [limit=100]
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { DiscordBotClient, DiscordBotCredentialManager } from "agent-messenger/discordbot";

const [channel, limitArg] = process.argv.slice(2);
if (!channel) {
  console.error("usage: node messages.ts <channel-or-thread-id> [limit]");
  process.exit(2);
}
const driver = process.env.PIVOT_VERIFY_DRIVER ?? execFileSync("bash", [
  "-c", 'source "$1"; printf "%s" "$DRIVER_BOT"', "verify-pivot", fileURLToPath(new URL("./env.sh", import.meta.url)),
], { encoding: "utf8" });
const creds = await new DiscordBotCredentialManager(process.env.AGENT_MESSENGER_CONFIG_DIR).getCredentials(driver);
if (!creds?.token) {
  console.error(`driver bot ${driver} is not registered in agent-messenger`);
  process.exit(1);
}
const client = await new DiscordBotClient().login({ token: creds.token });
const raw = (await client.getMessages(channel, Math.min(Number(limitArg ?? 100), 100))) as Array<Record<string, any>>;
const out = raw
  .map((m) => ({
    id: m.id,
    channel_id: m.channel_id,
    author: { id: m.author?.id, name: m.author?.username, bot: m.author?.bot === true },
    content: m.content,
    timestamp: m.timestamp,
    reactions: (m.reactions ?? []).map((r: any) => ({ emoji: r.emoji?.name, count: r.count })),
    reply_to: m.message_reference?.message_id,
    thread: m.thread ? { id: m.thread.id, name: m.thread.name, owner_id: m.thread.owner_id } : undefined,
  }))
  .sort((a, b) => (BigInt(a.id) < BigInt(b.id) ? -1 : 1));
console.log(JSON.stringify(out, null, 1));
