import { readFile } from "node:fs/promises";
import { basename, dirname, isAbsolute } from "node:path";
import { arr, bool, compile, int, lit, map, obj, oneOf, opt, str, unknown, type Static, type ValidationError } from "@earendil-works/pi-schema";
import { BUILTIN_EXECUTOR_ID } from "@pivot/core";
import { ATTACH_POINTS, DEFAULT_TIME_ZONE, isEntryId, isTimeZone } from "@pivot/extension-api";
import { definePivotExtensionDefinition, type AttachPoint, type PivotExtensionDefinition } from "@pivot/extension-api";
import { isDefaultAgentEntry, withDefaultAgentEntries } from "./agent-entries.ts";
import { MIGRATE_COMMAND } from "./home-layout.ts";
import { CONFIG_PATH } from "./paths.ts";

export const CONFIG_VERSION = 1;
// sysexits EX_CONFIG: the process manager sees a configuration failure, not a crash.
export const CONFIG_EXIT_CODE = 78;

export type ConfigErrorCode = "missing" | "unreadable" | "malformed" | "invalid" | "package" | "definition" | "secret_property" | "extension" | "prompts" | "layout";

// Identity is the entry id (02): reserved so a settings entry can never collide with a synthetic source the core itself
// emits for its own Triggers (the operator socket's, "user" since 03). `BUILTIN_EXECUTOR_ID` is reserved too, checked
// separately above so its refusal keeps naming the built-in Executor.
const RESERVED_ENTRY_IDS: ReadonlySet<string> = new Set(["user"]);

// Messages name the file or the JSON path and the problem, never a value from the file.
export class ConfigError extends Error {
  readonly code: ConfigErrorCode;
  constructor(code: ConfigErrorCode, message: string) {
    super(message);
    this.name = "ConfigError";
    this.code = code;
  }
}

export interface LoadedEntry {
  readonly entryId: string;
  readonly packageName: string;
  readonly definition: PivotExtensionDefinition;
  // `extensions.<entryId>.provides`. Absent: compose.ts takes every attach point `create` returned. Present:
  // only these; naming one `create` did not return is a ConfigError at compose time (structure 01 answer 10).
  readonly provides?: readonly AttachPoint[];
  // Validated against the definition's settingsSchema; this entry's slice only.
  readonly settings: unknown;
  // `extensions.<entryId>.enabled`. Absent or true: this entry composes as before (P11). false: it composes nothing;
  // compose.ts filters it out before building anything.
  readonly enabled?: boolean;
  // Executor entries only: what Main reads to choose this Executor (default: the extension's own), and the model its Tickets use
  // (default: models.executor).
  readonly description?: string;
  readonly model?: ModelChoice;
}

export interface LoadedConfig {
  readonly path: string;
  readonly instance: string;
  readonly entries: readonly LoadedEntry[];
  // The Executor entry new Tickets run on unless Main names another. Absent: the built-in Executor.
  readonly defaultExecutor?: string;
  // `executors.builtin`: the built-in Executor's own settings. Absent keys are the core's defaults.
  readonly builtin?: BuiltinExecutorConfig;
  // `main.codemode`: codemode in the Main Session (the experiment of .scratch/codemode/issues/02). Default off.
  readonly main: { readonly codemode: boolean; readonly codemodeInlineBudget?: number };
  readonly models: ModelsConfig;
  // The operator socket server. On unless the file says `"operator": {"enabled": false}`.
  readonly operator: { readonly enabled: boolean };
  // The host's own HTTP server: the API, the push slot and (once issue 11 moves the page) the console's routes.
  readonly server: ServerConfig;
  // `home.channel`: validated against the composed attach points at compose time (compose.ts), the way `executors.default` is.
  readonly home?: { readonly channel?: string };
  // `runtime`: tuning that only a restart applies. Absent keys are absent here: the core and Durable keep their defaults.
  readonly runtime: Static<typeof runtimeSchema>;
  // Prompt layers: each directory's AGENTS.md becomes an Executor prompt layer. Default: none. In the settings file this is
  // `prompts`; the older key `instructions` is still read as a deprecated alias.
  readonly prompts: { readonly projects: readonly string[] };
  // The zone every time in text a person or a model reads is rendered on (read tools, `status`, Watchdog notices).
  // Machine-readable times (state documents, logs, the operator's JSON) stay UTC. Default: UTC, unchanged text.
  readonly timeZone: string;
}

