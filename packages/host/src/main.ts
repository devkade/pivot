import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { fileURLToPath } from "node:url";
import { createNodePiImages } from "@earendil-works/pi-durable/images/pi-images/node";
import { imageLimits } from "@earendil-works/pi-durable/tools";
import { preparePivotHost, ReloadNeedsRestart, ReloadRecoveryFailed, type PivotHost } from "./assemble.ts";
import { agentBundles, bundledViewGrants, type AgentBundles } from "./agent-entries.ts";
import { composeFromConfig, type Composed } from "./compose.ts";
import { CONFIG_EXIT_CODE, loadPivotConfig, type LoadedConfig } from "./config.ts";
import { ConfigError } from "./config-error.ts";
import { buildModels, openPiModels, type HostModels } from "./models.ts";
import { loadPromptsFromConfig, type LoadedPrompts } from "./prompts.ts";
import { gitWorkspaces } from "./workspace.ts";
import { pnpmStoreDirOf } from "./pnpm-store.ts";
import { assertLayoutCurrent } from "./home-layout.ts";
import { lifecycleLine } from "./lifecycle-log.ts";
import { logStamp } from "./log-stamp.ts";
import { describeFailure } from "./open-loop.ts";
import { withWeb } from "./panels/web.ts";
import { notificationSource, updateSource, type PanelSource } from "./panels/contributions.ts";
import { createEntriesPanel } from "./panels/entries-panel.ts";
import { createInputPanel } from "./panels/input-panel.ts";
import { createModelsPanel } from "./panels/models-panel.ts";
import { createSettingsFile } from "./settings-file.ts";
import { AGENT_DIR, BOT_DIR, LOG_DIR, PID_PATH, paths, STATE_DIR, STORAGE_PATH, UPDATE_HOLD_PATH, ticketWorkRoot } from "./paths.ts";
import { claimHome, openSqliteStorage, requireCurrentSchema } from "./storage.ts";
import { probeGeneration } from "./supervisor-handover.ts";
import { beginOpen } from "./update/recovery.ts";
import { serverIdentityOf } from "./server/identity.ts";
import { extensionContract, extensionModules } from "./extension-modules.ts";
import { liveOf, reloadLive } from "./reload.ts";
import { startHotReload, type HotReload } from "./hot-reload.ts";
import { isSupervisorMessage, PROCESS_START_ENV, processStartOf, type ChildMessage, type ReloadResult } from "./supervisor-protocol.ts";
import { canonicalJson, createChangeRecorder, recordProcessOpen } from "./process-telemetry.ts";
import { authorityFromEnv } from "./tailnet.ts";
import { interruptUpdate } from "./update/request.ts";
import { stageRoot } from "./update/journal.ts";
import { busy } from "./update/busy.ts";
import { installedRelease, runningVersion } from "./panels/update-check.ts";
import { createUpdatePanel, holdAt, type UpdateAction } from "./panels/update-apply.ts";
import { availableUpdateId, createReleaseWatch, launchReleaseUpdate, releasePathsOf, releaseResult } from "./panels/update-release.ts";
import { eventCounter } from "./event-metrics.ts";
import { observeStorage, startEventLoopMonitor, type EventLoopMonitor } from "./contention.ts";
import { activateWithRecord, drainWithRecord } from "./drain-record.ts";
import { openTelemetry, type HostTelemetry } from "./telemetry.ts";

// The console page: what `pnpm --filter @pivot/console run build` writes (a checkout builds it; a release carries it).
const STATIC_DIR = fileURLToPath(new URL("../../console/dist/", import.meta.url));
// The tree this process runs from: a checkout the update chip compares with its origin, or an installed release.
const REPO = fileURLToPath(new URL("../../../", import.meta.url));
const log = (line: string): void => console.log(`${logStamp()} ${line}`);
const logError = (line: string): void => console.error(`${logStamp()} ${line}`);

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

