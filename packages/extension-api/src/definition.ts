import type { ImageProcessor } from "@earendil-works/pi-durable/tools";
import type { Schema } from "@earendil-works/pi-schema";
import type { ViewCatalog } from "./browser.ts";
import type { Clock } from "./clock.ts";
import type { EntryId } from "./entry.ts";
import { CONTRACT_VERSIONS, type ExtensionContracts, type ExtensionAPIs } from "./attach-points.ts";
import type { ThreadKey } from "./thread.ts";

// What one extension entry may ask of another entry's messenger. Only SDK-typed members, never the extension's own settings.
export interface MessengerRef {
  // The Thread this messenger posts notices into. The messenger owns the key format.
  homeThread(): ThreadKey;
}

// The host's services to one extension entry. There is deliberately no accessor for the whole config: an extension sees its own
// `settings` slice (the argument of `create`) and what is listed here.
export interface HostServices {
  /** Read at delivery, once all entries have composed. Only public vocabulary crosses entries. */
  readonly viewCatalogs?: () => readonly ViewCatalog[];
  // The deployment's instance name (config root `instance`).
  readonly instance: string;
  /** Local console port, when serving, and an applicable update's opaque identity. */
  consolePort?(): number | undefined;
  availableUpdate?(): Promise<string | undefined>;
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
  // The pnpm store this host's own install came from, read from its `node_modules/.modules.yaml`. A shell that runs pnpm
  // is handed it as `pnpm_config_store_dir`, because pnpm otherwise resolves the store from the shell's HOME, which is
  // the agent home while the tree was installed from the person's. Absent: pnpm resolves its own default.
  readonly pnpmStoreDir?: string;
  // The messenger built for config entry `entryId`; throws when the entry does not exist, is not a messenger, or is
  // not built yet (entries build in settings order; an entry may only ask for one declared earlier in the file).
  messenger(entryId: string): MessengerRef;
  readonly clock: Clock;
  // The image processor a tool hands a large image to (`read`), built once per host process
  // (`executors.builtin.images`, on by default). Absent: an image within the model's limits passes through as it is, a
  // larger one is refused.
  readonly images?: ImageProcessor;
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
  /** Omission preserves the five original calling conventions. Independent of stored stateVersion. */
  readonly contracts?: ExtensionContracts;
  /** At most one enabled contributor may own this name, including aliases. */
  readonly singleton?: string;
  /** Change with the persisted store format. A different version requires a fresh process. */
  readonly stateVersion?: number;
  create(settings: S, services: HostServices): ExtensionAPIs;
  // Optional offline check of the entry's settings against the machine (no network, no connection, nothing started). It runs
  // after the settings passed the schema; `services.messenger` is not available.
  check?(settings: S, services: HostServices): Promise<readonly CheckResult[]>;
}

export function definePivotExtensionDefinition<S>(definition: PivotExtensionDefinition<S>): PivotExtensionDefinition<S> {
  const candidate = definition as { settingsSchema?: unknown; create?: unknown; check?: unknown } | null;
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
  const { contracts } = definition;
  if (contracts !== undefined) {
    if (contracts === null || typeof contracts !== "object" || Array.isArray(contracts) ||
        ![Object.prototype, null].includes(Object.getPrototypeOf(contracts))) {
      throw new TypeError("Pivot extension contracts must be a version map");
    }
    for (const key of Reflect.ownKeys(contracts)) {
      if (!Object.hasOwn(CONTRACT_VERSIONS, key) || contracts[key as keyof ExtensionContracts] !== CONTRACT_VERSIONS[key as keyof ExtensionContracts]) {
        throw new TypeError("Unsupported Pivot extension contract or version");
      }
    }
  }
  return definition;
}
