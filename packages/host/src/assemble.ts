import { mkdir } from "node:fs/promises";
import type { ImageProcessor } from "@earendil-works/pi-durable/tools";
import type { ModelThinkingLevel, Models } from "@earendil-works/pi-ai";
import type { CompactionSettings, HarnessOptions, ModelRef, Storage } from "@earendil-works/pi-durable";
import { NodeExecutionEnv } from "@earendil-works/pi-durable/env/node";
import { NOOP_TELEMETRY_CONTEXT, type TelemetryContext } from "@earendil-works/pi-telemetry";
import { createPivotCore, type BuiltinExecutorOptions, type DoneChecks, type ExecutorEntryOptions, type Workspaces, type IdentityResolution, type InputMode, type LiveSettings, type ObservationProfile, type PivotEvent, type PivotTestHooks, type ProviderGateTimings, type RunningPivot } from "@pivot/core";
import { armCacheKeeper, type CacheKeeperTimings } from "./cache-keeper.ts";
import type { Panel } from "@pivot/extension-api/browser";
import { viewChecks, viewDeclarations, type Composed } from "./compose.ts";
import { entryId, type PanelSnapshot, type WebhookAPI, type WebhookRequest, type WatchdogFactory } from "@pivot/extension-api";
import { createContributions, type PanelSource, type PinnedPanel } from "./panels/contributions.ts";
import { mountWebhooks } from "./server/webhooks.ts";
import { startHostServer, type HostServer, type HostServerOptions } from "./server/index.ts";
import { runPivot, type RunPivotOptions } from "./open-loop.ts";
import { loadPivotRegistry, type NamedFacet, type PivotRegistry } from "./registry.ts";
import { doneCheckRunner } from "./done-check.ts";

// Maps a conversation's agent cwd (the Executor profile's workDir) to a local ExecutionEnv; creates the directory.
export const workDirEnv: NonNullable<HarnessOptions["env"]> = async (target) => {
  if (!target.cwd) return undefined;
  await mkdir(target.cwd, { recursive: true });
  return new NodeExecutionEnv({ cwd: target.cwd });
};