let marked = false;
let stopping = false;
let draining: { id: number; controller: AbortController; started: boolean } | undefined;
const start = processStartOf(process.env[PROCESS_START_ENV]);
const standby = start?.cause === "swap";
const canSwap = process.send !== undefined && process.env.PIVOT_SUPERVISOR_PROTOCOL === "1";
if (standby && !canSwap) {
  logError("A separate supervisor restart is required before a child swap");
  process.exit(CONFIG_EXIT_CODE);
}
let activated = !standby;
if (!standby) {
  await mkdir(BOT_DIR, { recursive: true, mode: 0o700 });
  await mkdir(STATE_DIR, { recursive: true, mode: 0o700 });
}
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
// Built once per process: Pi Images for message image intake and large images in `read` (`executors.builtin.images`, on by default),
// and the skill section's renderer, which re-reads `executors.builtin.skills` before every Executor request.
// The pnpm store this tree was installed from is read once too: a shell that runs pnpm is told it rather than resolving
// one from its own HOME (pnpm-store.ts).
let images: Awaited<ReturnType<typeof createNodePiImages>> | undefined;
try {
  if (config.builtin?.images !== false) images = await createNodePiImages();
} catch (error) {
  logError(`pivot: the image processor could not start (${error instanceof Error ? error.name : "error"}); read sends an image only within the model's limits`);
}
const pnpmStoreDir = pnpmStoreDirOf(REPO);
// A command the update runs in the checkout: `pnpm` comes from the person's PATH, which a launchd service narrows, so
// the two usual install places are appended; pnpm is told the store this tree was installed from (pnpm-store.ts), so an
// install never fills a second store under another HOME.
const updatePath = [process.env.PATH, "/opt/homebrew/bin", "/usr/local/bin"].filter((part) => part !== undefined && part !== "").join(":");
const updateEnv: NodeJS.ProcessEnv = { ...process.env, PATH: updatePath, ...(pnpmStoreDir === undefined ? {} : { pnpm_config_store_dir: pnpmStoreDir }) };
const runInCheckout = (command: string, args: readonly string[]): Promise<{ readonly ok: boolean; readonly output: string }> =>
  new Promise((done) => {
    execFile(command, [...args], { cwd: REPO, env: updateEnv, maxBuffer: 16 * 1024 * 1024 }, (error, stdout, stderr) =>
      done({ ok: error === null, output: `${stdout}${stderr}`.trimEnd() }),
    );
  });
const compose = (from: LoadedConfig): Composed =>
  composeFromConfig({
    config: from,
    viewGrants: bundledViewGrants(from.entries),
    status: {
      consolePort: () => from.server.enabled ? publicPort ?? prepared.serverPort : undefined,
      async availableUpdate() {
        const state = await updatePanel?.read();
        return state && availableUpdateId(state);
      },
    },
    agentDir: AGENT_DIR,
    ...(images === undefined ? {} : { images }),
    ...(pnpmStoreDir === undefined ? {} : { pnpmStoreDir }),
  });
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
// The file as the loader read it above, not a second read that could see a later save.
const startedRoot = config.root;
let telemetry: HostTelemetry;
// Event loop delay and SQLite commit contention, recorded while the host runs (#695).
let loopMonitor: EventLoopMonitor | undefined;

// Under the supervisor (supervisor.ts) this process has an IPC channel: it reports what it has prepared and when
// Pivot is open, opens the database when the supervisor says `go`, releases it on `release`, and reloads the
// extension code on request. Run directly, there is no channel: nothing is sent and nothing is waited for.
const supervised = process.send !== undefined;
const send = (message: ChildMessage): void => {
  if (process.send && process.connected) process.send(message);
};
const modules = extensionModules();
for (const entry of config.entries) modules.mark(entry.packageName);
const dependencies = modules.dependencies(REPO);
const contract = extensionContract(config.entries, composed);
let installedConfig = config;
let recoverPrevious = false;
const publicPort = Number(process.env.PIVOT_PUBLIC_PORT) || undefined;
// The supervisor publishes the tailnet (supervisor-cli.ts) and hands this generation the authority it created. With
// one, the door takes a remote request whose Host, login and Origin match it, and the same loopback requests as
// before; without one, loopback alone. Running main.ts directly there is no supervisor and so no tailnet.
const authority = authorityFromEnv();
if (authority === undefined && config.server.tailscale?.enabled === true)
  log("pivot: server.tailscale is on, but the tailnet is published by the supervisor; `pnpm start` serves it, start:direct does not");
// The console's update chip: read-only until a person acts, one fetch an hour for the whole clone, and nothing at all
// when `update.check` is off (no route, so the header is exactly what it was).
// What this process runs is recorded now, from the tree it started in: a later pull moves the files and not this record,
// which is how "the checkout is current but this process runs older code" becomes a restart a person is told about.
// The running Pivot, once it opens: the update panel asks it whether work is in flight before a queued restart runs.
let host: PivotHost | undefined;

