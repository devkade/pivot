import type { Schema } from "@earendil-works/pi-schema";
import type { Clock } from "./clock.ts";
import type { EntryId } from "./entry.ts";
import type { ExtensionAPIs } from "./attach-points.ts";
import type { ThreadKey } from "./thread.ts";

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
  // HOME of every Executor shell: tool caches, outside any Ticket's work directory. A tool that starts a process reads
  // it from here rather than deriving it, because the host owns the layout.
  readonly agentHome: string;
  // The agent's own skills directory (`agent/skills` under the agent home). The host owns the layout, so an entry that
  // lists skills is handed the path instead of deriving one.
  readonly skillsDir: string;
  // The messenger built for config entry `entryId`; throws when the entry does not exist, is not a messenger, or is
  // not built yet (entries build in settings order; an entry may only ask for one declared earlier in the file).
  messenger(entryId: string): MessengerRef;
  readonly clock: Clock;
}

// One line of the person's offline configuration check.
export interface CheckResult {
  readonly ok: boolean;
  // Starts with the settings path it concerns, relative to the entry (`settings.botId: ...`); the host prefixes
  // `extensions.<entryId>.`. Never holds a secret or a settings value.
  readonly message: string;
}

// What an extension package exports as `pivotExtension`. One settings schema; `create` returns only the attach
// points this package implements (ExtensionAPIs), and the entry's own `provides` (config.ts) selects among them.
// Replaces the old per-kind definition: a single package may fuse several attach points (a messenger is both a
// trigger and a channel), so one static `kind` no longer fits.
export interface PivotExtensionDefinition<S = unknown> {
  // A pi-schema schema. The host validates `extensions.<entryId>.settings` against it; the extension owns it.
  readonly settingsSchema: Schema<S>;
  create(settings: S, services: HostServices): ExtensionAPIs;
  // Optional offline check of the entry's settings against the machine (no network, no connection, nothing started). It runs
  // after the settings passed the schema; `services.messenger` is not available.
  check?(settings: S, services: HostServices): Promise<readonly CheckResult[]>;
  // Set when the package is deprecated: one sentence a person reads, saying what to use instead. The package still loads
  // and works; the host logs it at start for each enabled entry, and `check-config` and `setup` print it.
  readonly deprecated?: string;
}

export function definePivotExtensionDefinition<S>(definition: PivotExtensionDefinition<S>): PivotExtensionDefinition<S> {
  const candidate = definition as { settingsSchema?: unknown; create?: unknown; check?: unknown; deprecated?: unknown } | null;
  if (typeof candidate !== "object" || candidate === null) {
    throw new TypeError("Pivot extension definition must be an object");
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
  if (candidate.deprecated !== undefined && (typeof candidate.deprecated !== "string" || candidate.deprecated.length === 0)) {
    throw new TypeError("Pivot extension definition deprecated must be a non-empty string");
  }
  return definition;
}
