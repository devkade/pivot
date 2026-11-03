import type { Models, ModelThinkingLevel } from "@earendil-works/pi-ai";
import type { HarnessOptions, ModelRef, RegistryReader, Storage } from "@earendil-works/pi-durable";
import type { TelemetryContext } from "@earendil-works/pi-telemetry";
import type { Facet, Principal } from "@earendil-works/chord/next";
import type { S1aCore } from "./api.ts";
import type { PivotTestHooks } from "./failpoints.ts";

export interface PivotCoreOptions {
  models: Models | (() => Models);
  mainModel: ModelRef;
  executorModel: ModelRef;
  thinkingLevel?: ModelThinkingLevel;
  telemetry?: TelemetryContext;
  now?: () => number;
  executor: { plugin: string };
  messengers: readonly string[];
  env?: HarnessOptions["env"];
  mainInstructions?: string;
  testHooks?: PivotTestHooks;
  restartLimit?: number;
  outboxSweepMs?: number;
}

export interface PivotCore {
  readonly facet: Facet<Principal>;
  open(input: { storage: Storage; registry: RegistryReader }): Promise<RunningPivot>;
}

export interface RunningPivot {
  readonly core: S1aCore;
  readonly closed: Promise<{ kind: "closed" } | { kind: "failed"; error: unknown }>;
  close(): Promise<void>;
}
