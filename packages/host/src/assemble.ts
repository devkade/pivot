import { mkdir } from "node:fs/promises";
import type { ModelThinkingLevel, Models } from "@earendil-works/pi-ai";
import type { CompactionSettings, HarnessOptions, ModelRef, Storage } from "@earendil-works/pi-durable";
import { NodeExecutionEnv } from "@earendil-works/pi-durable/env/node";
import type { TelemetryContext } from "@earendil-works/pi-telemetry";
import { createPivotCore, type BuiltinExecutorOptions, type ExecutorEntryOptions, type IdentityResolution, type LiveSettings, type PivotEvent, type PivotTestHooks, type RunningPivot } from "@pivot/core";
import type { WatchdogFactory } from "@pivot/extension-api";
import { startOperatorServer, type OperatorServer } from "./operator/server.ts";
import { startHostServer, type HostServer, type HostServerOptions } from "./server/index.ts";
import { runPivot, type RunPivotOptions } from "./open-loop.ts";
import { loadPivotRegistry, type NamedFacet } from "./registry.ts";

// Maps a conversation's agent cwd (the Executor profile's workDir) to a local ExecutionEnv; creates the directory.
export const workDirEnv: NonNullable<HarnessOptions["env"]> = async (target) => {
  if (!target.cwd) return undefined;
  await mkdir(target.cwd, { recursive: true });
  return new NodeExecutionEnv({ cwd: target.cwd });
};

export interface HostConfig {
  // Called once per open: the same storage location every time (a reopen after a failed session).
  readonly openStorage: () => Promise<Storage>;
  readonly models: Models | (() => Models);
  readonly mainModel: ModelRef;
  readonly executorModel: ModelRef;
  readonly thinkingLevel?: ModelThinkingLevel;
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
  readonly executorPromptSuffix?: string;
  readonly loop?: RunPivotOptions;
  // The operator socket server, started once Pivot is open and closed before it. Absent: none.
  readonly operator?: { readonly socketPath: string; readonly instance: string };
  // The host's HTTP server (structure 06): the API, the page and the composed webhook routes. Absent (or
  // `server.enabled: false` in the settings): nothing listens on the port.
  readonly server?: HostServerConfig;
  // Fault injection for tests only; passed to the core, never set by main.ts.
  readonly testHooks?: PivotTestHooks;
  // Passed to the core: how many restarts it allows before it gives up.
  readonly restartLimit?: number;
  // Durable's compaction policy for the Main Session, from `runtime.compaction`. Absent: Durable's defaults.
  readonly compaction?: CompactionSettings;
  readonly watchdogs?: readonly WatchdogFactory[];
  readonly onWatchdogError?: (error: unknown) => void;
  // One call per lifecycle step (trigger, disposition, Ticket opened or finished, Receipt); main.ts prints them.
  readonly onEvent?: (event: PivotEvent) => void;
  // codemode in the Main Session (`.scratch/codemode/issues/02`). Absent: off.
  readonly mainCodemode?: boolean;
  readonly mainCodemodeInlineBudget?: number;
  // The zone the read tools render times in (`config.json` `timeZone`). Absent or "UTC": ISO 8601 UTC, as before.
  readonly timeZone?: string;
  // The resolved map a stored package name now reads as (compose.ts's `identity`), for the core's one-time migration
  // of stored identity (03). Absent: `{}`, so only the operator's own rename to `user` still applies.
  readonly migrateIdentity?: Readonly<Record<string, IdentityResolution>>;
}

// What the host server needs that the caller knows; `core`, `models` and `emit` are the running Pivot's, so
// startPivotHost supplies them itself.
export type HostServerConfig = Omit<HostServerOptions, "core" | "models" | "emit">;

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
  // Main, the Harness and running Tickets keep going. Throws ReloadNeedsRestart when the reload would change what the
  // core was built with (a messenger or Executor extension added, removed or renamed): only a restart applies that. Any
  // other failure puts the previous extensions back and rethrows.
  reloadExtensions(next: ExtensionSet): Promise<void>;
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
  go(): Promise<PivotHost>;
  // Gives up before opening anything: closes the server and the registry.
  close(): Promise<void>;
}

// What an extension reload installs; the same fields as HostConfig's.
export interface ExtensionSet {
  readonly extensions: readonly NamedFacet[];
  readonly messengers: readonly string[];
  readonly executors?: Readonly<Record<string, ExecutorEntryOptions>>;
  readonly watchdogs?: readonly WatchdogFactory[];
}

// An extension reload this process cannot apply: a new process can. Its message names no settings value.
export class ReloadNeedsRestart extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ReloadNeedsRestart";
  }
}

function shapeChange(from: ExtensionSet, to: ExtensionSet): string | undefined {
  const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
  if (!same(from.extensions.map((p) => p.name), to.extensions.map((p) => p.name))) return "the extension packages";
  if (!same(from.messengers, to.messengers)) return "the messengers";
  if (!same(from.executors ?? {}, to.executors ?? {})) return "the executor entries";
  if ((from.watchdogs ?? []).length !== (to.watchdogs ?? []).length) return "the Watchdogs";
  return undefined;
}