// A new process from the supervisor: the same request the page's Extensions panel makes, through the gate a code change
// passes. Without a supervisor nothing listens, and a person restarts Pivot themselves.
function requestSwap(reason: string): boolean {
  if (!canSwap || !process.connected) return false;
  log(`pivot: ${reason}; asking the supervisor for a new process`);
  send({ type: "swap-requested", reason });
  return true;
}

const recovery = process.env.PIVOT_RECOVERY_ROOT;
const running = {
  ...await runningVersion(REPO),
  ...(recovery && { commit: String(JSON.parse(await readFile(join(REPO, "generation.json"), "utf8")).version) }),
};
// A marker an earlier process left belongs to no waiting choice: the next start runs whatever is on disk, and the
// supervisor must be free to apply changes again.
const updateHold = holdAt(UPDATE_HOLD_PATH);
if (config.update.check && !standby) await updateHold.clear();
// A release installation's `main` channel is the published release set; a checkout has no `gh` read to make.
const released = (await installedRelease(REPO)) !== undefined;
const releasePaths = releasePathsOf({ log: join(LOG_DIR, "pivot-update.log"), root: released ? resolve(REPO) : undefined });
if (releasePaths.installDir) updateEnv.PIVOT_INSTALL_DIR = releasePaths.installDir;
const releaseWatch = released ? createReleaseWatch({ run: runInCheckout, launcher: releasePaths.launcher, root: resolve(REPO) }) : undefined;
const checkout = canSwap && !released ? process.env.PIVOT_DEV_CHECKOUT : undefined;
if (checkout && start?.cause === "restart") await interruptUpdate(await stageRoot(UPDATE_HOLD_PATH), "child");
const updatePanel =
  config.update.check
    ? createUpdatePanel({
        root: checkout ?? REPO,
        localOnly: true,
        ...(checkout && { devRoot: await stageRoot(UPDATE_HOLD_PATH) }),
        channel: config.update.channel,
        running,
        run: runInCheckout,
        hold: updateHold,
        ...(canSwap ? { swap: requestSwap } : {}),
        busy: async (mode) => {
          const current = host?.current();
          if (!mode || !checkout || !current) return busy(current?.core);
          const { calls, writes, sources } = await current.pendingWork();
          const counts = { calls, writes, sources };
          const names: Record<string, string> = { calls: "호출", writes: "저장", sources: "전달" };
          return Object.entries(counts).filter(([, n]) => n > 0).map(([key, n]) => `${names[key]} ${n}건`).join(" · ") || undefined;
        },
        ...(releaseWatch === undefined ? {} : { newest: () => releaseWatch.read(), releaseResult: () => releaseResult(STATE_DIR) }),
        ...(released && canSwap && !process.env.PIVOT_HOME && !process.env.PIVOT_CONFIG ? { releaseUpdate: (tag, pin) => launchReleaseUpdate(releasePaths, tag, pin, updateEnv) } : {}),
        log,
      })
    : undefined;

// What the running Pivot resolved from the settings file (the models, the thinking level, the turn limit), for the
// page's Models view: undefined until the first open, then kept equal to what a SIGHUP reload and the page itself apply.
type Live = Parameters<PivotHost["reconfigure"]>[0];

// The one writer of the settings file for both page panels, so an entry change and a model change made together queue
// behind each other instead of each writing back the file it read before the other's change.
const settingsFile = createSettingsFile({ path: config.path, backupDir: join(STATE_DIR, "backups") });
let effective: Live | undefined;

const entries = createEntriesPanel({
  settings: settingsFile,
  compose: (snapshot) => isDeepStrictEqual(snapshot.root, config.root) ? composed : compose(snapshot),
  validate: async (path) => void agentBundles(compose(await loadPivotConfig({ path })).agents),
  apply: (reason) => {
    if (!canSwap) return "restart";
    log(`pivot: ${reason}; asking the supervisor for a new process`);
    send({ type: "swap-requested", reason });
    return "swapping";
  },
});
const sources: PanelSource[] = [];
if (composed.views.has("notifications") && entries.settings) sources.push(notificationSource("notifications", entries.settings));
if (composed.views.has("update") && updatePanel) sources.push(updateSource("update", () => updatePanel.read(), action => updatePanel.act(action)));

