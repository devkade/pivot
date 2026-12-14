import { BUILTIN_EXECUTOR_ID, type BuiltinExecutorOptions, type ExecutorEntryOptions, type IdentityResolution } from "@pivot/core";
import {
  ATTACH_POINTS,
  DEFAULT_TIME_ZONE,
  entryId,
  systemClock,
  type AgentAPI,
  type AttachPoint,
  type ChannelAPI,
  type Clock,
  type CompletionJudge,
  type ExecutorAPI,
  type HostServices,
  type StartJudge,
  type SurfaceExtension,
  type TriggerAPI,
  type WatchdogFactory,
  type WebhookAPI,
} from "@pivot/extension-api";
import { defineAgentFacet, definePivotExtensionFacet } from "@pivot/extension-api/chord";
import type { LoadedConfig, LoadedEntry } from "./config.ts";
import { ConfigError } from "./config-error.ts";
import type { ImageProcessor } from "@earendil-works/pi-durable/tools";
import type { BuiltinExecutorConfig } from "./config.ts";
import type { NamedFacet } from "./registry.ts";
import { agentHomeOf, executorSkillsDirOf, ticketWorkRoot } from "./paths.ts";

export interface ComposeInput {
  readonly status?: Pick<HostServices, "consolePort" | "availableUpdate">;
  readonly config: Pick<LoadedConfig, "instance" | "entries" | "home"> & {
    readonly defaultExecutor?: string;
    readonly builtin?: BuiltinExecutorConfig;
    // Absent: UTC, the text an extension wrote before the setting existed.
    readonly timeZone?: string;
  };
  readonly agentDir: string;
  readonly clock?: Clock;
  // The pnpm store this host's own install came from (pnpm-store.ts). Every entry's services carry it, so a shell that
  // runs pnpm is told the store instead of resolving one from its own HOME. Absent: pnpm resolves its own default.
  readonly pnpmStoreDir?: string;
  // The image processor the host builds once per process (main.ts) and hands every entry's services, for `read`. Left
  // out (a test, an eval): an image within the model's limits passes through as it is, a larger one is refused.
  readonly images?: ImageProcessor;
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
  // A stored package name (a messenger's own declared `name`) resolved to the entry id it is now (03's migration):
  // the settings entry whose id already equals it, else the single entry whose messenger declares that name, else
  // (two or more do, and neither is named that) the candidates, left for the migration itself to refuse if a stored
  // row ever actually names it (a real two-entries-of-one-package deployment always shares its fixed `name` and
  // composes fine here; nothing about booting it is ambiguous until stored data asks to resolve that name).
  readonly identity: Readonly<Record<string, IdentityResolution>>;
  // This pass's frame (P0): the five attach-point tables plus the two judge slots, keyed by entry id. `messengers`
  // and `executors` above are derived from `triggers`/`channels` and `executorApis` so packages/core stays
  // unchanged; a later issue reads these tables directly instead.
  readonly triggers: ReadonlyMap<string, TriggerAPI>;
  readonly channels: ReadonlyMap<string, ChannelAPI>;
  readonly webhooks: ReadonlyMap<string, WebhookAPI>;
  readonly executorApis: ReadonlyMap<string, ExecutorAPI>;
  readonly agents: ReadonlyMap<string, AgentAPI>;
  readonly judges: { readonly start?: StartJudge; readonly completion?: CompletionJudge };
  // The entry a new Thread answers through when its own source has none (issue 05): `config.home.channel` if the
  // settings file names one, else the single channel entry, else absent, a report and not a failure.
  readonly homeChannel?: string;
}

function identityMapOf(allEntries: readonly LoadedEntry[], messengerNames: readonly { readonly entryId: string; readonly name: string }[]): Readonly<Record<string, IdentityResolution>> {
  const map: Record<string, IdentityResolution> = {};
  for (const entry of allEntries) map[entry.entryId] = entry.entryId;
  const byName = new Map<string, string[]>();
  for (const { entryId, name } of messengerNames) {
    const ids = byName.get(name) ?? [];
    ids.push(entryId);
    byName.set(name, ids);
  }
  for (const [name, ids] of byName) {
    if (map[name] !== undefined) continue; // an entry already names itself `name`: the exact match wins
    map[name] = ids.length === 1 ? ids[0]! : { ambiguous: ids };
  }
  return map;
}

