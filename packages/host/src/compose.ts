import { BUILTIN_EXECUTOR_ID, type BuiltinExecutorOptions, type ExecutorEntryOptions, type IdentityResolution } from "@pivot/core";
import {
  ATTACH_POINTS,
  CONTRACT_VERSIONS,
  DEFAULT_TIME_ZONE,
  definePivotExtensionDefinition,
  isViewAPI,
  entryId,
  systemClock,
  type AgentAPI,
  type AttachPoint,
  type ChannelAPI,
  type Clock,
  type CompletionJudge,
  type ExecutorAPI,
  type ExtensionAPIs,
  type HostServices,
  type StartJudge,
  type SurfaceExtension,
  type SurfaceLimits,
  type TriggerAPI,
  type ViewAPI,
  type WatchdogFactory,
  type WebhookAPI,
} from "@pivot/extension-api";
import { defineAgentFacet, definePivotExtensionFacet } from "@pivot/extension-api/chord";
import { contributionChecks } from "@pivot/extension-api/browser";
import { agentBundles } from "./agent-entries.ts";
import { BOUNDS } from "./server/request-fields.ts";
import { mountWebhooks, WebhookMountError } from "./server/webhooks.ts";
import type { LoadedConfig, LoadedEntry } from "./config.ts";
import { ConfigError } from "./config-error.ts";
import type { ImageProcessor } from "@earendil-works/pi-durable/tools";
import type { BuiltinExecutorConfig } from "./config.ts";
import type { NamedFacet } from "./registry.ts";
import { agentHomeOf, executorSkillsDirOf, ticketWorkRoot } from "./paths.ts";

interface ViewGrant {
  readonly packageName: string;
  readonly inputKinds: readonly string[];
}

