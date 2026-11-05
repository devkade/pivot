import type { Models, ModelThinkingLevel } from "@earendil-works/pi-ai";
import type { CompactionSettings, HarnessOptions, ModelRef, RegistryReader, Storage } from "@earendil-works/pi-durable";
import type { TelemetryContext } from "@earendil-works/pi-telemetry";
import type { Facet, Principal } from "@earendil-works/chord/next";
import type { S6Core } from "./api.ts";
import type { PivotEvent } from "./events.ts";
import type { PivotTestHooks } from "./failpoints.ts";

// What the built-in Executor needs; the host derives every value (ADR 0011). Nothing here is a default of the core.
export interface BuiltinExecutorOptions {
  // Each Ticket works in <workRoot>/<ticketId>.
  readonly workRoot: string;
  // HOME of every Executor shell (ADR 0008).
  readonly agentHome: string;
  // Process environment keys passed to shells beyond PATH, HOME, LANG, TMPDIR.
  readonly extraEnv?: readonly string[];
  readonly maxTurns?: number;
}

export interface PivotCoreOptions {
  models: Models | (() => Models);
  mainModel: ModelRef;
  executorModel: ModelRef;
  thinkingLevel?: ModelThinkingLevel;
  telemetry?: TelemetryContext;
  now?: () => number;
  // The Executor plugin entry. Absent: the core runs Tickets on its built-in Executor, which needs `builtinExecutor`.
  executor?: { plugin: string };
  builtinExecutor?: BuiltinExecutorOptions;
  messengers: readonly string[];
  env?: HarnessOptions["env"];
  mainInstructions?: string;
  testHooks?: PivotTestHooks;
  restartLimit?: number;
  // Durable's compaction policy for the Main Session (`settings.compaction`). Absent: Durable's defaults. @slice S8
  compaction?: CompactionSettings;
  outboxSweepMs?: number;
  // How long `deliver` waits for the previous period to settle before it rejects `unavailable` (default RESUME_WAIT_MS).
  resumeWaitMs?: number;
  // How long `stop` waits for the Ticket task to end before it rejects `unavailable` (default STOP_WAIT_MS).
  stopWaitMs?: number;
  // Receives non-fatal failures: Durable's own reports, and a plugin that threw in `deliver` outside a task.
  onReport?: HarnessOptions["onReport"];
  // Receives one PivotEvent per lifecycle step, after the step is committed. A listener that throws is ignored.
  onEvent?: (event: PivotEvent) => void;
}

export interface PivotCore {
  readonly facet: Facet<Principal>;
  open(input: { storage: Storage; registry: RegistryReader }): Promise<RunningPivot>;
}

export interface RunningPivot {
  readonly core: S6Core;
  readonly closed: Promise<{ kind: "closed" } | { kind: "failed"; error: unknown }>;
  close(): Promise<void>;
}
