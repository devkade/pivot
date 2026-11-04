import { mkdir } from "node:fs/promises";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { startPivotHost } from "./assemble.ts";
import { loadAuth } from "./auth.ts";
import { composeFromConfig, type Composed } from "./compose.ts";
import { CONFIG_EXIT_CODE, ConfigError, loadPivotConfig, type LoadedConfig } from "./config.ts";
import { loadOpencodexModels } from "./models.ts";
import { AGENT_DIR, BOT_DIR, STORAGE_PATH } from "./paths.ts";
import { openTelemetry } from "./telemetry.ts";

const log = (line: string): void => console.log(`${new Date().toISOString()} ${line}`);
const logError = (line: string): void => console.error(`${new Date().toISOString()} ${line}`);

function exitOnUncaught(kind: string, error: unknown): void {
  logError(`pivot: ${kind} (${error instanceof Error ? error.name : "non-Error value"}); exiting`);
  process.exit(1);
}
process.on("uncaughtException", (error) => exitOnUncaught("uncaught exception", error));
process.on("unhandledRejection", (reason) => exitOnUncaught("unhandled rejection", reason));

function exitOnConfigError(error: unknown): never {
  if (error instanceof ConfigError) {
    logError(`pivot: ${error.message}`);
    process.exit(CONFIG_EXIT_CODE);
  }
  throw error;
}

let config: LoadedConfig;
try {
  config = await loadPivotConfig();
} catch (error) {
  exitOnConfigError(error);
}

await mkdir(BOT_DIR, { recursive: true, mode: 0o700 });
const credentials = await loadAuth();
let composed: Composed;
try {
  composed = composeFromConfig({ config, credentials, agentDir: AGENT_DIR });
} catch (error) {
  exitOnConfigError(error);
}
const models = await loadOpencodexModels();
const telemetry = await openTelemetry();

const host = await startPivotHost({
  openStorage: () => openNodeSqliteStorage(STORAGE_PATH),
  ...models,
  telemetry: telemetry.context,
  plugins: composed.plugins,
  executor: composed.executor,
  messengers: composed.messengers,
  watchdogs: composed.watchdogs,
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
