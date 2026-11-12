// The page's Extensions panel (`.scratch/agent-entries/issues/04`): it lists the settings file's extension entries and
// switches two things on one of them, `enabled` and the `scope` an agent entry serves. Nothing else in the file is the
// panel's to edit, so a slip on the page can only turn an entry off or move it between roles, never break a setting.
//
// A change is checked by the same loader a boot runs, on a copy of the file, before the file itself is touched; the
// previous file is copied to the backups directory first and the new one replaces it in one rename. The running process
// keeps what it composed: which bundle an agent entry joins is fixed when Pivot opens, so the change applies through a
// new process (the supervisor's swap), and the panel says so instead of pretending it is live.
import { chmod, copyFile, mkdir, open, readFile, realpath, rename, rm, stat } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { compile } from "@earendil-works/pi-schema";
import { DEFAULT_AGENT_ENTRIES, withDefaultAgentEntries } from "./agent-entries.ts";
import { ConfigError, loadExtensionEntries } from "./config.ts";

export const SCOPES = ["both", "main", "executor"] as const;
export type Scope = (typeof SCOPES)[number];

export interface EntryRow {
  readonly id: string;
  readonly package: string;
  readonly enabled: boolean;
  // The scope the entry's settings name. Absent: the settings name none, and the package's own default applies.
  readonly scope?: Scope;
  // The scopes the package's settings schema accepts for this entry; empty when it has no `scope` setting.
  readonly scopes: readonly Scope[];
  // True when the settings file names no such entry and the host supplies it (agent-entries.ts).
  readonly builtin: boolean;
}

export interface EntryChange {
  readonly enabled?: boolean;
  readonly scope?: Scope;
}

// `swapping`: the supervisor was asked for a new process (it still runs its gate and honours deploy's pause marker). `restart`: no supervisor runs this process; the change waits
// for the next start. `unchanged`: the entry already was as asked, and the file was not touched.
export type Applied = "swapping" | "restart" | "unchanged";

export interface EntriesPanel {
  list(): Promise<readonly EntryRow[]>;
  set(id: string, change: EntryChange): Promise<{ readonly entry: EntryRow; readonly applied: Applied }>;
}

export class EntryChangeError extends Error {
  readonly code: "invalid_input" | "not_found";
  constructor(code: "invalid_input" | "not_found", message: string) {
    super(message);
    this.name = "EntryChangeError";
    this.code = code;
  }
}

export interface EntriesPanelDeps {
  readonly path: string;
  readonly backupDir: string;
  // The boot's own check of a settings file at `path` (load, compose, the agent bundles). Throws on a file a boot refuses.
  readonly validate: (path: string) => Promise<void>;
  // Asks for the new process the change needs. Called after the file is written.
  readonly apply: (reason: string) => Exclude<Applied, "unchanged">;
  readonly importPackage?: (specifier: string) => Promise<unknown>;
  readonly now?: () => Date;
}

type RawEntry = { package: string; settings?: unknown; enabled?: boolean } & Record<string, unknown>;
type RawRoot = { extensions?: Record<string, RawEntry> } & Record<string, unknown>;

const isScope = (value: unknown): value is Scope => typeof value === "string" && (SCOPES as readonly string[]).includes(value);