// Chord refuses a facet name twice, so the entry id is what lets two entries of one package load. Chord also refuses `#`
// and a second `/`; an entry id holds no `_`, so the last `__` splits the name back into package and entry.
function facetName(entry: LoadedEntry): string {
  return `${entry.packageName}__${entry.entryId}`;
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
//
// Entries build once each, in settings order (sketch.ts's call site 1): an entry's `create` may ask `services.messenger`
// only for an entry declared earlier in the file (B12's Watchdog is the one caller today, and it is transitional).
export function composeFromConfig(input: ComposeInput): Composed {
  const { config } = input;
  // An entry with `enabled: false` (P11) composes nothing: it is filtered out before any table is built, so it is as
  // absent to every lookup below as a file that never named it.
  const entries = config.entries.filter((entry) => entry.enabled !== false);
  const singletons = new Set<string>();
  const allEntryIds = new Set(entries.map((entry) => entry.entryId));
  const builtEntryIds = new Set<string>();
  // Built incrementally below, in settings order. `services.messenger` (B12's Watchdog, transitional) only ever
  // needs `homeThread()`, which ChannelAPI already carries: no separate map of fused messengers is needed.
  const channels = new Map<string, ChannelAPI>();

  const servicesFor = (entry: LoadedEntry): HostServices => ({
    ...input.status,
    instance: config.instance,
    timeZone: config.timeZone ?? DEFAULT_TIME_ZONE,
    entryId: entryId(entry.entryId),
    agentDir: input.agentDir,
    agentHome: agentHomeOf(input.agentDir),
    ...(input.pnpmStoreDir === undefined ? {} : { pnpmStoreDir: input.pnpmStoreDir }),
    skillsDir: executorSkillsDirOf(input.agentDir),
    clock: input.clock ?? systemClock,
    ...(input.images === undefined ? {} : { images: input.images }),
    messenger(entryId) {
      if (!allEntryIds.has(entryId)) throw new HostServiceError(`extension entry "${entryId}" does not exist`);
      const built = channels.get(entryId);
      if (built !== undefined) return built;
      if (builtEntryIds.has(entryId)) throw new HostServiceError(`extension entry "${entryId}" has no channel`);
      throw new HostServiceError(`messenger entry "${entryId}" is not built yet`);
    },
  });

  const extensions: NamedFacet[] = [];
  const watchdogs: WatchdogFactory[] = [];
  const executorEntries: Record<string, ExecutorEntryOptions> = {};
  const messengerNames: string[] = [];
  const messengerIdentities: { entryId: string; name: string }[] = [];
  const triggers = new Map<string, TriggerAPI>();
  const webhooks = new Map<string, WebhookAPI>();
  const executorApis = new Map<string, ExecutorAPI>();
  const agents = new Map<string, AgentAPI>();
  let startJudge: { readonly entryId: string; readonly judge: StartJudge } | undefined;
  let completionJudge: { readonly entryId: string; readonly judge: CompletionJudge } | undefined;

  for (const entry of entries) {
    const { definition } = entry;
    if (definition.singleton) {
      if (singletons.has(definition.singleton)) throw new ConfigError("invalid", `extensions.${entry.entryId}: duplicate ${definition.singleton} entry`);
      singletons.add(definition.singleton);
    }
    const apis = created(entry, () => definition.create(entry.settings, servicesFor(entry)));
    builtEntryIds.add(entry.entryId);

    for (const point of entry.provides ?? []) {
      if (apis[point] === undefined) {
        throw new ConfigError("invalid", `extensions.${entry.entryId}.provides: "${point}" was not returned by ${entry.packageName}`);
      }
    }
    const provided = new Set<AttachPoint>(entry.provides ?? ATTACH_POINTS.filter((point) => apis[point] !== undefined));

    if ((entry.description !== undefined || entry.model !== undefined) && !provided.has("executor")) {
      throw new ConfigError("invalid", `extensions.${entry.entryId}: only an executor entry takes a description or a model`);
    }

    const trigger = provided.has("trigger") ? apis.trigger : undefined;
    const channel = provided.has("channel") ? apis.channel : undefined;
    const webhook = provided.has("webhook") ? apis.webhook : undefined;
    const executor = provided.has("executor") ? apis.executor : undefined;
    const agent = provided.has("agent") ? apis.agent : undefined;
    if (trigger !== undefined) triggers.set(entry.entryId, trigger);
    if (channel !== undefined) channels.set(entry.entryId, channel);
    if (webhook !== undefined) webhooks.set(entry.entryId, webhook);
    if (executor !== undefined) executorApis.set(entry.entryId, executor);
    if (agent !== undefined) {
      agents.set(entry.entryId, agent);
      extensions.push({ name: `${facetName(entry)}__agent`, facet: defineAgentFacet(agent.durable) });
    }

    // Judges are never gated by `provides` (ATTACH_POINTS has no "start"/"completion"): one decider each, never a race.
    if (apis.start !== undefined) {
      if (startJudge !== undefined) {
        throw new ConfigError("invalid", `extensions.${entry.entryId}: a second entry provides the start judge (already extensions.${startJudge.entryId})`);
      }
      startJudge = { entryId: entry.entryId, judge: apis.start };
    }
    if (apis.completion !== undefined) {
      if (completionJudge !== undefined) {
        throw new ConfigError("invalid", `extensions.${entry.entryId}: a second entry provides the completion judge (already extensions.${completionJudge.entryId})`);
      }
      completionJudge = { entryId: entry.entryId, judge: apis.completion };
    }

    // TriggerAPI and ChannelAPI are two separate interfaces (issue 04 splits today's fused MessengerExtension),
    // but a settings entry still contributes once to the Chord extension table (02): wrap whichever half (or both)
    // this entry provides into one SurfaceExtension, so the health board and hot-reload bookkeeping see one object
    // and `rt.trigger`/`rt.channel` (packages/core/src/runtime.ts) read it back apart.
    if (trigger !== undefined || channel !== undefined) {
      const surfaceName = trigger?.name ?? channel?.name ?? entry.entryId;
      const surface: SurfaceExtension = {
        kind: "surface",
        name: surfaceName,
        ...(trigger === undefined ? {} : { triggerApi: trigger }),
        ...(channel === undefined ? {} : { channelApi: channel }),
        health: () => [...(trigger?.health?.() ?? []), ...(channel?.health?.() ?? [])],
      };
      if (trigger !== undefined) messengerNames.push(entry.entryId);
      messengerIdentities.push({ entryId: entry.entryId, name: surfaceName });
      extensions.push({ name: facetName(entry), facet: definePivotExtensionFacet(surface, { entryId: entry.entryId }) });
    }

    if (executor !== undefined) {
      // Keyed by this entry's own id, never the extension's declared `name`: two entries of one package would
      // otherwise contribute under the same key and the second would silently win (02).
      executorEntries[entry.entryId] = {
        extension: entry.entryId,
        ...(entry.description === undefined ? {} : { description: entry.description }),
        ...(entry.model === undefined ? {} : { model: { provider: entry.model.provider, modelId: entry.model.model } }),
        maxSessions: executor.maxSessions,
      };
      extensions.push({ name: facetName(entry), facet: definePivotExtensionFacet(executor, { entryId: entry.entryId }) });
    }

    // Transitional (structure 01 answer 6): unconditioned by `provides`, carried as-is until issue 14 deletes
    // `extensions/watchdog`.
    if (apis.watchdog !== undefined) watchdogs.push(apis.watchdog);
  }

  if (config.defaultExecutor !== undefined && config.defaultExecutor !== BUILTIN_EXECUTOR_ID && executorApis.get(config.defaultExecutor) === undefined) {
    throw new ConfigError("invalid", `executors.default: names no executor entry`);
  }

  const homeChannelSetting = config.home?.channel;
  if (homeChannelSetting !== undefined && !channels.has(homeChannelSetting)) {
    throw new ConfigError("invalid", `home.channel: names no channel entry`);
  }
  // `config.home.channel`, else the single channel entry, else absent (a Thread with neither keeps answering in
  // plain text in Main, exactly as today).
  const homeChannel = homeChannelSetting ?? (channels.size === 1 ? [...channels.keys()][0] : undefined);

  return {
    extensions,
    executors: executorEntries,
    ...(config.defaultExecutor === undefined ? {} : { defaultExecutor: config.defaultExecutor }),
    builtinExecutor: {
      reportContract: "completion/1",
      workRoot: ticketWorkRoot(input.agentDir),
      agentHome: agentHomeOf(input.agentDir),
      ...(config.builtin?.maxTurns === undefined ? {} : { maxTurns: config.builtin.maxTurns }),
      ...(config.builtin?.model === undefined ? {} : { model: { provider: config.builtin.model.provider, modelId: config.builtin.model.model } }),
      ...(config.builtin?.thinking === undefined ? {} : { thinkingLevel: config.builtin.thinking }),
      ...(config.builtin?.extensions === undefined ? {} : { extensions: config.builtin.extensions }),
      // On by default, with no tool declarations in the section: `codemode: false` is the way to turn it off, and
      // the budget is there for a tool set too big to know from the declarations.
      ...(config.builtin?.codemode === false ? {} : { codemode: true, codemodeInlineBudget: config.builtin?.codemodeInlineBudget ?? 0 }),
    },
    messengers: messengerNames,
    watchdogs,
    identity: identityMapOf(config.entries, messengerIdentities),
    triggers,
    channels,
    webhooks,
    executorApis,
    agents,
    judges: {
      ...(startJudge === undefined ? {} : { start: startJudge.judge }),
      ...(completionJudge === undefined ? {} : { completion: completionJudge.judge }),
    },
    ...(homeChannel === undefined ? {} : { homeChannel }),
  };
}
