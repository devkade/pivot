import type { Schema } from "@earendil-works/pi-schema";
import type { Extension } from "@earendil-works/pi-durable";
import type { Clock } from "./clock.ts";
import type { EntryId } from "./entry.ts";
import type { ExecutorExtension, MessengerExtension, PivotExtensionKind } from "./extension.ts";
import type { ThreadKey } from "./thread.ts";
import type { WatchdogFactory } from "./watchdog-reader.ts";

// What one extension entry may ask of another entry's messenger. Only SDK-typed members, never the extension's own settings.
export interface MessengerRef {
  // The Thread this messenger posts notices into. The messenger owns the key format.
  homeThread(): ThreadKey;
}

// The host's services to one extension entry. There is deliberately no accessor for the whole config: an extension sees its own
// `settings` slice (the argument of `create`) and what is listed here.
export interface HostServices {
  // The deployment's instance name (config root `instance`).
  readonly instance: string;
  // The zone the deployment shows times in (config root `timeZone`, "UTC" when unset or unreadable). An extension that writes a
  // time into text a person reads renders it with `formatTime(ms, services.timeZone)`.
  readonly timeZone: string;
  // This entry's id in the config's `extensions` map: the entry's identity (02), never the package or the extension's
  // own declared name.
  readonly entryId: EntryId;
  // Directory under which Executors keep their work and shell home. The host owns file locations.
  readonly agentDir: string;
  // The messenger built for config entry `entryId`; throws when the entry does not exist, is not a messenger, or is
  // not built yet (the host builds executors, then messengers, then watchdogs).
  messenger(entryId: string): MessengerRef;
  readonly clock: Clock;
}

// An Executor is an extension plus, when it declares agentProfile, the Durable extension its conversation selects by name.
export interface ExecutorInstance {
  readonly extension: ExecutorExtension;
  readonly durable?: Extension;
}

// One line of the operator's offline configuration check.
export interface CheckResult {
  readonly ok: boolean;
  // Starts with the settings path it concerns, relative to the entry (`settings.botId: ...`); the host prefixes
  // `extensions.<entryId>.`. Never holds a secret or a settings value.
  readonly message: string;
}

interface DefinitionOf<K extends PivotExtensionKind, S, I> {
  readonly kind: K;
  // A pi-schema schema. The host validates `extensions.<entryId>.settings` against it; the extension owns it.
  readonly settingsSchema: Schema<S>;
  create(settings: S, services: HostServices): I;
  // Optional offline check of the entry's settings against the machine (no network, no connection, nothing started). It runs
  // after the settings passed the schema; `services.messenger` is not available.
  check?(settings: S, services: HostServices): Promise<readonly CheckResult[]>;
}

// What an extension package exports as `pivotExtension`. The instance depends on the kind: a messenger extension, an Executor
// instance, or (for a Watchdog) a factory the host calls with a reader on every open.
export type PivotExtensionDefinition<S = unknown> =
  | DefinitionOf<"messenger", S, MessengerExtension>
  | DefinitionOf<"executor", S, ExecutorInstance>
  | DefinitionOf<"watchdog", S, WatchdogFactory>;

export type ExtensionInstance = MessengerExtension | ExecutorInstance | WatchdogFactory;

const KINDS: ReadonlySet<string> = new Set<PivotExtensionKind>(["messenger", "executor", "watchdog"]);

export function definePivotExtensionDefinition<S>(definition: PivotExtensionDefinition<S>): PivotExtensionDefinition<S> {
  const candidate = definition as { kind?: unknown; settingsSchema?: unknown; create?: unknown; check?: unknown } | null;
  if (typeof candidate !== "object" || candidate === null) {
    throw new TypeError("Pivot extension definition must be an object");
  }
  if (typeof candidate.kind !== "string" || !KINDS.has(candidate.kind)) {
    throw new TypeError(`Pivot extension definition kind must be one of ${[...KINDS].join(", ")}`);
  }
  if (typeof candidate.settingsSchema !== "object" || candidate.settingsSchema === null) {
    throw new TypeError("Pivot extension definition settingsSchema must be a schema object");
  }
  if (typeof candidate.create !== "function") {
    throw new TypeError("Pivot extension definition create must be a function");
  }
  if (candidate.check !== undefined && typeof candidate.check !== "function") {
    throw new TypeError("Pivot extension definition check must be a function");
  }
  return definition;
}
