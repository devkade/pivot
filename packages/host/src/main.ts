import { mkdir, rm, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { createNodePhotonImages } from "@earendil-works/pi-durable/images/node";
import { ReloadNeedsRestart, startPivotHost } from "./assemble.ts";
import { agentBundles, type AgentBundles } from "./agent-entries.ts";
import { composeFromConfig, type Composed } from "./compose.ts";
import { CONFIG_EXIT_CODE, ConfigError, loadPivotConfig, readConfigRoot, type LoadedConfig } from "./config.ts";
import { buildModels, openPiModels, type HostModels } from "./models.ts";
import { loadPromptsFromConfig, type LoadedPrompts } from "./prompts.ts";
import { assertLayoutCurrent } from "./home-layout.ts";
import { lifecycleLine } from "./lifecycle-log.ts";
import { describeFailure } from "./open-loop.ts";
import { AGENT_DIR, BOT_DIR, PID_PATH, paths, SKILLS_DIR, STATE_DIR, STORAGE_PATH } from "./paths.ts";
import { serverIdentityOf } from "./server/identity.ts";
import { formatSkillsForPrompt, loadSkills } from "./skills.ts";
import { extensionModules } from "./extension-modules.ts";
import { reloadLive } from "./reload.ts";
import { openSqliteStorage } from "./storage.ts";
import { isSupervisorMessage, type ChildMessage, type ReloadResult } from "./supervisor-protocol.ts";
import { openTelemetry } from "./telemetry.ts";

// The page structure 11 moved from the deleted console package, served by this server like every other static allowlist.
const STATIC_DIR = fileURLToPath(new URL("./server/static/", import.meta.url));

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
await mkdir(STATE_DIR, { recursive: true, mode: 0o700 });
// migrate.ts reads this to tell whether a host already holds this home open, now that there is no socket to probe.
await writeFile(PID_PATH, String(process.pid));
// A home of the old layout stops here, before anything opens a database: exit 78 and the migration command.
try {
  await assertLayoutCurrent(BOT_DIR);
} catch (error) {
  exitOnConfigError(error);
}
let models: HostModels;
try {
  models = await buildModels(config, await openPiModels());
} catch (error) {
  exitOnConfigError(error);
}
// Built once per process: Photon's WebAssembly for a large image in `read` (`executors.builtin.images`, on by default),
// and the skill section's renderer, which re-reads `executors.builtin.skills` before every Executor request.
let images: Awaited<ReturnType<typeof createNodePhotonImages>> | undefined;
try {
  if (config.builtin?.images !== false) images = await createNodePhotonImages();
} catch (error) {
  logError(`pivot: the image processor could not start (${error instanceof Error ? error.name : "error"}); read passes images through unchanged`);
}
const skills = async (): Promise<string | undefined> =>
  formatSkillsForPrompt((await loadSkills({ agentSkillsDir: SKILLS_DIR, ...(config.builtin?.skills === undefined ? {} : { config: config.builtin.skills }) })).skills);
const compose = (from: LoadedConfig): Composed => composeFromConfig({ config: from, agentDir: AGENT_DIR, skills, ...(images === undefined ? {} : { images }) });
let composed: Composed;
let bundles: AgentBundles;
try {
  composed = compose(config);
  // Refuses a tool, task or prompt-section name two entries both contribute, before anything opens.
  bundles = agentBundles(composed.agents);
} catch (error) {
  exitOnConfigError(error);
}
let prompts: LoadedPrompts;
try {
  prompts = await loadPromptsFromConfig(config, { botDir: BOT_DIR, agentDir: AGENT_DIR });
} catch (error) {
  exitOnConfigError(error);
}
const startedRoot = await readConfigRoot(config.path);
const telemetry = await openTelemetry();

// Under the supervisor (supervisor.ts) this process has an IPC channel: it says when Pivot is open and reloads the
// extension code on request. Run directly, there is no channel and nothing here does anything.
const send = (message: ChildMessage): void => {
  if (process.send && process.connected) process.send(message);
};
const modules = extensionModules();
for (const entry of config.entries) modules.mark(entry.packageName);

const host = await startPivotHost({
  openStorage: () => openSqliteStorage(STORAGE_PATH),
  ...models,
  telemetry: telemetry.context,
  extensions: composed.extensions,
  executors: composed.executors,
  ...(composed.defaultExecutor ? { defaultExecutor: composed.defaultExecutor } : {}),
  builtinExecutor: { ...composed.builtinExecutor, ...(bundles.executor.length === 0 ? {} : { agentExtensions: bundles.executor }) },
  messengers: composed.messengers,
  ...(composed.homeChannel === undefined ? {} : { homeChannel: composed.homeChannel }),
  ...(bundles.main.length === 0 ? {} : { mainExtensions: bundles.main }),
  watchdogs: composed.watchdogs,
  migrateIdentity: composed.identity,
  ...(prompts.main ? { mainPromptSuffix: prompts.main } : {}),
  ...(prompts.executor ? { executorPromptSuffix: prompts.executor } : {}),
  // `server.enabled: false`: no server object, so nothing binds a port at all (structure 01, answer 4b).
  ...(config.server.enabled
    ? {
        server: {
          identity: serverIdentityOf(paths, config.instance),
          door: { kind: "loopback" as const, port: config.server.port ?? 0 },
          webhooks: composed.webhooks,
          staticDir: STATIC_DIR,
          ...(config.server.port === undefined ? {} : { port: config.server.port }),
          ...(config.server.maxStreams === undefined ? {} : { maxStreams: config.server.maxStreams }),
          log,
        },
      }
    : {}),
  ...(config.main.codemode ? { mainCodemode: true, mainCodemodeInlineBudget: config.main.codemodeInlineBudget ?? 0 } : {}),
  timeZone: config.timeZone,
  ...(config.runtime.restartLimit === undefined ? {} : { restartLimit: config.runtime.restartLimit }),
  ...(config.runtime.compaction === undefined ? {} : { compaction: config.runtime.compaction }),
  onEvent: (event) => log(lifecycleLine(event)),
  loop: {
    onOpen: (_running, attempt) => {
      log(`pivot: open (attempt ${attempt})`);
      send({ type: "ready" });
    },
    onFailure: (error, attempt, delayMs) =>
      logError(`pivot: session failed on attempt ${attempt} (${describeFailure(error)}); reopening in ${delayMs} ms`),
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
    await rm(PID_PATH, { force: true });
  }
}
// SIGHUP re-reads the settings file and applies the live part: models, thinking level, executors.maxTurns.
let reloading: Promise<unknown> = Promise.resolve();
process.on("SIGHUP", () => {
  reloading = reloading.then(() =>
    reloadLive({ path: config.path, startedRoot, models: models.models, apply: (live) => host.reconfigure(live), log }),
  );
});
// The extension packages' code again, under the same settings file read anew: the facets swap and the messengers and
// Watchdogs restart on the new objects, while Main and running Tickets keep going.
async function reloadExtensions(): Promise<Pick<ReloadResult, "outcome" | "detail">> {
  modules.bump();
  try {
    const next = await loadPivotConfig();
    for (const entry of next.entries) modules.mark(entry.packageName);
    const set = compose(next);
    await host.reloadExtensions({ extensions: set.extensions, messengers: set.messengers, executors: set.executors, watchdogs: set.watchdogs });
    log(`pivot: extensions reloaded (${set.extensions.map((extension) => extension.name).join(", ") || "none"})`);
    return { outcome: "reloaded" };
  } catch (error) {
    const detail = error instanceof ConfigError || error instanceof ReloadNeedsRestart ? error.message : describeFailure(error);
    const outcome = error instanceof ReloadNeedsRestart ? "restart" : "failed";
    logError(`pivot: extension reload ${outcome === "restart" ? "needs a restart" : "failed, the previous extensions keep running"}: ${detail}`);
    return { outcome, detail };
  }
}
let reloadingExtensions: Promise<unknown> = Promise.resolve();
process.on("message", (message: unknown) => {
  if (!isSupervisorMessage(message)) return;
  reloadingExtensions = reloadingExtensions.then(async () => send({ type: "reload-result", id: message.id, ...(await reloadExtensions()) }));
});
process.once("SIGINT", () => void shutdown("SIGINT").then(() => process.exit(0)));
process.once("SIGTERM", () => void shutdown("SIGTERM").then(() => process.exit(0)));

try {
  await host.done;
} catch (error) {
  logError(`pivot: giving up: ${error instanceof Error ? error.message : "unknown error"}`);
  process.exitCode = 1;
  await shutdown("failure");
}
