// Process entry: node packages/host/src/main.ts (root script: npm start).
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { discordMessengerFacet, DISCORD_PLUGIN_NAME } from "@pivot/plugin-messenger";
import { durableExecutorFacet, PLUGIN_NAME as EXECUTOR_PLUGIN_NAME } from "@pivot/plugin-executor-durable";
import { startPivotHost } from "./assemble.ts";
import { loadAuth, tokenGetter } from "./auth.ts";
import { loadOpencodexModels } from "./models.ts";
import { AGENT_DIR, BOT_DIR, STORAGE_PATH } from "./paths.ts";
import { openTelemetry } from "./telemetry.ts";

// Discord server and watched channel (contract section 6); override per deployment.
const GUILD_ID = process.env.PIVOT_DISCORD_GUILD ?? "1459872956611039346";
const CHANNEL_ID = process.env.PIVOT_DISCORD_CHANNEL ?? "1567251965082210424";

await mkdir(BOT_DIR, { recursive: true, mode: 0o700 });
const credentials = await loadAuth();
const models = await loadOpencodexModels();
const telemetry = await openTelemetry();

const host = await startPivotHost({
  openStorage: () => openNodeSqliteStorage(STORAGE_PATH),
  ...models,
  telemetry: telemetry.context,
  plugins: [
    {
      name: "@pivot/plugin-messenger",
      facet: discordMessengerFacet({ instance: "pivot", guildId: GUILD_ID, channelId: CHANNEL_ID, getToken: tokenGetter(credentials) }),
    },
    {
      name: EXECUTOR_PLUGIN_NAME,
      facet: durableExecutorFacet({ workRoot: join(AGENT_DIR, "work"), agentHome: join(AGENT_DIR, "home") }),
    },
  ],
  executor: EXECUTOR_PLUGIN_NAME,
  messengers: [DISCORD_PLUGIN_NAME],
  loop: {
    onOpen: (_running, attempt) => console.log(`pivot: open (attempt ${attempt})`),
    onFailure: (error, attempt, delayMs) =>
      console.error(`pivot: session failed on attempt ${attempt} (${error instanceof Error ? error.name : "error"}); reopening in ${delayMs} ms`),
  },
});

let stopping = false;
async function shutdown(signal: string): Promise<void> {
  if (stopping) return;
  stopping = true;
  console.log(`pivot: ${signal}, closing`);
  try {
    await host.close();
  } finally {
    await telemetry.close();
  }
}
process.once("SIGINT", () => void shutdown("SIGINT"));
process.once("SIGTERM", () => void shutdown("SIGTERM"));

try {
  await host.done;
} catch (error) {
  console.error("pivot: giving up:", error instanceof Error ? error.message : "unknown error");
  process.exitCode = 1;
  await shutdown("failure");
}
