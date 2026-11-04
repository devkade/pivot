import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { discordMessengerFacet, DISCORD_PLUGIN_NAME } from "@pivot/plugin-messenger";
import { durableExecutorFacet, PLUGIN_NAME as EXECUTOR_PLUGIN_NAME } from "@pivot/plugin-executor-durable";
import { createWatchdog, type WatchdogEvent } from "@pivot/plugin-watchdog";
import { systemClock } from "@pivot/plugin-sdk";
import { startPivotHost } from "./assemble.ts";
import { loadAuth, tokenGetter } from "./auth.ts";
import { loadOpencodexModels } from "./models.ts";
import { AGENT_DIR, BOT_DIR, STORAGE_PATH } from "./paths.ts";
import { openTelemetry } from "./telemetry.ts";

const log = (line: string): void => console.log(`${new Date().toISOString()} ${line}`);
const logError = (line: string): void => console.error(`${new Date().toISOString()} ${line}`);

const READ_FAILURE_LOG_INTERVAL_MS = 300_000;
let lastReadFailureLogAt = Number.NEGATIVE_INFINITY;
function logWatchdogEvent(event: WatchdogEvent): void {
  switch (event.type) {
    case "raised":
      log(`pivot: watchdog raised ${event.id}`);
      return;
    case "read-failed": {
      const now = Date.now();
      if (now - lastReadFailureLogAt < READ_FAILURE_LOG_INTERVAL_MS) return;
      lastReadFailureLogAt = now;
      logError(`pivot: watchdog read failed (${event.error instanceof Error ? event.error.name : "non-Error value"})`);
      return;
    }
    case "receive-failed":
      logError(`pivot: watchdog receive failed for ${event.id} (${event.phase})`);
      return;
    case "skipped-unknown-thread":
      log(`pivot: watchdog skipped ${event.id}: unknown thread ${event.threadKey}`);
      return;
    case "skipped-no-notify-thread":
      log(`pivot: watchdog skipped ${event.id}: no notify thread`);
      return;
    default:
      return;
  }
}

function exitOnUncaught(kind: string, error: unknown): void {
  logError(`pivot: ${kind} (${error instanceof Error ? error.name : "non-Error value"}); exiting`);
  process.exit(1);
}
process.on("uncaughtException", (error) => exitOnUncaught("uncaught exception", error));
process.on("unhandledRejection", (reason) => exitOnUncaught("unhandled rejection", reason));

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
  watchdogs: [
    (reader) =>
      createWatchdog({ reader, clock: systemClock, config: { instance: "pivot", notifyThread: `discord:${CHANNEL_ID}` }, onEvent: logWatchdogEvent }),
  ],
  loop: {
    onOpen: (_running, attempt) => log(`pivot: open (attempt ${attempt})`),
    onFailure: (error, attempt, delayMs) =>
      logError(`pivot: session failed on attempt ${attempt} (${error instanceof Error ? error.name : "error"}); reopening in ${delayMs} ms`),
  },
});

let stopping = false;
async function shutdown(signal: string): Promise<void> {
  if (stopping) return;
  stopping = true;
  log(`pivot: ${signal}, closing`);
  try {
    await host.close();
  } finally {
    await telemetry.close();
  }
}
process.once("SIGINT", () => void shutdown("SIGINT").then(() => process.exit(0)));
process.once("SIGTERM", () => void shutdown("SIGTERM").then(() => process.exit(0)));

try {
  await host.done;
} catch (error) {
  logError(`pivot: giving up: ${error instanceof Error ? error.message : "unknown error"}`);
  process.exitCode = 1;
  await shutdown("failure");
}