const prepared = await preparePivotHost({
  views: composed.views,
  panels: { sources, directory: join(STATE_DIR, "panel-requests") },
  openStorage: () => openSqliteStorage(STORAGE_PATH).then((storage) => observeStorage(storage, telemetry.context)),
  ...models,
  // `models.cacheKeeper`: prompt cache warming (#545), off unless the settings file turns it on.
  cacheKeeper: config.models.cacheKeeper === true,
  ...(images && { executorImages: images }),
  get telemetry() { return telemetry.context; },
  extensions: composed.extensions,
  executors: composed.executors,
  ...(composed.defaultExecutor ? { defaultExecutor: composed.defaultExecutor } : {}),
  builtinExecutor: { ...composed.builtinExecutor, ...(bundles.executor.length === 0 ? {} : { agentExtensions: bundles.executor }) },
  messengers: composed.messengers,
  ...(bundles.main.length === 0 ? {} : { mainExtensions: bundles.main }),
  watchdogs: composed.watchdogs,
  migrateIdentity: composed.identity,
  ...(prompts.main ? { mainPromptSuffix: prompts.main } : {}),
  ...(prompts.executor ? { executorPromptSuffix: prompts.executor } : {}),
  workspaces: gitWorkspaces({ agentDir: AGENT_DIR }),
  // A Ticket's done-when check runs with the same pnpm store the Executor's shells are told about (pnpm-store.ts), so a check
  // in a worktree never rebuilds node_modules into a second store.
  ...(pnpmStoreDir === undefined ? {} : { pnpmStoreDir }),
  // `server.enabled: false`: no server object, so nothing binds a port at all (structure 01, answer 4b).
  ...(config.server.enabled
    ? {
        server: {
          identity: serverIdentityOf(paths, config.instance),
          ...(images === undefined ? {} : { images }),
          imageLimits: () => {
            const mainRef = effective?.mainModel ?? models.mainModel;
            const executorRef = effective?.executorModel ?? models.executorModel;
            const main = imageLimits(models.models.getModel(mainRef.provider, mainRef.modelId));
            const executor = imageLimits(models.models.getModel(executorRef.provider, executorRef.modelId));
            return { maxWidth: Math.min(main.maxWidth, executor.maxWidth), maxHeight: Math.min(main.maxHeight, executor.maxHeight), maxBytes: Math.min(main.maxBytes, executor.maxBytes) };
          },
          // What a person's Host header must name: the public port. Under the supervisor that port is the proxy's
          // (PIVOT_PUBLIC_PORT) and this process binds a loopback port of its own that only the proxy connects to.
          ...(start && { generation: start.generation }),
          accepting: () => marked && activated && !draining && !recoverPrevious && !stopping,
          door: authority === undefined ? { kind: "loopback" as const, port: publicPort ?? config.server.port ?? 0 } : { kind: "tailnet" as const, ...authority },
          access: () => (authority === undefined ? { state: "off" } : { state: "ready", url: `https://${authority.dns}:${authority.port}`, allow: authority.allow }),
          ...(updatePanel === undefined ? {} : { update: (id?: string) => updatePanel.read(id), updateAction: (action: UpdateAction) => updatePanel.act(action) }),
          webhooks: composed.webhooks,
          // The server binds during preparation. Resolve the usage panel only when a request arrives after handover.
          usage: { host: () => telemetry.usage.host(), models: (days) => telemetry.usage.models(days) },
          staticDir: STATIC_DIR,
          ticketFileRoot: ticketWorkRoot(AGENT_DIR),
          // The page's Extensions panel edits this settings file. A change is checked the way this boot checked the
          // file (load, compose, the agent bundles) and applies through a new process: the supervisor's swap, or the
          // next start when no supervisor runs this one.
          entries: withWeb(entries, STATIC_DIR, config.entries, composed.views),
          // The page's Models view: Main's model and the Executor's, written into this same settings file so the next
          // start applies the person's choice instead of the value the file held before. A change is checked the way a
          // boot and `check-config` check it, and applied at once through the reconfigure a reload uses.
          roles: createModelsPanel({
            settings: settingsFile,
            validate: async (path) => void (await buildModels(await loadPivotConfig({ path }), models.models)),
            apply: applyPageSettings,
            effective: () => effective,
          }),
          // The page's Input view: how a person's own message reaches a turn that is already going, in this same settings
          // file. The core reads it at each admission, so the next message follows it without a restart.
          input: createInputPanel({
            settings: settingsFile,
            validate: async (path) => void (await buildModels(await loadPivotConfig({ path }), models.models)),
            apply: applyPageSettings,
            effective: () => effective,
          }),
          ...(supervised || config.server.port === undefined ? {} : { port: config.server.port }),
          ...(config.server.maxStreams === undefined ? {} : { maxStreams: config.server.maxStreams }),
          log,
        },
      }
    : {}),
  ...(config.main.codemode ? { mainCodemode: true, mainCodemodeInlineBudget: config.main.codemodeInlineBudget ?? 0 } : {}),
  mainLoopRounds: config.main.loopRounds,
  timeZone: config.timeZone,
  ...(config.reportLanguage === undefined ? {} : { reportLanguage: config.reportLanguage }),
  inputMode: config.input.mode,
  ...(config.telemetry.profile === undefined ? {} : { observationProfile: config.telemetry.profile }),
  ...(config.runtime.restartLimit === undefined ? {} : { restartLimit: config.runtime.restartLimit }),
  ...(config.runtime.compaction === undefined ? {} : { compaction: config.runtime.compaction }),
  onEvent: (event) => {
    log(lifecycleLine(event));
    countEvent(event);
  },
  loop: {
    onOpen: (_running, attempt) => {
      if (!resume) log(`pivot: open (attempt ${attempt})`);
    },
    onFailure: (error, attempt, delayMs) => {
      if (!activated || draining) throw new Error("session failed during handover", { cause: error });
      logError(`pivot: session failed on attempt ${attempt} (${describeFailure(error)}); reopening in ${delayMs} ms`);
    },
  },
});