export interface LoadConfigOptions {
  readonly path?: string;
  readonly env?: Readonly<Record<string, string | undefined>>;
  // The specifier is data (the config's `package`), so the host reaches extensions only through this.
  readonly importPackage?: (specifier: string) => Promise<unknown>;
}

export function configPath(env: Readonly<Record<string, string | undefined>> = process.env): string {
  const override = env.PIVOT_CONFIG;
  return override !== undefined && override !== "" ? override : CONFIG_PATH;
}

const SECRET_PROPERTY = /^(token|secret|password|apikey)$/;

/** The thinking levels a settings file and an operator request may name, in Pi's own order. */
export const THINKING_LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;
// A model choice names a provider and a model of Pi's registry: pi-ai's built-in providers and Pi's models.json.
export const modelChoice = obj({ provider: str({ minLength: 1 }), model: str({ minLength: 1 }) });
// thinkingLevel is a tunable: omitted, it is "medium".
export const modelsSchema = obj({ main: modelChoice, executor: modelChoice, thinkingLevel: opt(oneOf(THINKING_LEVELS)) });

export type ModelsConfig = Static<typeof modelsSchema>;
export type ModelChoice = Static<typeof modelChoice>;

// The built-in Executor's settings (`.scratch/builtin-executor/issues/04`). `model` and `thinking` narrow the host's
// `models.executor` and `models.thinkingLevel` for this Executor's Tickets; `skills` names the directories to load and
// the shared ones to allow; `extensions` adds Durable extensions by name; `images` turns downscaling in `read` off;
// `codemode` is the experiment switch, off by default.
const builtinExecutorSchema = obj({
  model: opt(modelChoice),
  thinking: opt(oneOf(THINKING_LEVELS)),
  maxTurns: opt(int({ minimum: 1 })),
  skills: opt(
    obj({
      paths: opt(arr(str({ minLength: 1 }))),
      include: opt(arr(str({ minLength: 1 }))),
    }),
  ),
  extensions: opt(arr(str({ minLength: 1 }))),
  images: opt(bool()),
  codemode: opt(
    obj({
      enabled: opt(bool()),
      inlineBudget: opt(int({ minimum: 0, description: "Estimated tokens (characters / 4) the codemode section may spend listing tools for scripts. 0 lists none. Default 0 for Pivot's flat tool set." })),
    }),
  ),
});

// `default`: the Executor entry that new Tickets run on; omitted, the built-in Executor.
// `maxTurns` is the old location of the built-in Executor's turn limit; it is refused after parsing with the migration
// command, which rewrites it under `builtin` (`pivot migrate`). It stays in the schema so the refusal can say that.
export const executorsSchema = obj({
  default: opt(str({ minLength: 1 })),
  maxTurns: opt(int({ minimum: 1 })),
  builtin: opt(builtinExecutorSchema),
});

// What the loader hands the rest of the host, normalized: no key carried two ways.
export interface BuiltinExecutorConfig {
  readonly model?: ModelChoice;
  readonly thinking?: Static<typeof builtinExecutorSchema>["thinking"];
  readonly maxTurns?: number;
  readonly skills?: { readonly paths?: readonly string[]; readonly include?: readonly string[] };
  readonly extensions?: readonly string[];
  readonly images?: boolean;
  readonly codemode?: boolean;
  // `executors.builtin.codemode.inlineBudget`. Absent: the extension's own default, which Pivot sets to 0.
  readonly codemodeInlineBudget?: number;
}

// `home.channel`: the entry that answers for a new Thread when its own source has none (issue 05). Absent: the single
// channel entry if there is exactly one, else no fallback, so such a Thread answers in plain text in Main.
export const homeSchema = obj({
  channel: opt(str({ minLength: 1, description: "The entry that answers when a Trigger's own source has no channel. Default: the single channel entry, else none." })),
});

export const operatorSchema = obj({ enabled: opt(bool()) });

export const DEFAULT_SERVER_MAX_STREAMS = 32;