export interface HostConfig {
  readonly views?: Composed["views"];
  readonly panels?: { sources: readonly PanelSource[]; directory: string };
  // Called once per open: the same storage location every time (a reopen after a failed session).
  readonly openStorage: () => Promise<Storage>;
  readonly models: Models | (() => Models);
  readonly executorImages?: ImageProcessor;
  readonly mainModel: ModelRef;
  readonly executorModel: ModelRef;
  readonly thinkingLevel?: ModelThinkingLevel;
  // `models.executor.thinkingLevel` (else the shared one): what the core gives every Executor's Tickets.
  readonly executorThinkingLevel?: ModelThinkingLevel;
  // The one shared context: the core passes it to the Harness, so both record into it.
  readonly telemetry?: TelemetryContext;
  readonly extensions: readonly NamedFacet[];
  // The Executor entries by id, and the id new Tickets run on. Absent: the built-in Executor, which needs `builtinExecutor`.
  readonly executors?: Readonly<Record<string, ExecutorEntryOptions>>;
  readonly defaultExecutor?: string;
  readonly builtinExecutor?: BuiltinExecutorOptions;
  readonly messengers: readonly string[];
  // The Durable extensions of the agent entries scoped to Main (agent-entries.ts). Absent or empty: Main's bundle is
  // the core's own, unchanged.
  readonly mainExtensions?: readonly string[];
  readonly env?: HarnessOptions["env"];
  // Prompt layers, composed by the host and appended after the core's own text. Absent or empty: unchanged.
  readonly mainPromptSuffix?: string;
  // The reply nudge (core reply-nudge.ts): on unless false; a host test that scripts Main's text turns it off.
  readonly replyNudge?: boolean;
  readonly executorPromptSuffix?: string;
  // Per-Ticket git worktrees (workspace.ts). Absent: create_ticket refuses a workspace.
  readonly workspaces?: Workspaces;
  // The pnpm store this tree was installed from (pnpm-store.ts), handed to a Ticket's done-when check as a plain path.
  readonly pnpmStoreDir?: string;
  // Runs a Ticket's done-when check. Absent: the runner below is built from `builtinExecutor`, and without one no check runs.
  readonly doneChecks?: DoneChecks;
  readonly loop?: RunPivotOptions;
  // The host's HTTP server (structure 06): the API, the page and the composed webhook routes. Absent (or
  // `server.enabled: false` in the settings): nothing listens on the port.
  readonly server?: HostServerConfig;
  // Fault injection for tests only; passed to the core, never set by main.ts.
  readonly testHooks?: PivotTestHooks;
  // Passed to the core: how many restarts it allows before it gives up.
  readonly restartLimit?: number;
  // Passed to the core: the provider limit gate's timings (#543). Absent: its defaults; tests shorten the waits.
  readonly providerGate?: ProviderGateTimings;
  // `models.cacheKeeper` (#545): warm a live Executor run's prompt cache before it expires. Absent or false: the model
  // path is the one it was, byte for byte. On: the host builds the provider limit gate itself around the keeper.
  readonly cacheKeeper?: boolean;
  // The cache keeper's timings for tests (`warmDelayMs`, `maxAgeMs`); absent: 90% of the cache lifetime, 30 minutes.
  readonly cacheKeeperTimings?: CacheKeeperTimings;
  // Main's compaction policy, from `runtime.compaction`, over the common policy every conversation follows. Absent: the common policy.
  readonly compaction?: CompactionSettings;
  readonly watchdogs?: readonly WatchdogFactory[];
  readonly onWatchdogError?: (error: unknown) => void;
  // One call per lifecycle step (trigger, disposition, Ticket opened or finished, Receipt); main.ts prints them.
  readonly onEvent?: (event: PivotEvent) => void;
  // codemode in the Main Session (`.scratch/codemode/issues/02`). Absent: off.
  readonly mainCodemode?: boolean;
  readonly mainCodemodeInlineBudget?: number;
  // The core's loop stop (`main.loopRounds`). Absent or 0: off.
  readonly mainLoopRounds?: number;
  // The zone the read tools render times in (`config.json` `timeZone`). Absent or "UTC": ISO 8601 UTC, as before.
  readonly timeZone?: string;
  // `config.json` `reportLanguage`: the language every Report, question and progress note is written in. Absent: each
  // Ticket reads it off the message that opened it.
  readonly reportLanguage?: string;
  // `config.json` `input.mode`: how a person's own message reaches a turn that is already going. Absent: "queue".
  readonly inputMode?: InputMode;
  // `config.json` `telemetry.profile` (core observe.ts, #695): which observation records may keep content. Absent: "prod".
  readonly observationProfile?: ObservationProfile;
  // The resolved map a stored package name now reads as (compose.ts's `identity`), for the core's one-time migration
  // of stored identity (03). Absent: `{}`, so only the person's own rename to `user` still applies.
  readonly migrateIdentity?: Readonly<Record<string, IdentityResolution>>;
}

// What the host server needs that the caller knows; `core`, `models` and `emit` are the running Pivot's, so
// startPivotHost supplies them itself.
type HostServerConfig = Omit<HostServerOptions, "core" | "models" | "emit">;