const listenPort = prepared.serverPort ?? null;
log(`pivot: prepared (${listenPort === null ? "no server" : `serving on 127.0.0.1:${listenPort}`})`);
if (listenPort !== null && !existsSync(join(STATIC_DIR, "index.html"))) logError("pivot: the console page is not built (packages/console/dist/index.html is missing); run `pnpm run build:console`");
send({ type: "prepared", listenPort, generation: start?.generation ?? 0, version: running.commit ?? running.version ?? "" });

let releaseHome: (() => void) | undefined;
let hotReload: HotReload | undefined;
async function releasePidFile(): Promise<void> {
  if (!marked) return;
  const holder = await readFile(PID_PATH, "utf8");
  if (holder !== String(process.pid)) throw new Error("host PID changed during release");
  await rm(PID_PATH);
}
// The next generation may snapshot both databases as soon as it receives `released`.
async function shutdown(signal: string, onReleased?: () => void): Promise<void> {
  if (stopping) return;
  stopping = true;
  log(`pivot: ${signal}, closing`);
  await updatePanel?.close();
  await hotReload?.close(onReleased ? "exiting" : undefined);
  try {
    await (host === undefined ? prepared.close() : host.close());
  } finally {
    loopMonitor?.stop();
    await telemetry?.close();
    await releasePidFile();
    releaseHome?.();
  }
  onReleased?.();
}
// SIGHUP re-reads the settings file and applies the live part: models, thinking level, executors.maxTurns. The file
// watcher (hot-reload.ts) applies the same part by itself; both go through this one chain, so two edits never interleave.
let reloading: Promise<unknown> = Promise.resolve();
// Set once this generation opened; an apply before that has nothing running to record against.
let changes: ReturnType<typeof createChangeRecorder> | undefined;
// Every live-settings apply goes through here (the page's Models view, the file watcher, SIGHUP), so each one is recorded.
async function applyLive(live: Live): Promise<void> {
  if (host === undefined) return;
  if (!activated || draining || stopping) throw new Error("Pivot is handing over. Retry shortly.");
  await host.reconfigure(live);
  // The page reads this back to say whether a saved choice is the one running now.
  effective = { ...(effective ?? {}), ...live };
  void changes?.settingsApplied(effective);
}
// A settings page's write: the file is already written and checked, and the running Pivot takes it now. Nothing open
// yet means the next start reads it, which is what the page says back.
async function applyPageSettings(live: Live): Promise<"live" | "restart"> {
  if (host === undefined) return "restart";
  await reconfigure(live);
  return "live";
}
function reconfigure(live: Live): Promise<void> {
  const applied = reloading.then(() => applyLive(live));
  reloading = applied.catch(() => undefined);
  return applied;
}
process.on("SIGHUP", () => {
  reloading = reloading.then(() =>
    reloadLive({ path: config.path, startedRoot, models: models.models, apply: applyLive, log }),
  );
});
// The extension packages' code again, under the same settings file read anew: the facets swap and the messengers and
// Watchdogs restart on the new objects, while Main and running Tickets keep going.
async function reloadExtensions(source?: string): Promise<Pick<ReloadResult, "outcome" | "detail">> {
  if (recoverPrevious) return { outcome: "restart", detail: "extension recovery pending" };
  if (draining || stopping) return { outcome: "failed", detail: "Pivot is handing over" };
  modules.bump(REPO, source ?? checkout);
  try {
    if (dependencies !== modules.dependencies(REPO)) throw new ReloadNeedsRestart("shared dependencies changed");
    const next = await loadPivotConfig();
    if (!isDeepStrictEqual(next.root.extensions, installedConfig.root.extensions)) throw new ReloadNeedsRestart("extension settings changed");
    const set = compose(next);
    agentBundles(set.agents);
    if (contract !== extensionContract(next.entries, set)) {
      throw new ReloadNeedsRestart("extension contracts or state versions changed");
    }
    if (host === undefined) throw new ReloadNeedsRestart("Pivot has not opened yet");
    await host.reloadExtensions(set, () => {
      // Stopped sources can be single-use. Rebuild from retained definitions, never from disk.
      modules.rollback();
      composed = compose(installedConfig);
      return composed;
    });
    installedConfig = next;
    composed = set;
    log(`pivot: extensions reloaded (${set.extensions.map((extension) => extension.name).join(", ") || "none"})`);
    return { outcome: "reloaded" };
  } catch (error) {
    modules.rollback();
    recoverPrevious = error instanceof ReloadRecoveryFailed;
    const detail = error instanceof ConfigError || error instanceof ReloadNeedsRestart ? error.message : describeFailure(error);
    const outcome = error instanceof ReloadNeedsRestart ? "restart" : "failed";
    logError(`pivot: extension reload ${outcome === "restart" ? "needs a restart" : "failed, the previous extensions keep running"}: ${detail}`);
    return { outcome, detail };
  }
}
let reloadingExtensions: Promise<unknown> = Promise.resolve();
let go!: () => void;
const told = new Promise<void>((resolve) => (go = resolve));
process.on("message", (message: unknown) => {
  if (!isSupervisorMessage(message)) return;
  if (message.type === "go") return go();
  if (message.type === "swap-failed") return updatePanel?.swapFailed();
  if (message.type === "drain") {
    const { id } = message;
    const controller = new AbortController();
    const current = host?.current();
    if (draining || !current || !activated || stopping) return send({ type: "drain-failed", id });
    draining = { id, controller, started: false };
    void Promise.all([reloading, reloadingExtensions]).then(async () => {
      if (draining?.controller !== controller || recoverPrevious) return;
      draining.started = true;
      // Recorded in the host's telemetry: what held the drain and how long it took, beside the supervisor's journal.
      await drainWithRecord(telemetry.context, { drain: id, ...(start === undefined ? {} : { generation: start.generation }) }, current, controller.signal);
    }).then(() => {
      if (!controller.signal.aborted) send({ type: current === host?.current() ? "drained" : "drain-failed", id });
    }, () => send({ type: "drain-failed", id }));
    return;
  }
  if (message.type === "resume") {
    if (draining?.id === message.id) {
      draining.controller.abort();
      if (draining.started) host?.current()?.resume();
      draining = undefined;
    }
    return;
  }
  if (message.type === "activate") {
    const activating = host?.current();
    if (!activated && marked && !stopping && activating) {
      void activateWithRecord(telemetry.context, { ...(start === undefined ? {} : { generation: start.generation }) }, () => activating.activate()).then(() => {
        activated = true;
        send({ type: "activated" });
        hotReload?.activate();
      });
    }
    return;
  }
  if (message.type === "release") {
    // A failed release tells U5 to boot the saved executable. Never promote the
    // candidate that just failed restoration, even if closing the stores succeeds.
    void shutdown("releasing the database to the next generation", () => send({ type: "released" })).then(() => process.exit(recoverPrevious ? 1 : 0));
    return;
  }
  if (message.type !== "reload-extensions" || !activated || draining) return;
  reloadingExtensions = reloadingExtensions.then(async () => send({ type: "reload-result", id: message.id, ...(await reloadExtensions(message.source)) }));
});
process.once("SIGINT", () => void shutdown("SIGINT").then(() => process.exit(0)));
process.once("SIGTERM", () => void shutdown("SIGTERM").then(() => process.exit(0)));