// `server`: the one HTTP server the host runs (structure 06). `port` is absent by default while the console process
// still owns 4780 (issue 11 deletes it and the supervisor takes the public port); absent means an ephemeral port, so
// two Pivots on one machine never collide.
export const serverSchema = obj({
  enabled: opt(bool({ description: "Serve the HTTP API and the webhook routes. Default true. False: nothing listens on the port." })),
  port: opt(int({ minimum: 1, maximum: 65535, description: "Local port the server listens on. Default: an ephemeral port chosen at startup." })),
  maxStreams: opt(int({ minimum: 1, description: `Live follow streams at once; over it a follow answers 429. Default ${DEFAULT_SERVER_MAX_STREAMS}.` })),
});

export interface ServerConfig {
  readonly enabled: boolean;
  readonly port?: number;
  readonly maxStreams?: number;
}

export const DEFAULT_CONSOLE_PORT = 4780;

// `console`: the operator's web console. The host itself never starts it; this is read by `loadConsoleConfig` for
// packages/console/src/main.ts, so a saved URL keeps working under launchd. `tailscale.allow` default is the
// machine owner's Tailscale login, resolved at startup (see tailnet.ts), not here.
export const consoleSchema = obj({
  port: opt(int({ minimum: 1, maximum: 65535, description: `Local port the console listens on. Default ${DEFAULT_CONSOLE_PORT}.` })),
  tailscale: opt(
    obj({
      enabled: opt(bool({ description: "Publish the console on the operator's Tailscale tailnet over HTTPS. Default false." })),
      allow: opt(arr(str({ minLength: 1 }), { minItems: 1, description: "Tailscale logins allowed to reach the console remotely. Default: the machine owner's own login." })),
    }),
  ),
});

export interface ConsoleConfig {
  readonly port: number;
  // The settings file's `instance`; a settings file is optional (a dev console may run before one is written), so a
  // missing file falls back to the PIVOT_HOME directory's own name instead of failing the console's startup.
  readonly instance: string;
  readonly tailscale: { readonly enabled: boolean; readonly allow?: readonly string[] };
}

// The Main Session's own settings. `codemode` is the experiment of .scratch/codemode/issues/02, off by default.
// `replyGuard` is the removed reply guard: it is still in the schema so a file that sets it gets the refusal below
// naming the migration command, instead of the generic "unknown key".
const mainSchema = obj({
  codemode: opt(obj({ enabled: opt(bool()), inlineBudget: opt(int({ minimum: 0 })) })),
  replyGuard: opt(obj({ enabled: opt(bool({ description: "Removed: a Main run's final text is delivered by itself." })) })),
});

// Runtime tuning. Every key is optional and omitted means the Durable default (restartLimit 5; compaction enabled, reserveTokens
// 16384, keepRecentTokens 20000, backgroundTokens 32768). Only a restart applies a change. Counts and token sizes only: no durations.
export const runtimeSchema = obj({
  restartLimit: opt(int({ minimum: 1, description: "How many times in a row a task may be cut off by a crash before it ends instead of running again. Default 5." })),
  compaction: opt(
    obj({
      enabled: opt(bool({ description: "Compact the Main Session's context when it nears the model's window. Default true." })),
      reserveTokens: opt(int({ minimum: 1, description: "Room kept free for the answer. Default 16384." })),
      keepRecentTokens: opt(int({ minimum: 1, description: "Approximate size of the recent context a summary keeps verbatim. Default 20000." })),
      backgroundTokens: opt(int({ minimum: 0, description: "Background compaction starts this many tokens below the blocking threshold; 0 disables it. Default 32768." })),
    }),
  ),
});

// Prompt layers. Each entry must be an absolute path, checked after the schema (pi-schema has no path
// format), so the file-not-found case from a relative path never masquerades as a missing project.
export const promptsSchema = obj({ projects: opt(arr(str({ minLength: 1 }))) });

// The zone text times are shown in. An IANA name such as "Asia/Seoul"; pi-schema has no enum of them, so the loader
// checks it with Intl after the schema (like prompts.projects' absolute-path check).
export const timeZoneSchema = str({
  minLength: 1,
  description: `Zone every time in text a person or a model reads is shown in, as an IANA name (e.g. Asia/Seoul). Machine-readable times stay UTC. Default ${DEFAULT_TIME_ZONE}.`,
});