export function createEntriesPanel(deps: EntriesPanelDeps): EntriesPanel {
  const importPackage = deps.importPackage ?? ((specifier: string) => import(specifier));
  const now = deps.now ?? (() => new Date());
  // One change at a time: two clicks never read the same file and both write it.
  let queue: Promise<unknown> = Promise.resolve();

  const readRoot = async (): Promise<RawRoot> => JSON.parse(await readFile(deps.path, "utf8")) as RawRoot;

  async function rows(root: RawRoot): Promise<EntryRow[]> {
    const configured = root.extensions ?? {};
    const merged = withDefaultAgentEntries(configured as Record<string, { package: string; settings: unknown }>) as Record<string, RawEntry>;
    const loaded = await loadExtensionEntries(merged as never, deps.path, importPackage);
    return loaded.map((entry) => {
      const schema = entry.definition.settingsSchema as { properties?: Record<string, unknown> };
      const settings = (entry.settings ?? {}) as Record<string, unknown>;
      const validate = compile(entry.definition.settingsSchema);
      const scopes = schema.properties?.scope === undefined ? [] : SCOPES.filter((scope) => validate.check({ ...settings, scope }));
      return {
        id: entry.entryId,
        package: entry.packageName,
        enabled: entry.enabled !== false,
        ...(isScope(settings.scope) ? { scope: settings.scope } : {}),
        scopes,
        builtin: configured[entry.entryId] === undefined && DEFAULT_AGENT_ENTRIES[entry.entryId] !== undefined,
      };
    });
  }

  async function change(id: string, request: EntryChange): Promise<{ entry: EntryRow; applied: Applied }> {
    const root = await readRoot();
    const before = (await rows(root)).find((row) => row.id === id);
    if (before === undefined) throw new EntryChangeError("not_found", `no extension entry ${id}`);
    if (request.scope !== undefined && !before.scopes.includes(request.scope)) {
      throw new EntryChangeError("invalid_input", `${id} takes no scope ${request.scope}${before.scopes.length === 0 ? " (it has no scope setting)" : ""}`);
    }
    const current: RawEntry = root.extensions?.[id] ?? { ...(DEFAULT_AGENT_ENTRIES[id] as RawEntry) };
    const next: RawEntry = { ...current };
    if (request.enabled === true) delete next.enabled;
    if (request.enabled === false) next.enabled = false;
    if (request.scope !== undefined) next.settings = { ...((current.settings ?? {}) as object), scope: request.scope };
    if ((request.enabled ?? before.enabled) === before.enabled && (request.scope ?? before.scope) === before.scope) return { entry: before, applied: "unchanged" };

    const nextRoot: RawRoot = { ...root, extensions: { ...(root.extensions ?? {}), [id]: next } };
    const text = `${JSON.stringify(nextRoot, null, 2)}\n`;
    // The file itself, not a link to it: the rename below replaces what it names.
    const target = await realpath(deps.path);
    const mode = (await stat(target)).mode & 0o777;
    const candidate = join(dirname(target), `.${basename(target)}.panel-${process.pid}.tmp`);
    let entry: EntryRow;
    try {
      await rm(candidate, { force: true });
      const handle = await open(candidate, "wx", mode);
      try {
        await handle.writeFile(text);
        await handle.sync();
      } finally {
        await handle.close();
      }
      await chmod(candidate, mode);
      try {
        await deps.validate(candidate);
      } catch (error) {
        const detail = error instanceof ConfigError || error instanceof Error ? error.message.replaceAll(candidate, deps.path) : "the settings would not load";
        throw new EntryChangeError("invalid_input", `the change was not written: ${detail}`);
      }
      // Read before the rename, so nothing after it can fail between the new file and the request for a new process.
      entry = (await rows(nextRoot)).find((row) => row.id === id)!;
      await mkdir(deps.backupDir, { recursive: true, mode: 0o700 });
      const stamp = now().toISOString().replaceAll(":", "-");
      await copyFile(target, join(deps.backupDir, `config-${stamp}.json`));
      await rename(candidate, target);
    } finally {
      await rm(candidate, { force: true });
    }
    const what = [request.enabled === undefined ? undefined : request.enabled ? "on" : "off", request.scope === undefined ? undefined : `scope ${request.scope}`]
      .filter(Boolean)
      .join(", ");
    return { entry, applied: deps.apply(`the page changed extension entry ${id} (${what})`) };
  }

  return {
    list: async () => rows(await readRoot()),
    set(id, request) {
      const run = queue.then(() => change(id, request));
      queue = run.catch(() => undefined);
      return run;
    },
  };
}