// The one place storage opens, and the supervisor holds it back until the previous generation has let go.
if (supervised) await told;
if (stopping) process.exit(0);
let resume: ReturnType<typeof beginOpen>;
try {
  releaseHome = claimHome(BOT_DIR);
  resume = beginOpen(STATE_DIR, REPO, canSwap && released && !standby);
  if (standby) requireCurrentSchema(STORAGE_PATH);
  if (resume) activated = false;
} catch (error) {
  logError(`pivot: ownership, schema or pre-upgrade backup failed, refusing to open: ${error instanceof Error ? error.message : "unknown error"}`);
  await prepared.close();
  process.exit(CONFIG_EXIT_CODE);
}
if (stopping) process.exit(0);
telemetry = await openTelemetry(undefined, config.telemetry.retentionDays);
loopMonitor = startEventLoopMonitor(telemetry.context);
const countEvent = eventCounter(telemetry.context.metrics);
host = await prepared.go(standby || !!resume);
// What this generation runs on, as fingerprints of what it parsed and applied (never a re-read of the file), with why the
// supervisor started it. A record that fails is not a reason to stop serving.
recordProcessOpen(telemetry.context, processStartOf(process.env[PROCESS_START_ENV]), {
  settings: canonicalJson(liveOf(config.models, config.builtin?.maxTurns, config.input.mode)),
  mainPrompt: prompts.main,
  executorPrompt: prompts.executor,
  config: JSON.stringify(startedRoot),
}).catch(() => {});
changes = createChangeRecorder(telemetry.context, { live: liveOf(config.models, config.builtin?.maxTurns, config.input.mode), prompts });
effective = liveOf(config.models, config.builtin?.maxTurns, config.input.mode);
// The marker is visible only while this process holds both stores and the home lock.
await writeFile(PID_PATH, String(process.pid));
marked = true;
if (standby || resume) {
  const current = host.current();
  if (!current) throw new Error("candidate has no core");
  await current.core.read({ kind: "tickets", limit: 1 });
  await current.core.read({ kind: "health" });
  if (resume) {
    if (!start || !running.tag || !running.commit) throw new Error("missing supervised release identity");
    if (listenPort !== null) await probeGeneration(listenPort, publicPort ?? listenPort, start.generation, REPO);
    await writeFile(join(REPO, "../../.install-lock/ready"), [running.tag, running.commit].join(" "), { flag: "wx" });
    resume();
    await current.activate();
    activated = true;
    resume = undefined;
    log("pivot: open (attempt 1) after maintenance");
  }
}
send({ type: "ready", listenPort });