const extensionEntrySchema = obj({
  package: str({ minLength: 1 }),
  settings: unknown(),
  description: opt(str({ minLength: 1 })),
  model: opt(modelChoice),
  enabled: opt(bool({ description: "Whether this entry composes. Default true." })),
  provides: opt(
    arr(oneOf(ATTACH_POINTS), { minItems: 1, description: "Which of the package's attach points this entry binds. Default: every one `create` returns." }),
  ),
});

const rootSchema = obj({
  $schema: opt(str()),
  version: lit(CONFIG_VERSION),
  instance: str({ minLength: 1 }),
  models: modelsSchema,
  executors: opt(executorsSchema),
  main: opt(mainSchema),
  operator: opt(operatorSchema),
  server: opt(serverSchema),
  home: opt(homeSchema),
  console: opt(consoleSchema),
  runtime: opt(runtimeSchema),
  prompts: opt(promptsSchema),
  // The name `prompts` replaced. Still accepted so a settings file written before the rename starts unchanged; `prompts` and
  // `instructions` together are refused rather than one silently winning.
  instructions: opt(promptsSchema),
  timeZone: opt(timeZoneSchema),
  extensions: map(extensionEntrySchema),
});
const validateRoot = compile(rootSchema);

// pi-schema cannot enumerate IANA names, so the loader checks the setting with Intl after the schema, as it does for
// prompts.projects' absolute paths.
function timeZoneOf(root: Static<typeof rootSchema>, path: string): string {
  const timeZone = root.timeZone ?? DEFAULT_TIME_ZONE;
  if (!isTimeZone(timeZone)) throw new ConfigError("invalid", `Settings file ${path} is invalid:\ntimeZone: not an IANA time zone name`);
  return timeZone;
}

// `prompts` is the section's name; `instructions` is the alias it replaced, still read so a settings file written before
// the rename starts unchanged. Both together are refused rather than one silently winning, and the old name is announced on
// every load, so an operator knows to rename it.
function promptsSectionOf(root: Static<typeof rootSchema>, path: string): "prompts" | "instructions" | undefined {
  if (root.prompts !== undefined && root.instructions !== undefined) {
    throw new ConfigError("invalid", `Settings file ${path} is invalid:\nprompts: given together with the deprecated instructions; keep prompts and delete instructions`);
  }
  if (root.instructions === undefined) return root.prompts === undefined ? undefined : "prompts";
  console.warn(`pivot: settings file ${path}: "instructions" is deprecated; rename it to "prompts"`);
  return "instructions";
}

function jsonPath(pointer: string): string {
  if (pointer === "") return "(root)";
  return pointer
    .slice(1)
    .split("/")
    .map((part) => part.replaceAll("~1", "/").replaceAll("~0", "~"))
    .join(".");
}

function issues(errors: readonly ValidationError[], prefix: string): string {
  return errors
    .map((error) => {
      const at = error.path === "" ? prefix : `${prefix}${prefix === "" ? "" : "."}${jsonPath(error.path)}`;
      return `${at}: ${error.message}`;
    })
    .join("\n");
}

// A settings schema may not declare a property that holds a secret: a secret is only ever named through a credential field.
function secretProperty(schema: unknown, seen = new WeakSet<object>()): string | undefined {
  if (typeof schema !== "object" || schema === null || seen.has(schema)) return undefined;
  seen.add(schema);
  if (Array.isArray(schema)) {
    for (const item of schema) {
      const found = secretProperty(item, seen);
      if (found !== undefined) return found;
    }
    return undefined;
  }
  const record = schema as Record<string, unknown>;
  const properties = record.properties;
  if (typeof properties === "object" && properties !== null && !Array.isArray(properties)) {
    for (const name of Object.keys(properties)) {
      if (SECRET_PROPERTY.test(name.toLowerCase().replaceAll("_", "").replaceAll("-", ""))) return name;
    }
  }
  for (const value of Object.values(record)) {
    const found = secretProperty(value, seen);
    if (found !== undefined) return found;
  }
  return undefined;
}

