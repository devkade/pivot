import type { Schema } from "@earendil-works/pi-schema";
import type { Extension } from "@earendil-works/pi-durable";
import type { Clock } from "./clock.ts";
import type { ExecutorPlugin, MessengerPlugin, PivotPluginKind } from "./plugin.ts";
import type { ThreadKey } from "./thread.ts";
import type { WatchdogFactory } from "./watchdog-reader.ts";

// What one plugin entry may ask of another entry's messenger. Only SDK-typed members, never the plugin's own settings.
export interface MessengerRef {
  // The Thread this messenger posts notices into. The messenger owns the key format.
  homeThread(): ThreadKey;
}

// The host's services to one plugin entry. There is deliberately no accessor for the whole config: a plugin sees its own
// `settings` slice (the argument of `create`) and what is listed here.
export interface HostServices {
  // The deployment's instance name (config root `instance`).
  readonly instance: string;
  // This entry's id in the config's `plugins` map.
  readonly entryId: string;
  // Directory under which Executors keep their work and shell home. The host owns file locations.
  readonly agentDir: string;
  // The secret stored under `name` in Pivot's credential file. `name` comes from the plugin's own settings; rejects when
  // the credential file has no such item. The host never learns which platform the secret is for.
  credential(name: string): Promise<string>;
  // The messenger built for config entry `entryId`; throws when the entry does not exist, is not a messenger, or is
  // not built yet (the host builds executors, then messengers, then watchdogs).
  messenger(entryId: string): MessengerRef;
  readonly clock: Clock;
}

// An Executor is a plugin plus, when it declares agentProfile, the Durable extension its conversation selects by name.
export interface ExecutorInstance {
  readonly plugin: ExecutorPlugin;
  readonly durable?: Extension;
}

interface DefinitionOf<K extends PivotPluginKind, S, I> {
  readonly kind: K;
  // A pi-schema schema. The host validates `plugins.<entryId>.settings` against it; the plugin owns it.
  readonly settingsSchema: Schema<S>;
  create(settings: S, services: HostServices): I;
}

// What a plugin package exports as `pivotPlugin`. The instance depends on the kind: a messenger plugin, an Executor
// instance, or (for a Watchdog) a factory the host calls with a reader on every open.
export type PivotPluginDefinition<S = unknown> =
  | DefinitionOf<"messenger", S, MessengerPlugin>
  | DefinitionOf<"executor", S, ExecutorInstance>
  | DefinitionOf<"watchdog", S, WatchdogFactory>;

export type PluginInstance = MessengerPlugin | ExecutorInstance | WatchdogFactory;

const KINDS: ReadonlySet<string> = new Set<PivotPluginKind>(["messenger", "executor", "watchdog"]);

export function definePivotPluginDefinition<S>(definition: PivotPluginDefinition<S>): PivotPluginDefinition<S> {
  const candidate = definition as { kind?: unknown; settingsSchema?: unknown; create?: unknown } | null;
  if (typeof candidate !== "object" || candidate === null) {
    throw new TypeError("Pivot plugin definition must be an object");
  }
  if (typeof candidate.kind !== "string" || !KINDS.has(candidate.kind)) {
    throw new TypeError(`Pivot plugin definition kind must be one of ${[...KINDS].join(", ")}`);
  }
  if (typeof candidate.settingsSchema !== "object" || candidate.settingsSchema === null) {
    throw new TypeError("Pivot plugin definition settingsSchema must be a schema object");
  }
  if (typeof candidate.create !== "function") {
    throw new TypeError("Pivot plugin definition create must be a function");
  }
  return definition;
}
