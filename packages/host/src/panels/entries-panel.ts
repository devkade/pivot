// The Extensions panel edits enabled and scope. First activation can also bind a bundled entry to a channel.
//
// A change is checked by the same loader a boot runs, on a copy of the file, before the file itself is touched, and is
// written through the one settings writer the Models view shares (settings-file.ts). The running process
// keeps what it composed: which bundle an agent entry joins is fixed when Pivot opens, so the change applies through a
// new process (the supervisor's swap), and the panel says so instead of pretending it is live.
import { isDeepStrictEqual } from "node:util";
import { compile } from "@earendil-works/pi-schema";
import { BUNDLED_ENTRIES, DEFAULT_AGENT_ENTRIES, packageIdentity } from "../agent-entries.ts";
import { composeFromConfig, type Composed } from "../compose.ts";
import { loadConfigSnapshot, type LoadedConfig } from "../config.ts";
import { ConfigError } from "../config-error.ts";
import { AGENT_DIR } from "../paths.ts";
import { SettingsRefused, type SettingsFile } from "../settings-file.ts";

/** The scopes an agent entry may serve: both roles, Main only, or an Executor only. */
export const SCOPES = ["both", "main", "executor"] as const;
/** One of `SCOPES`: the role an agent entry's tools reach. */
export type Scope = (typeof SCOPES)[number];

interface EntryRow {
  readonly id: string;
  readonly package: string;
  readonly enabled: boolean;
  // The scope the entry's settings name, or else the default the package's schema gives it. Absent: neither names one.
  readonly scope?: Scope;
  // The scopes the package's settings schema accepts for this entry; empty when it has no `scope` setting.
  readonly scopes: readonly Scope[];
  // True when the settings file names no such entry and the host supplies it (agent-entries.ts).
  readonly builtin: boolean;
  readonly setup?: "messenger" | "notify" | "notifications";
  readonly preferences?: Record<string, unknown>;
  // For notify setup, absent means discovery failed. An empty list means no channel is enabled.
  readonly channels?: readonly string[];
}

/** Only a new notification source takes a channel id. Existing settings survive every toggle. */
export interface EntryChange {
  readonly enabled?: boolean;
  readonly scope?: Scope;
  readonly notify?: string;
  readonly preferences?: Record<string, unknown>;
}

// `swapping`: the supervisor was asked for a new process (it still runs its gate and honours deploy's pause marker). `restart`: no supervisor runs this process; the change waits
// for the next start. `unchanged`: the entry already was as asked, and the file was not touched.
/** What writing a change cost: a new process, the next start, or nothing because the entry was already as asked. */
export type Applied = "swapping" | "restart" | "unchanged";

/** The page's Extensions view: it lists the settings file's entries and changes one entry's `enabled` or `scope`. */
export interface EntriesPanel {
  list(): Promise<readonly EntryRow[]>;
  set(id: string, change: EntryChange): Promise<{ readonly entry: EntryRow; readonly applied: Applied }>;
}

/** A refused panel write, carrying the answer its route gives: `invalid_input` or `not_found`. */
export class EntryChangeError extends Error {
  readonly code: "invalid_input" | "not_found";
  constructor(code: "invalid_input" | "not_found", message: string) {
    super(message);
    this.name = "EntryChangeError";
    this.code = code;
  }
}

interface EntriesPanelDeps {
  // The settings file and its one writer, shared with the Models view so their edits never overwrite each other.
  readonly settings: SettingsFile;
  // The boot's own check of a settings file at `path` (load, compose, the agent bundles). Throws on a file a boot refuses.
  readonly validate: (path: string) => Promise<void>;
  // Asks for the new process the change needs. Called after the file is written.
  readonly apply: (reason: string) => Exclude<Applied, "unchanged">;
  readonly importPackage?: (specifier: string) => Promise<unknown>;
  readonly compose?: (config: LoadedConfig) => Composed;
}

type RawEntry = { package: string; settings: unknown; enabled?: boolean } & Record<string, unknown>;
type RawRoot = { extensions?: Record<string, RawEntry> } & Record<string, unknown>;

const isScope = (value: unknown): value is Scope => typeof value === "string" && (SCOPES as readonly string[]).includes(value);

// A scope the settings leave out is the one the package's schema names as its default, when it names one.
const scopeOf = (named: unknown, schemaDefault: unknown): { scope?: Scope } =>
  isScope(named) ? { scope: named } : isScope(schemaDefault) ? { scope: schemaDefault } : {};