async function readRoot(path: string): Promise<unknown> {
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      throw new ConfigError("missing", `Settings file ${path} does not exist; run setup: npm run setup -w @pivot/host -- <entryId>`);
    }
    throw new ConfigError("unreadable", `Settings file ${path} cannot be read`);
  }
  let root: unknown;
  try {
    root = JSON.parse(text);
  } catch {
    // The parser's message can quote the file's content, so it is dropped.
    throw new ConfigError("malformed", `Settings file ${path} is not valid JSON`);
  }
  // A settings file written before providers moved to Pi still defines its providers; say where they went instead of "unknown field".
  if (typeof root === "object" && root !== null && !Array.isArray(root) && "providers" in root) {
    throw new ConfigError("invalid", `Settings file ${path} is invalid:\nproviders: model providers now come from Pi's models.json; delete this section`);
  }
  // A settings file written before extensions were called that; the same shape under a new key, so the migration rewrites it.
  if (typeof root === "object" && root !== null && !Array.isArray(root) && "plugins" in root) {
    throw new ConfigError("invalid", `Settings file ${path} is invalid:\nplugins: renamed to "extensions"; run \`npm run migrate -w @pivot/host\` to rewrite it`);
  }
  return root;
}

// `codemode: {enabled}` becomes a boolean here, so nothing downstream carries the schema's nesting.
function builtinConfigOf(schema: Static<typeof builtinExecutorSchema> | undefined): BuiltinExecutorConfig | undefined {
  if (schema === undefined) return undefined;
  return {
    ...(schema.model === undefined ? {} : { model: schema.model }),
    ...(schema.thinking === undefined ? {} : { thinking: schema.thinking }),
    ...(schema.maxTurns === undefined ? {} : { maxTurns: schema.maxTurns }),
    ...(schema.skills === undefined ? {} : { skills: schema.skills }),
    ...(schema.extensions === undefined ? {} : { extensions: schema.extensions }),
    ...(schema.images === undefined ? {} : { images: schema.images }),
    ...(schema.codemode?.enabled === undefined ? {} : { codemode: schema.codemode.enabled }),
    ...(schema.codemode?.inlineBudget === undefined ? {} : { codemodeInlineBudget: schema.codemode.inlineBudget }),
  };
}

export async function loadPivotConfig(options: LoadConfigOptions = {}): Promise<LoadedConfig> {
  const path = options.path ?? configPath(options.env);
  const importPackage = options.importPackage ?? ((specifier: string) => import(specifier));
  const root = await readRoot(path);
  if (!validateRoot.check(root)) {
    throw new ConfigError("invalid", `Settings file ${path} is invalid:\n${issues(validateRoot.errors(root), "")}`);
  }
  const sectionName = promptsSectionOf(root, path);
  const projects = sectionName === undefined ? [] : (root[sectionName]?.projects ?? []);
  for (const [index, project] of projects.entries()) {
    if (!isAbsolute(project)) {
      throw new ConfigError("invalid", `Settings file ${path} is invalid:\n${sectionName}.projects.${index}: must be an absolute path`);
    }
  }
  const timeZone = timeZoneOf(root, path);
  // The host's own agent entries join the file's before anything is imported, so a settings file that names none still
  // gets today's tools and `enabled: false` on one of them is the way to drop one (agent-entries.ts).
  const entries = await loadExtensionEntries(withDefaultAgentEntries(root.extensions), path, importPackage);
  if (root.main?.replyGuard !== undefined) {
    throw new ConfigError(
      "invalid",
      `Settings file ${path} is invalid:
main.replyGuard: removed; a Main run's final text is now delivered to the message it answers; run \`${MIGRATE_COMMAND} -- --settings-only\` to delete the key`,
    );
  }
  if (root.executors?.maxTurns !== undefined) {
    throw new ConfigError(
      "invalid",
      `Settings file ${path} is invalid:\nexecutors.maxTurns: moved under executors.builtin in the role-split layout; run \`npm run migrate -w @pivot/host\` to rewrite it`,
    );
  }
  // `defaultExecutor` naming no executor entry is caught at compose time now (compose.ts knows the attach points
  // `create` actually returned); only a name absent from "extensions" entirely is caught here.
  const defaultExecutor = root.executors?.default;
  if (defaultExecutor !== undefined && defaultExecutor !== BUILTIN_EXECUTOR_ID && !entries.some((entry) => entry.entryId === defaultExecutor)) {
    throw new ConfigError("invalid", `Settings file ${path} is invalid:\nexecutors.default: names no executor entry in "extensions"`);
  }
  const builtin = builtinConfigOf(root.executors?.builtin);
  return {
    path,
    instance: root.instance,
    entries,
    ...(defaultExecutor === undefined ? {} : { defaultExecutor }),
    ...(builtin === undefined ? {} : { builtin }),
    main: {
      codemode: root.main?.codemode?.enabled ?? false,
      ...(root.main?.codemode?.inlineBudget === undefined ? {} : { codemodeInlineBudget: root.main.codemode.inlineBudget }),
    },
    models: root.models,
    operator: { enabled: root.operator?.enabled ?? true },
    server: {
      enabled: root.server?.enabled ?? true,
      ...(root.server?.port === undefined ? {} : { port: root.server.port }),
      ...(root.server?.maxStreams === undefined ? {} : { maxStreams: root.server.maxStreams }),
    },
    ...(root.home?.channel === undefined ? {} : { home: { channel: root.home.channel } }),
    runtime: root.runtime ?? {},
    prompts: { projects },
    timeZone,
  };
}