const reportWatchdogError = (error: unknown): void =>
  console.error(`pivot: watchdog error (${error instanceof Error ? error.name : "non-Error value"})`);

// Prepare and open in one call: what a test, a script and a directly run main.ts want.
export async function startPivotHost(config: HostConfig): Promise<PivotHost> {
  return (await preparePivotHost(config)).go();
}

export async function preparePivotHost(config: HostConfig): Promise<PreparedHost> {
  const core = createPivotCore({
    models: config.models,
    mainModel: config.mainModel,
    executorModel: config.executorModel,
    ...(config.thinkingLevel ? { thinkingLevel: config.thinkingLevel } : {}),
    ...(config.telemetry ? { telemetry: config.telemetry } : {}),
    ...(config.executors ? { executors: config.executors } : {}),
    ...(config.defaultExecutor ? { defaultExecutor: config.defaultExecutor } : {}),
    ...(config.builtinExecutor ? { builtinExecutor: config.builtinExecutor } : {}),
    messengers: config.messengers,
    ...(config.mainExtensions === undefined || config.mainExtensions.length === 0 ? {} : { mainExtensions: config.mainExtensions }),
    watchdogs: config.watchdogs ?? [],
    onWatchdogError: config.onWatchdogError ?? reportWatchdogError,
    env: config.env ?? workDirEnv,
    ...(config.mainPromptSuffix ? { mainPromptSuffix: config.mainPromptSuffix } : {}),
    ...(config.executorPromptSuffix ? { executorPromptSuffix: config.executorPromptSuffix } : {}),
    ...(config.testHooks ? { testHooks: config.testHooks } : {}),
    ...(config.restartLimit !== undefined ? { restartLimit: config.restartLimit } : {}),
    ...(config.compaction ? { compaction: config.compaction } : {}),
    ...(config.onEvent ? { onEvent: config.onEvent } : {}),
    ...(config.mainCodemode === true ? { mainCodemode: true } : {}),
    ...(config.mainCodemodeInlineBudget === undefined ? {} : { mainCodemodeInlineBudget: config.mainCodemodeInlineBudget }),
    ...(config.timeZone === undefined ? {} : { timeZone: config.timeZone }),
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
  try {
    if (config.server) {
      server = await startHostServer({
        ...config.server,
        core: () => current?.core,
        models: modelsOf,
        // A webhook route's Trigger is written under the entry the route is mounted on, never under one it names.
        emit: async (entry, trigger) => {
          const core = current?.core;
          if (core === undefined) throw new Error("Pivot is not open");
          await core.receive({ ...trigger, source: { entry } });
        },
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
      await server?.close();
      await loaded.close();
    },
    go: () => open(),
  };

  async function open(): Promise<PivotHost> {
    const done = runPivot(
      async () => {
        if (closing) throw new Error("Pivot host is closing");
        return core.open({ storage: await config.openStorage(), registry: loaded.registry });
      },
      {
        ...config.loop,
        onOpen(running, attempt) {
          current = running;
          markOpen();
          if (closing) void running.close();
          config.loop?.onOpen?.(running, attempt);
        },
      },
    );
    // Start resolves once Pivot is open; it rejects only when opening keeps failing until the loop gives up.
    try {
      await Promise.race([firstOpen, done]);
    } catch (error) {
      await server?.close();
      await loaded.close();
      throw error;
    }
    // The operator socket binds one path per home, so it opens only once this generation holds the database: two
    // generations overlapping must not both own it.
    let operator: OperatorServer | undefined;
    try {
      if (config.operator) {
        operator = await startOperatorServer({ ...config.operator, core: () => current?.core, models: modelsOf });
      }
    } catch (error) {
      closing = true;
      await operator?.close();
      await server?.close();
      await current?.close();
      await done.catch(() => undefined);
      await loaded.close();
      throw error;
    }
    let closed: Promise<void> | undefined;
    let installed: ExtensionSet = config;
    let reloading: Promise<void> = Promise.resolve();
    const reloadExtensions = (next: ExtensionSet): Promise<void> => {
      const run = reloading.then(async () => {
        const change = shapeChange(installed, next);
        if (change !== undefined) throw new ReloadNeedsRestart(`the extension reload changes ${change}; only a restart applies it`);
        const running = current;
        if (closing || running === undefined) throw new ReloadNeedsRestart("Pivot is not open");
        const previous = installed;
        try {
          await loaded.reload(next.extensions);
          await running.restartSources({ watchdogs: next.watchdogs ?? [] });
          installed = next;
        } catch (error) {
          await loaded.reload(previous.extensions).catch(() => undefined);
          await running.restartSources({ watchdogs: previous.watchdogs ?? [] }).catch(() => undefined);
          throw error;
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
      close() {
        closed ??= (async () => {
          closing = true;
          await operator?.close();
          await server?.close();
          await current?.close();
          try {
            await done;
          } finally {
            await loaded.close();
          }
        })();
        return closed;
      },
    };
  }
}