export interface PivotHost {
  // The port the HTTP server listens on, or undefined when no server runs.
  readonly serverPort?: number;
  // Resolves when the loop ends after close(); rejects when reopening gives up.
  readonly done: Promise<void>;
  // The open Pivot, if any, for tests and diagnostics.
  current(): RunningPivot | undefined;
  // Applies live settings to the running core (models, thinking level, the built-in Executor's turn limit).
  reconfigure(live: LiveSettings): Promise<void>;
  // Hot reload of the extension code: swaps the facets, then restarts the messengers and Watchdogs on the new objects.
  // Main, the Harness and running Tickets keep going. Throws ReloadNeedsRestart if the new shape needs a restart or
  // if the previous extensions cannot be restored. A failure with a successful rollback rethrows the original error.
  reloadExtensions(next: ExtensionSet, restore?: () => ExtensionSet): Promise<void>;
  // Only the Host reads facts. Neither this reader nor its authority crosses into the projection.
  readPanel(entry: string, key: string, read: (entry: string, inputKind: string) => Promise<{ revision: string; facts: PanelSnapshot }>): Promise<Panel | undefined>;
  // Graceful shutdown: closes the core (stops extensions, closes the Harness), then the Chord host.
  close(): Promise<void>;
}

// A host that has done everything it can do without the database: its extensions are composed, its registry is
// loaded and its HTTP server is bound and answering `unavailable`. The supervisor prepares the next generation this
// far while the old one still serves, so a settings, compose or bind failure costs no request (structure 10).
export interface PreparedHost {
  // The port the HTTP server listens on, or undefined when no server runs.
  readonly serverPort?: number;
  // Opens the database and starts the open loop. The one place storage opens.
  go(standby?: boolean): Promise<PivotHost>;
  // Gives up before opening anything: closes the server and the registry.
  close(): Promise<void>;
}

// What an extension reload installs; the same fields as HostConfig's.
export interface ExtensionSet {
  readonly views?: Composed["views"];
  readonly webhooks?: HostServerOptions["webhooks"];
  readonly extensions: readonly NamedFacet[];
  readonly messengers: readonly string[];
  readonly executors?: Readonly<Record<string, ExecutorEntryOptions>>;
  readonly watchdogs?: readonly WatchdogFactory[];
}

// An extension reload this process cannot apply: a new process can. Its message names no settings value.
export class ReloadNeedsRestart extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "ReloadNeedsRestart";
  }
}

function shapeChange(from: ExtensionSet, to: ExtensionSet): string | undefined {
  const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
  if (!same(from.extensions.map((p) => p.name), to.extensions.map((p) => p.name))) return "the extension packages";
  if (!same(viewDeclarations(from.views ?? new Map()), viewDeclarations(to.views ?? new Map()))) return "the view contracts";
  if (!same(from.messengers, to.messengers)) return "the messengers";
  if (!same(from.executors ?? {}, to.executors ?? {})) return "the executor entries";
  if ((from.watchdogs ?? []).length !== (to.watchdogs ?? []).length) return "the Watchdogs";
  return undefined;
}

/** The old generation remains sealed until the supervisor recovers the previous executable. */
export class ReloadRecoveryFailed extends ReloadNeedsRestart {}

async function replaceExtensions(loaded: PivotRegistry, running: RunningPivot, restore: () => ExtensionSet, next: ExtensionSet): Promise<void> {
  const install = (set: ExtensionSet) => running.restartSources({
    watchdogs: set.watchdogs ?? [],
    install: () => loaded.reload(set.extensions),
  });
  try {
    await install(next);
  } catch (error) {
    try {
      await install(restore());
    } catch (rollbackError) {
      // A Watchdog that failed to stop may still be active, even though it can no longer deliver Triggers.
      throw new ReloadRecoveryFailed("the extension reload failed and rollback could not restore the previous extensions", {
        cause: new AggregateError([error, rollbackError]),
      });
    }
    throw error;
  }
}

const reportWatchdogError = (error: unknown): void =>
  console.error(`pivot: watchdog error (${error instanceof Error ? error.name : "non-Error value"})`);

async function shutdownHost(
  server: HostServer | undefined,
  stopCore: () => Promise<void> | undefined,
  done: Promise<void>,
  stopLate: () => Promise<void> | undefined,
  stopRegistry: () => Promise<void>,
): Promise<void> {
  const [serverEnd] = await Promise.allSettled([server?.close()]);
  const [coreEnd, loopEnd] = await Promise.allSettled([stopCore(), done]);
  const [lateEnd] = await Promise.allSettled([stopLate()]);
  const [registryEnd] = await Promise.allSettled([stopRegistry()]);
  // Always shut down the registry, but keep the first shutdown failure as the cause.
  for (const end of [serverEnd, coreEnd, lateEnd, loopEnd, registryEnd]) {
    if (end.status === "rejected") throw end.reason;
  }
}