// The zone alone, checked against the root schema without importing an extension: enough for `status`, whose whole job is to
// print times, and for anything else that only needs the display zone.
export async function loadTimeZone(path: string = configPath()): Promise<string> {
  const root = await readRoot(path);
  if (!validateRoot.check(root)) {
    throw new ConfigError("invalid", `Settings file ${path} is invalid:\n${issues(validateRoot.errors(root), "")}`);
  }
  return timeZoneOf(root, path);
}

// The console block alone, checked against the root schema without importing an extension, like loadTimeZone: a missing
// settings file is not an error here (console main.ts must still start for a dev with no settings yet), but an
// invalid one is, so the console can exit 78 naming the path the same way the host does.
export async function loadConsoleConfig(path: string = configPath()): Promise<ConsoleConfig> {
  let root: unknown;
  try {
    root = await readRoot(path);
  } catch (error) {
    if (error instanceof ConfigError && error.code === "missing") {
      // path is CONFIG_PATH-shaped (<home>/bot/config.json); its grandparent is the PIVOT_HOME directory itself.
      return { port: DEFAULT_CONSOLE_PORT, instance: basename(dirname(dirname(path))), tailscale: { enabled: false } };
    }
    throw error;
  }
  if (!validateRoot.check(root)) {
    throw new ConfigError("invalid", `Settings file ${path} is invalid:\n${issues(validateRoot.errors(root), "")}`);
  }
  const console_ = root.console;
  return {
    port: console_?.port ?? DEFAULT_CONSOLE_PORT,
    instance: root.instance,
    tailscale: {
      enabled: console_?.tailscale?.enabled ?? false,
      ...(console_?.tailscale?.allow === undefined ? {} : { allow: console_.tailscale.allow }),
    },
  };
}

// What a reload reads: the whole file checked against the root schema, without importing an extension or building anything.
// `restartKeys` lists the top-level keys whose value differs from `previous`'s and that only a restart applies.
export interface LiveConfig {
  readonly models: ModelsConfig;
  readonly maxTurns?: number;
  readonly restartKeys: readonly string[];
}

const LIVE_KEYS = new Set(["models", "$schema"]);
// Read by the console process, never by the host: changing them needs a console restart, not a Pivot restart.
const NOT_HOST_KEYS = new Set(["console"]);