export interface ComposeInput {
  // Host policy by entry. Reusing an id for a different package never transfers access to its facts.
  readonly viewGrants?: ReadonlyMap<string, ViewGrant>;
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
  readonly views: ReadonlyMap<string, ViewAPI>;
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

/** Kept in lockstep with Core by contribution-compose.test.ts. Host cannot import Core's surface internals. */
export const SURFACE_LIMITS: SurfaceLimits = { bytes: 64 * 1024, components: 128, depth: 8, dataNodes: 2_000 };
const limits = { ...BOUNDS, ...SURFACE_LIMITS };
/** Use the same bounds for each declaration, the entire registration set and every projection. */
export const viewChecks = contributionChecks(limits);

function selectPoints(entry: LoadedEntry, apis: ExtensionAPIs): Set<AttachPoint> {
  const { contracts } = entry.definition;
  const invalid = (key: string) => new ConfigError("invalid", `extensions.${entry.entryId}: invalid contribution ${key}`);
  if (!apis || typeof apis !== "object" || Array.isArray(apis)) throw invalid("create");
  for (const key of Object.keys(apis)) {
    if (!Object.hasOwn(CONTRACT_VERSIONS, key) && !["start", "completion", "watchdog"].includes(key)) throw invalid(key);
  }
  if (contracts !== undefined) {
    try {
      definePivotExtensionDefinition(entry.definition);
    } catch {
      throw invalid("contracts");
    }
    for (const key of Reflect.ownKeys(contracts)) {
      if (apis[key as keyof typeof CONTRACT_VERSIONS] == null) throw invalid(String(key));
    }
  }
  if (apis.view !== undefined && contracts?.view !== CONTRACT_VERSIONS.view) throw invalid("view");
  const selected = new Set<AttachPoint>();
  for (const point of entry.provides ?? ATTACH_POINTS.filter(point => apis[point] !== undefined)) {
    if (!ATTACH_POINTS.includes(point) || selected.has(point)) throw invalid(point);
    if (apis[point] == null) {
      throw new ConfigError("invalid", `extensions.${entry.entryId}.provides: "${point}" was not returned by ${entry.packageName}`);
    }
    selected.add(point);
  }
  if (selected.has("trigger") && typeof apis.trigger?.start !== "function") throw invalid("trigger");
  if (selected.has("channel") && (typeof apis.channel?.send !== "function" || typeof apis.channel.homeThread !== "function")) throw invalid("channel");
  if (selected.has("executor") && (typeof apis.executor?.start !== "function" || typeof apis.executor.deliver !== "function" || typeof apis.executor.stop !== "function")) throw invalid("executor");
  return selected;
}

function admittedView(entry: LoadedEntry, view: ViewAPI, grant: ViewGrant | undefined): ViewAPI {
  const invalid = new ConfigError("invalid", `extensions.${entry.entryId}: invalid or unauthorized view`);
  if (grant?.packageName !== entry.packageName || !isViewAPI(view, entryId(entry.entryId), limits)) throw invalid;
  const panels = (view.panels ?? []).map(({ key, inputKind, project }) => {
    if (!grant.inputKinds.includes(inputKind)) throw invalid;
    return { key, inputKind, project };
  });
  return { version: view.version, catalogs: structuredClone(view.catalogs), panels, slots: structuredClone(view.slots ?? []) };
}

/** The data counted against the combined budget and compared on reload, without projection callbacks. */
export function viewDeclarations(views: ReadonlyMap<string, ViewAPI>) {
  return [...views].map(([entry, view]) => ({
    entry, version: view.version, catalogs: view.catalogs, slots: view.slots ?? [],
    panels: (view.panels ?? []).map(({ key, inputKind }) => ({ key, inputKind })),
  }));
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
  const singletons = new Map<string, string>();
  const views = new Map<string, ViewAPI>();
  let publishedCatalogs: ViewAPI["catalogs"] = [];
  const catalogOwners = new Map<string, string>();
  const allEntryIds = new Set(entries.map((entry) => entry.entryId));
  const builtEntryIds = new Set<string>();
  // Built incrementally below, in settings order. `services.messenger` (B12's Watchdog, transitional) only ever
  // needs `homeThread()`, which ChannelAPI already carries: no separate map of fused messengers is needed.
  const channels = new Map<string, ChannelAPI>();

  const servicesFor = (entry: LoadedEntry): HostServices => ({
    viewCatalogs: () => structuredClone(publishedCatalogs),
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
    if (builtEntryIds.has(entry.entryId)) throw new ConfigError("invalid", `extensions.${entry.entryId}: duplicate entry`);
    if (definition.singleton) {
      const owner = singletons.get(definition.singleton);
      if (owner !== undefined) throw new ConfigError("invalid", `extensions.${entry.entryId}: duplicate ${definition.singleton} entry (already extensions.${owner})`);
      singletons.set(definition.singleton, entry.entryId);
    }
    const scope = (entry.settings as { scope?: unknown } | null)?.scope;
    const apis = created(entry, () => definition.create(entry.settings, servicesFor(entry)));
    builtEntryIds.add(entry.entryId);

    const provided = selectPoints(entry, apis);
    if (entry.provides === undefined && apis.view !== undefined) {
      const view = admittedView(entry, apis.view, input.viewGrants?.get(entry.entryId));
      for (const { id } of view.catalogs) {
        const owner = catalogOwners.get(id);
        if (owner !== undefined) throw new ConfigError("invalid", `extensions.${entry.entryId}: catalog ${id} already belongs to extensions.${owner}`);
        catalogOwners.set(id, entry.entryId);
      }
      views.set(entry.entryId, view);
    }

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
      if (agent.kind !== "agent" || !agent.durable?.name || !["main", "executor", "both"].includes(agent.scope) ||
          ((scope === "main" || scope === "executor") && scope !== agent.scope) ||
          (agent.subagents?.length && agent.scope !== "executor")) {
        throw new ConfigError("invalid", `extensions.${entry.entryId}: invalid agent scope`);
      }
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

  agentBundles(agents);
  try {
    mountWebhooks(webhooks);
  } catch (error) {
    if (error instanceof WebhookMountError) throw new ConfigError("invalid", error.message);
    throw error;
  }
  const declarations = viewDeclarations(views);
  const catalogs = declarations.flatMap(v => v.catalogs);
  if (!viewChecks.catalogs(catalogs) || !viewChecks.withinReadLimits(declarations) ||
      declarations.flatMap(v => v.panels).length > limits.components || declarations.flatMap(v => v.slots).length > limits.components) {
    throw new ConfigError("invalid", "extensions: combined view declarations exceed the limits");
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

  // No entry sees a partial declaration set during create, even when its provider came first.
  publishedCatalogs = catalogs;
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
    views,
    judges: {
      ...(startJudge === undefined ? {} : { start: startJudge.judge }),
      ...(completionJudge === undefined ? {} : { completion: completionJudge.judge }),
    },
    ...(homeChannel === undefined ? {} : { homeChannel }),
  };
}