// Prepare and open in one call: what a test, a script and a directly run main.ts want.
export async function startPivotHost(config: HostConfig): Promise<PivotHost> {
  return (await preparePivotHost(config)).go();
}

export async function preparePivotHost(config: HostConfig): Promise<PreparedHost> {
  // Prompt cache warming (#545), off by default (cache-keeper.ts's armCacheKeeper): off, the models and the gate timings
  // go to the core unchanged and the core builds the gate as it did before; on, the host owns the gate so the keeper
  // can ask it without waiting, and the core keeps that instance and adds its notice listener.
  const arming = armCacheKeeper({
    models: config.models,
    ...(config.cacheKeeper === undefined ? {} : { cacheKeeper: config.cacheKeeper }),
    ...(config.providerGate === undefined ? {} : { providerGate: config.providerGate }),
    ...(config.cacheKeeperTimings === undefined ? {} : { timings: config.cacheKeeperTimings }),
  });
  const keeper = arming.keeper;
  const core = createPivotCore({
    models: arming.models,
    ...(config.executorImages && { executorImages: config.executorImages }),
    mainModel: config.mainModel,
    executorModel: config.executorModel,
    ...(config.thinkingLevel ? { thinkingLevel: config.thinkingLevel } : {}),
    ...(config.executorThinkingLevel === undefined ? {} : { executorThinkingLevel: config.executorThinkingLevel }),
    // A supervised child opens telemetry only after go, once the previous writer has released both databases.
    get telemetry() { return config.telemetry ?? NOOP_TELEMETRY_CONTEXT; },
    ...(config.executors ? { executors: config.executors } : {}),
    ...(config.defaultExecutor ? { defaultExecutor: config.defaultExecutor } : {}),
    ...(config.builtinExecutor ? { builtinExecutor: config.builtinExecutor } : {}),
    // Main holds coding tools now (`@pivot/agent-entries/issues/02`): its conversation runs in the agent home, and its tools
    // resolve relative paths against it. Without a cwd a path tool would refuse every path.
    ...(config.builtinExecutor === undefined ? {} : { mainWorkDir: config.builtinExecutor.agentHome }),
    messengers: config.messengers,
    ...(config.mainExtensions === undefined || config.mainExtensions.length === 0 ? {} : { mainExtensions: config.mainExtensions }),
    watchdogs: config.watchdogs ?? [],
    onWatchdogError: config.onWatchdogError ?? reportWatchdogError,
    env: config.env ?? workDirEnv,
    ...(config.mainPromptSuffix ? { mainPromptSuffix: config.mainPromptSuffix } : {}),
    ...(config.executorPromptSuffix ? { executorPromptSuffix: config.executorPromptSuffix } : {}),
    ...(config.workspaces ? { workspaces: config.workspaces } : {}),
    // A Ticket's done-when check runs in its own directory with the Executor shells' narrow environment; the host owns the
    // process, the core owns the decision (done-check.ts in each).
    ...(config.doneChecks !== undefined
      ? { doneChecks: config.doneChecks }
      : config.builtinExecutor === undefined
        ? {}
        : {
            doneChecks: doneCheckRunner({
              workRoot: config.builtinExecutor.workRoot,
              agentHome: config.builtinExecutor.agentHome,
              ...(config.pnpmStoreDir === undefined ? {} : { pnpmStoreDir: config.pnpmStoreDir }),
            }),
          }),
    ...(config.testHooks ? { testHooks: config.testHooks } : {}), replyNudge: config.replyNudge ?? true,
    ...(config.restartLimit !== undefined ? { restartLimit: config.restartLimit } : {}),
    ...(config.providerGate === undefined ? {} : { providerGate: config.providerGate }),
    ...(arming.gate === undefined ? {} : { providerGateInstance: arming.gate }),
    ...(config.compaction ? { compaction: config.compaction } : {}),
    // `ticket-finished` also ends warming for that Ticket's conversations: their runs are done and idle (#545).
    ...(config.onEvent === undefined && keeper === undefined
      ? {}
      : {
          onEvent: (event: PivotEvent) => {
            if (event.kind === "ticket-finished") keeper?.ticketEnded(event.ticketId);
            config.onEvent?.(event);
          },
        }),
    ...(config.mainCodemode === true ? { mainCodemode: true } : {}),
    ...(config.mainCodemodeInlineBudget === undefined ? {} : { mainCodemodeInlineBudget: config.mainCodemodeInlineBudget }), ...(config.mainLoopRounds === undefined ? {} : { mainLoopRounds: config.mainLoopRounds }),
    ...(config.timeZone === undefined ? {} : { timeZone: config.timeZone }),
    ...(config.reportLanguage === undefined ? {} : { reportLanguage: config.reportLanguage }),
    ...(config.inputMode === undefined ? {} : { inputMode: config.inputMode }),
    ...(config.observationProfile === undefined ? {} : { observationProfile: config.observationProfile }),
    ...(config.migrateIdentity === undefined ? {} : { migrateIdentity: config.migrateIdentity }),
  });
  const loaded = await loadPivotRegistry({ core: core.facet, extensions: config.extensions });
  let current: RunningPivot | undefined;
  let closing = false;
  let markOpen!: () => void;
  const firstOpen = new Promise<void>((resolve) => {
    markOpen = resolve;
  });
  const modelsOf = (): Models => (typeof config.models === "function" ? config.models() : config.models);
  // Bound before the database is open: until it is, every request that needs the core answers `unavailable`, which is
  // what the proxy's hold queue covers.
  let server: HostServer | undefined;
  let installed: ExtensionSet = config;
  let generation = 0;
  const readPanel: PinnedPanel = async (entry, key, read, consume) => {
    const views = installed.views;
    const panel = views?.get(entry)?.panels?.find(candidate => candidate.key === key);
    if (closing || !current || !views || !panel) return undefined;
    const { project, inputKind } = panel;
    return current.withExtension(async () => {
      const { revision, facts } = await read(entry, inputKind);
      const snapshot = Object.freeze({ ...facts });
      if (!viewChecks.withinReadLimits(snapshot) || Object.values(snapshot).some(value => value !== null && typeof value === "object")) return undefined;
      const identity = { version: "panel/1" as const, entry: entryId(entry), key, revision };
      let copy: Panel = { ...identity, summary: "Panel unavailable", intents: [] };
      try {
        const response = { ...project(snapshot), ...identity };
        if (viewChecks.panel(response, [...views.values()].flatMap(view => view.catalogs))) copy = structuredClone(response);
      } catch {
        // An invalid projection may neither supply error text nor authorize a fallback action.
      }
      await consume?.(copy);
      return copy;
    });
  };
  let activeRoutes = config.server?.webhooks;
  function bindRoutes(routes: ReadonlyMap<string, WebhookAPI>): ReadonlyMap<string, WebhookAPI> {
    return new Map([...routes].map(([name, api]) => {
      const entry = entryId(name);
      // A request can finish reading its body after the matched route has retired.
      const bind = <T>(handle: (request: WebhookRequest) => Promise<T>) => async (request: WebhookRequest) => {
        if (!current || routes !== activeRoutes) return { status: 503 as const };
        return current.withExtension((core) => handle({ ...request, emit: async trigger => {
          await core.receive({ ...trigger, source: { entry } });
        } }));
      };
      return [name, { kind: "webhook", routes: api.routes.map(route => route.trust === "door"
        ? { ...route, handle: bind(route.handle.bind(route)) }
        : { ...route, handle: bind(route.handle.bind(route)) }) }];
    }));
  }
  try {
    if (config.server) {
      server = await startHostServer({
        ...config.server,
        access: () => {
          const access = config.server?.access?.() ?? { state: "off" };
          const catalogs = [...(installed.views?.values() ?? [])].flatMap(view => view.catalogs);
          return catalogs.length ? { ...access, catalogs } : access;
        },
        ...(config.panels && { contributions: createContributions(config.panels.sources, config.panels.directory, readPanel, () => generation) }),
        core: () => current?.core,
        models: modelsOf,
        ...(activeRoutes && { webhooks: bindRoutes(activeRoutes) }),
      });
    }
  } catch (error) {
    await loaded.close();
    throw error;
  }
  return {
    ...(server === undefined ? {} : { serverPort: server.port }),
    async close() {
      closing = true;
      keeper?.close();
      await server?.close();
      await loaded.close();
    },
    go: open,
  };

  async function open(standby = false): Promise<PivotHost> {
    let lateClose: Promise<void> | undefined;
    const done = runPivot(
      async () => {
        if (closing) throw new Error("Pivot host is closing");
        return core.open({ storage: await config.openStorage(), registry: loaded.registry, standby: standby && !current });
      },
      {
        ...config.loop,
        isClosing: () => closing,
        onOpen(running, attempt) {
          generation++;
          current = running;
          markOpen();
          if (closing) {
            lateClose = running.close();
            void lateClose.catch(() => undefined); // Joined by close() after the loop stops opening sessions.
          }
          config.loop?.onOpen?.(running, attempt);
        },
      },
    );
    // Start resolves once Pivot is open; it rejects only when opening keeps failing until the loop gives up.
    try {
      await Promise.race([firstOpen, done]);
    } catch (error) {
      keeper?.close();
      await server?.close();
      await loaded.close();
      throw error;
    }
    let closed: Promise<void> | undefined;
    let reloading: Promise<void> = Promise.resolve();
    const reloadExtensions: PivotHost["reloadExtensions"] = (next, restore = () => installed) => {
      const run = reloading.then(async () => {
        const change = shapeChange(installed, next);
        if (change !== undefined) throw new ReloadNeedsRestart(`the extension reload changes ${change}; only a restart applies it`);
        const running = current;
        if (closing || running === undefined) throw new ReloadNeedsRestart("Pivot is not open");
        const routes = next.webhooks && mountWebhooks(bindRoutes(next.webhooks));
        // Pi registrations and sources share state. Hold the whole generation until
        // U5 seals admission, including the last source delivery and its commit.
        let recover = false;
        try {
          await running.drain(AbortSignal.timeout(45_000));
          if (closing || current !== running) throw new Error("Pivot changed during extension reload");
          await replaceExtensions(loaded, running, () => {
            const previous = restore();
            if (previous.webhooks) {
              server?.replaceWebhooks(mountWebhooks(bindRoutes(previous.webhooks)));
              activeRoutes = previous.webhooks;
            }
            generation++;
            installed = previous;
            return previous;
          }, next);
          if (routes) {
            server?.replaceWebhooks(routes);
            activeRoutes = next.webhooks;
          }
          generation++;
          installed = next;
        } catch (error) {
          recover = error instanceof ReloadRecoveryFailed;
          throw error;
        } finally {
          if (!recover) running.resume();
        }
      });
      reloading = run.catch(() => undefined);
      return run;
    };
    return {
      done,
      ...(server === undefined ? {} : { serverPort: server.port }),
      current: () => current,
      reconfigure: (live) => core.reconfigure(live),
      reloadExtensions,
      readPanel,
      close() {
        closing = true;
        keeper?.close();
        closed ??= reloading.then(() => shutdownHost(server, () => current?.close(), done, () => lateClose, () => loaded.close()));
        return closed;
      },
    };
  }
}