export async function loadLiveConfig(path: string, previousRoot: Readonly<Record<string, unknown>>): Promise<LiveConfig> {
  const root = await readRoot(path);
  if (!validateRoot.check(root)) {
    throw new ConfigError("invalid", `Settings file ${path} is invalid:\n${issues(validateRoot.errors(root), "")}`);
  }
  const next = root as unknown as Record<string, unknown>;
  const same = (a: unknown, b: unknown): boolean => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
  const restartKeys = [...new Set([...Object.keys(next), ...Object.keys(previousRoot)])]
    .filter((key) => !LIVE_KEYS.has(key) && !NOT_HOST_KEYS.has(key))
    .filter((key) => {
      if (key !== "executors") return !same(next[key], previousRoot[key]);
      // `executors.builtin.maxTurns` is live; the rest of the block is not.
      const withoutLiveKey = (value: unknown): Record<string, unknown> => {
        const executors = (value ?? {}) as Record<string, unknown>;
        const { maxTurns: _live, ...restOfBuiltin } = (executors.builtin ?? {}) as Record<string, unknown>;
        return { ...executors, builtin: restOfBuiltin };
      };
      return !same(withoutLiveKey(next.executors), withoutLiveKey(previousRoot.executors));
    });
  return {
    models: root.models,
    ...(root.executors?.builtin?.maxTurns === undefined ? {} : { maxTurns: root.executors.builtin.maxTurns }),
    restartKeys,
  };
}

// The parsed settings file as it is now, to compare a later reload with.
export async function readConfigRoot(path: string): Promise<Record<string, unknown>> {
  return (await readRoot(path)) as Record<string, unknown>;
}

// Imports each entry's package and validates its settings slice against the schema the package supplies.
export async function loadExtensionEntries(
  extensions: Readonly<
    Record<
      string,
      { readonly package: string; readonly settings: unknown; readonly description?: string; readonly model?: ModelChoice; readonly enabled?: boolean; readonly provides?: readonly AttachPoint[] }
    >
  >,
  path: string,
  importPackage: (specifier: string) => Promise<unknown>,
): Promise<LoadedEntry[]> {
  const entries: LoadedEntry[] = [];
  for (const [entryId, entry] of Object.entries(extensions)) {
    const where = `extensions.${entryId}`;
    if (entryId === BUILTIN_EXECUTOR_ID) {
      throw new ConfigError("invalid", `Settings file ${path} is invalid:\n${where}: the id "${entryId}" is reserved for the built-in Executor`);
    }
    if (RESERVED_ENTRY_IDS.has(entryId)) {
      throw new ConfigError("invalid", `Settings file ${path} is invalid:\n${where}: the id "${entryId}" is reserved`);
    }
    if (!isEntryId(entryId)) {
      throw new ConfigError("invalid", `Settings file ${path} is invalid:\n${where}: entry ids are lowercase letters, digits and dashes`);
    }
    let loaded: unknown;
    try {
      loaded = await (isDefaultAgentEntry(entryId, entry.package) ? import(entry.package) : importPackage(entry.package));
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      throw new ConfigError("package", `${where}.package: cannot import "${entry.package}"${typeof code === "string" ? ` (${code})` : ""}`);
    }
    const exported = (loaded as { pivotExtension?: unknown } | null)?.pivotExtension;
    if (exported === undefined) {
      throw new ConfigError("package", `${where}.package: "${entry.package}" exports no pivotExtension`);
    }
    let definition: PivotExtensionDefinition;
    try {
      definition = definePivotExtensionDefinition(exported as PivotExtensionDefinition);
    } catch (error) {
      throw new ConfigError("definition", `${where}.package: ${error instanceof Error ? error.message : "invalid extension definition"}`);
    }
    const secret = secretProperty(definition.settingsSchema);
    if (secret !== undefined) {
      throw new ConfigError(
        "secret_property",
        `${where}.settings: the settings schema of "${entry.package}" declares a secret-shaped property "${secret}"; name a credential instead`,
      );
    }
    let validate;
    try {
      validate = compile(definition.settingsSchema);
    } catch {
      throw new ConfigError("definition", `${where}.package: the settings schema of "${entry.package}" is not a valid schema`);
    }
    if (!validate.check(entry.settings)) {
      throw new ConfigError("invalid", `Settings file ${path} is invalid:\n${issues(validate.errors(entry.settings), `${where}.settings`)}`);
    }
    entries.push({
      entryId,
      packageName: entry.package,
      definition,
      settings: entry.settings,
      ...(entry.enabled === undefined ? {} : { enabled: entry.enabled }),
      ...(entry.description === undefined ? {} : { description: entry.description }),
      ...(entry.model === undefined ? {} : { model: entry.model }),
      ...(entry.provides === undefined ? {} : { provides: entry.provides }),
    });
  }
  return entries;
}