// From here a change to a prompt file or to the settings file applies by itself: the prompt layers are recomposed and
// handed to the running core, and the live settings are applied the way SIGHUP applies them. A key only a new process
// applies asks the supervisor for one, which is the same request the page's Extensions panel makes.
hotReload = startHotReload({
  standby: !activated,
  configPath: config.path,
  botDir: BOT_DIR,
  agentDir: AGENT_DIR,
  startedRoot,
  models: models.models,
  prompts,
  promptSource: { instance: config.instance, models: config.models, timeZone: config.timeZone },
  startedLive: liveOf(config.models, config.builtin?.maxTurns, config.input.mode),
  reconfigure,
  restartNeeded: (keys) => {
    const reason = `the settings file changed keys only a new process applies (${keys.join(", ")})`;
    if (!canSwap) {
      log(`pivot: ${reason}; restart Pivot and its supervisor manually to apply them`);
      return;
    }
    log(`pivot: ${reason}; asking the supervisor for a new process`);
    send({ type: "swap-requested", reason });
  },
  // Settings changes are recorded where they are applied (applyLive); the watcher tells only the prompts it applied.
  applied: (what, now) => void (what === "prompts" ? changes?.promptsApplied(now.prompts) : undefined),
  log,
});

try {
  await host.done;
} catch (error) {
  logError(`pivot: giving up: ${error instanceof Error ? error.message : "unknown error"}`);
  process.exitCode = 1;
  await shutdown("failure");
}