/** Builds the Extensions view over one settings file, refusing any change a boot of that file would refuse. */
export function createEntriesPanel(deps: EntriesPanelDeps): EntriesPanel {
  const file = deps.settings;
  const readRoot = async (): Promise<RawRoot> => (await file.read()) as RawRoot;

  async function rows(root: RawRoot, includeSetup = true): Promise<EntryRow[]> {
    const configured = root.extensions ?? {};
    const config = await loadConfigSnapshot(root, file.path, deps.importPackage);
    const loaded = config.entries;
    const result: EntryRow[] = loaded.map((entry) => {
      const schema = entry.definition.settingsSchema as { properties?: Record<string, { default?: unknown } | undefined> };
      const settings = (entry.settings ?? {}) as Record<string, unknown>;
      const validate = compile(entry.definition.settingsSchema);
      const scopes = schema.properties?.scope === undefined ? [] : SCOPES.filter((scope) => validate.check({ ...settings, scope }));
      return {
        id: entry.entryId,
        package: entry.packageName,
        enabled: entry.enabled !== false,
        ...(packageIdentity(entry.packageName) === packageIdentity(BUNDLED_ENTRIES.notifications.package)
          ? { setup: "notifications" as const, preferences: settings } : {}),
        ...scopeOf(settings.scope, schema.properties?.scope?.default),
        scopes,
        builtin: configured[entry.entryId] === undefined && DEFAULT_AGENT_ENTRIES[entry.entryId] !== undefined,
      };
    });
    if (!includeSetup) return result;
    const packages = new Set(loaded.map((entry) => packageIdentity(entry.packageName)));
    // A file edited outside the panel can have a broken reference. Keep its toggles usable for repair.
    let channels: readonly string[] | undefined;
    try {
      const composed = deps.compose?.(config) ?? composeFromConfig({ config, agentDir: AGENT_DIR });
      channels = [...composed.channels.keys()];
    } catch (error) {
      if (!(error instanceof ConfigError)) throw error;
    }
    for (const [base, item] of Object.entries(BUNDLED_ENTRIES)) {
      if (!("setup" in item) || packages.has(packageIdentity(item.package))) continue;
      let id = base;
      for (let suffix = 2; Object.hasOwn(configured, id); suffix++) id = `${base}-${suffix}`;
      result.push({ id, ...item, enabled: false, builtin: true, scopes: [], ...(item.setup === "notify" && channels !== undefined ? { channels } : {}) });
    }
    return result;
  }

  async function change(id: string, request: EntryChange): Promise<{ entry: EntryRow; applied: Applied }> {
    // Read with the text and target this write expects to find again when it publishes: an editor saving the file while
    // the candidate is checked must cost the request, not its setting.
    const { root: raw, snapshot } = await file.readSnapshot();
    const root = raw as RawRoot;
    const before = (await rows(root)).find((row) => row.id === id);
    if (before === undefined) throw new EntryChangeError("not_found", `no extension entry ${id}`);
    if (request.scope !== undefined && !before.scopes.includes(request.scope)) {
      throw new EntryChangeError("invalid_input", `${id} takes no scope ${request.scope}${before.scopes.length === 0 ? " (it has no scope setting)" : ""}`);
    }
    if (request.notify !== undefined && (before.setup !== "notify" || request.enabled !== true)) {
      throw new EntryChangeError("invalid_input", "notify is only accepted when setting up a new notification source");
    }
    let current = root.extensions?.[id] ?? DEFAULT_AGENT_ENTRIES[id];
    if (request.preferences !== undefined && before.setup !== "notifications") throw new EntryChangeError("invalid_input", "this entry has no notification preferences");
    if (!current && before.setup === "notifications" && request.enabled) current = { package: before.package, settings: {} };
    if (current === undefined) {
      if (request.enabled !== true) return { entry: before, applied: "unchanged" };
      if (before.setup === "messenger") throw new EntryChangeError("invalid_input", "run messenger setup first");
      const channels = before.channels;
      if (!channels) throw new EntryChangeError("invalid_input", "repair the extension configuration before selecting a notification channel");
      const notify = request.notify ?? (channels.length === 1 ? channels[0] : undefined);
      if (notify === undefined || !channels.includes(notify)) throw new EntryChangeError("invalid_input", "select an enabled messenger channel");
      current = { package: before.package, settings: { notify } };
    }
    const next: RawEntry = { ...current };
    if (request.enabled === true) delete next.enabled;
    if (request.enabled === false) next.enabled = false;
    if (request.scope !== undefined) next.settings = { ...((current.settings ?? {}) as object), scope: request.scope };
    if (request.preferences) next.settings = { ...(current.settings as object), ...request.preferences };
    if ((!request.preferences || isDeepStrictEqual(current.settings, next.settings)) && (request.enabled ?? before.enabled) === before.enabled && (request.scope ?? before.scope) === before.scope) return { entry: before, applied: "unchanged" };

    const nextRoot: RawRoot = { ...root, extensions: { ...(root.extensions ?? {}), [id]: next } };
    let entry: EntryRow | undefined;
    // `ready` reads the row before the rename, so nothing after it can fail between the new file and the request for a
    // new process.
    await file.replace(nextRoot, deps.validate, {
      expected: snapshot,
      // Validation already composed the candidate. Its saved row needs no setup choices.
      ready: async () => {
        entry = (await rows(nextRoot, false)).find((row) => row.id === id)!;
      },
    });
    const what = [request.enabled === undefined ? undefined : request.enabled ? "on" : "off", request.scope === undefined ? undefined : `scope ${request.scope}`]
      .filter(Boolean)
      .join(", ");
    return { entry: entry!, applied: deps.apply(`the page changed extension entry ${id} (${what})`) };
  }

  return {
    list: async () => rows(await readRoot()),
    set: (id, request) => file.exclusive(() => change(id, request)).catch((error: unknown) => {
      if (error instanceof SettingsRefused) throw new EntryChangeError("invalid_input", `the change was not written: ${error.message}`);
      throw error;
    }),
  };
}
