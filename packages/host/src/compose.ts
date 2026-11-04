import type { CredentialStore } from "@earendil-works/pi-ai";
import { systemClock, type Clock, type HostServices, type MessengerPlugin, type WatchdogFactory } from "@pivot/plugin-sdk";
import { definePivotPluginFacet } from "@pivot/plugin-sdk/chord";
import { AuthError, credentialReader } from "./auth.ts";
import { ConfigError, type LoadedConfig, type LoadedEntry } from "./config.ts";
import type { NamedFacet } from "./registry.ts";

export interface ComposeInput {
  readonly config: LoadedConfig;
  readonly credentials: CredentialStore;
  readonly agentDir: string;
  readonly clock?: Clock;
  // Lets a diagnostic script observe a messenger without the host knowing which platform it is.
  readonly wrapMessenger?: (entryId: string, plugin: MessengerPlugin) => MessengerPlugin;
}

export interface Composed {
  readonly plugins: readonly NamedFacet[];
  readonly executor: string;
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
    const safe = error instanceof HostServiceError || error instanceof AuthError;
    throw new ConfigError("plugin", `plugins.${entry.entryId}: ${safe ? error.message : `the plugin failed to start (${error instanceof Error ? error.name : "error"})`}`);
  }
}

// Maps each entry to what the core takes: exactly one Executor, at least one messenger, any number of Watchdogs.
// Executors are built first, then messengers, then Watchdogs, so a Watchdog can ask for a messenger's home thread.
export function composeFromConfig(input: ComposeInput): Composed {
  const { config } = input;
  const entries = config.entries;
  const ofKind = (kind: LoadedEntry["definition"]["kind"]) => entries.filter((entry) => entry.definition.kind === kind);
  const executors = ofKind("executor");
  if (executors.length !== 1) {
    throw new ConfigError("invalid", `plugins: exactly one executor entry is required, found ${executors.length}`);
  }
  if (ofKind("messenger").length === 0) {
    throw new ConfigError("invalid", "plugins: at least one messenger entry is required");
  }
  const readCredential = credentialReader(input.credentials);
  const kinds = new Map(entries.map((entry) => [entry.entryId, entry.definition.kind]));
  const messengers = new Map<string, MessengerPlugin>();

  const servicesFor = (entry: LoadedEntry): HostServices => ({
    instance: config.instance,
    entryId: entry.entryId,
    agentDir: input.agentDir,
    clock: input.clock ?? systemClock,
    async credential(name) {
      try {
        return await readCredential(name);
      } catch (error) {
        if (error instanceof AuthError && error.code === "no_credential") {
          throw new AuthError("no_credential", `plugins.${entry.entryId}: no api_key credential "${name}" in the credential file; run setup`);
        }
        throw error;
      }
    },
    messenger(entryId) {
      const kind = kinds.get(entryId);
      if (kind === undefined) throw new HostServiceError(`plugin entry "${entryId}" does not exist`);
      if (kind !== "messenger") throw new HostServiceError(`plugin entry "${entryId}" is not a messenger`);
      const built = messengers.get(entryId);
      if (built === undefined) throw new HostServiceError(`messenger entry "${entryId}" is not built yet`);
      return built;
    },
  });

  const plugins: NamedFacet[] = [];
  const watchdogs: WatchdogFactory[] = [];
  let executorName = "";
  const messengerNames: string[] = [];

  for (const entry of executors) {
    const { definition } = entry;
    if (definition.kind !== "executor") continue;
    const instance = created(entry, () => definition.create(entry.settings, servicesFor(entry)));
    executorName = instance.plugin.name;
    plugins.push({ name: entry.packageName, facet: definePivotPluginFacet(instance.plugin, instance.durable ? { durable: instance.durable } : {}) });
  }
  for (const entry of ofKind("messenger")) {
    const { definition } = entry;
    if (definition.kind !== "messenger") continue;
    const built = created(entry, () => definition.create(entry.settings, servicesFor(entry)));
    const plugin = input.wrapMessenger?.(entry.entryId, built) ?? built;
    messengers.set(entry.entryId, plugin);
    messengerNames.push(plugin.name);
    plugins.push({ name: entry.packageName, facet: definePivotPluginFacet(plugin) });
  }
  for (const entry of ofKind("watchdog")) {
    const { definition } = entry;
    if (definition.kind !== "watchdog") continue;
    watchdogs.push(created(entry, () => definition.create(entry.settings, servicesFor(entry))));
  }
  return { plugins, executor: executorName, messengers: messengerNames, watchdogs };
}
