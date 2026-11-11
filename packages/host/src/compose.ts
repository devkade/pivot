import { join } from "node:path";
import type { BuiltinExecutorOptions, ExecutorEntryOptions } from "@pivot/core";
import { DEFAULT_TIME_ZONE, systemClock, type Clock, type HostServices, type MessengerExtension, type WatchdogFactory } from "@pivot/extension-api";
import { definePivotExtensionFacet } from "@pivot/extension-api/chord";
import { ConfigError, type LoadedConfig, type LoadedEntry } from "./config.ts";
import type { ImageProcessor } from "@earendil-works/pi-durable/tools";
import type { BuiltinExecutorConfig } from "./config.ts";
import type { NamedFacet } from "./registry.ts";
import { agentHomeOf, ticketWorkRoot } from "./paths.ts";

export interface ComposeInput {
  readonly config: Pick<LoadedConfig, "instance" | "entries"> & {
    readonly defaultExecutor?: string;
    readonly builtin?: BuiltinExecutorConfig;
    // Absent: UTC, the text an extension wrote before the setting existed.
    readonly timeZone?: string;
  };
  readonly agentDir: string;
  readonly clock?: Clock;
  // Lets a diagnostic script observe a messenger without the host knowing which platform it is.
  readonly wrapMessenger?: (entryId: string, extension: MessengerExtension) => MessengerExtension;
  // Process-wide values the host builds once (main.ts) and the core only uses: the image processor for `read` and the
  // renderer of the Executor's skill section. Left out (a test, an eval): neither feature is on.
  readonly images?: ImageProcessor;
  readonly skills?: () => Promise<string | undefined>;
}

export interface Composed {
  readonly extensions: readonly NamedFacet[];
  // The Executor entries by entry id. Empty: only the built-in Executor, which is always available.
  readonly executors: Readonly<Record<string, ExecutorEntryOptions>>;
  // The entry id new Tickets run on unless Main names another. Absent: the built-in Executor.
  readonly defaultExecutor?: string;
  // Where the built-in Executor works, derived from agentDir.
  readonly builtinExecutor: BuiltinExecutorOptions;
  readonly messengers: readonly string[];
  readonly watchdogs: readonly WatchdogFactory[];
}

// Its message is the host's own and holds no value from the settings, so it may reach the user.
class HostServiceError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "HostServiceError";
  }
}

function created<T>(entry: LoadedEntry, build: () => T): T {
  try {
    return build();
  } catch (error) {
    const safe = error instanceof HostServiceError;
    throw new ConfigError("extension", `extensions.${entry.entryId}: ${safe ? error.message : `the extension failed to start (${error instanceof Error ? error.name : "error"})`}`);
  }
}

// Maps each entry to what the core takes: any number of Executors, messengers and Watchdogs. None is required: the core has a
// built-in Executor, and a Pivot without a messenger answers in the Main conversation.
// Executors are built first, then messengers, then Watchdogs, so a Watchdog can ask for a messenger's home thread.
export function composeFromConfig(input: ComposeInput): Composed {
  const { config } = input;
  const entries = config.entries;
  const ofKind = (kind: LoadedEntry["definition"]["kind"]) => entries.filter((entry) => entry.definition.kind === kind);
  const executors = ofKind("executor");
  const kinds = new Map(entries.map((entry) => [entry.entryId, entry.definition.kind]));
  const messengers = new Map<string, MessengerExtension>();

  const servicesFor = (entry: LoadedEntry): HostServices => ({
    instance: config.instance,
    timeZone: config.timeZone ?? DEFAULT_TIME_ZONE,
    entryId: entry.entryId,
    agentDir: input.agentDir,
    clock: input.clock ?? systemClock,
    messenger(entryId) {
      const kind = kinds.get(entryId);
      if (kind === undefined) throw new HostServiceError(`extension entry "${entryId}" does not exist`);
      if (kind !== "messenger") throw new HostServiceError(`extension entry "${entryId}" is not a messenger`);
      const built = messengers.get(entryId);
      if (built === undefined) throw new HostServiceError(`messenger entry "${entryId}" is not built yet`);
      return built;
    },
  });

  const extensions: NamedFacet[] = [];
  const watchdogs: WatchdogFactory[] = [];
  const executorEntries: Record<string, ExecutorEntryOptions> = {};
  const messengerNames: string[] = [];

  for (const entry of executors) {
    const { definition } = entry;
    if (definition.kind !== "executor") continue;
    const instance = created(entry, () => definition.create(entry.settings, servicesFor(entry)));
    executorEntries[entry.entryId] = {
      extension: instance.extension.name,
      ...(entry.description === undefined ? {} : { description: entry.description }),
      ...(entry.model === undefined ? {} : { model: { provider: entry.model.provider, modelId: entry.model.model } }),
    };
    extensions.push({ name: entry.packageName, facet: definePivotExtensionFacet(instance.extension, instance.durable ? { durable: instance.durable } : {}) });
  }
  for (const entry of ofKind("messenger")) {
    const { definition } = entry;
    if (definition.kind !== "messenger") continue;
    const built = created(entry, () => definition.create(entry.settings, servicesFor(entry)));
    const extension = input.wrapMessenger?.(entry.entryId, built) ?? built;
    messengers.set(entry.entryId, extension);
    messengerNames.push(extension.name);
    extensions.push({ name: entry.packageName, facet: definePivotExtensionFacet(extension) });
  }
  for (const entry of ofKind("watchdog")) {
    const { definition } = entry;
    if (definition.kind !== "watchdog") continue;
    watchdogs.push(created(entry, () => definition.create(entry.settings, servicesFor(entry))));
  }
  return {
    extensions,
    executors: executorEntries,
    ...(config.defaultExecutor === undefined ? {} : { defaultExecutor: config.defaultExecutor }),
    builtinExecutor: {
      workRoot: ticketWorkRoot(input.agentDir),
      agentHome: agentHomeOf(input.agentDir),
      ...(config.builtin?.maxTurns === undefined ? {} : { maxTurns: config.builtin.maxTurns }),
      ...(config.builtin?.model === undefined ? {} : { model: { provider: config.builtin.model.provider, modelId: config.builtin.model.model } }),
      ...(config.builtin?.thinking === undefined ? {} : { thinkingLevel: config.builtin.thinking }),
      ...(config.builtin?.extensions === undefined ? {} : { extensions: config.builtin.extensions }),
      // On by default, with no tool declarations in the section: `codemode: false` is the way to turn it off, and
      // the budget is there for a tool set too big to know from the declarations.
      ...(config.builtin?.codemode === false ? {} : { codemode: true, codemodeInlineBudget: config.builtin?.codemodeInlineBudget ?? 0 }),
      ...(input.images === undefined ? {} : { images: input.images }),
      ...(input.skills === undefined ? {} : { skills: input.skills }),
    },
    messengers: messengerNames,
    watchdogs,
  };
}
