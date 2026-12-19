import { readFile } from "node:fs/promises";
import { arr, bool, compile, int, lit, map, obj, oneOf, opt, str, unknown, type Static, type ValidationError, type Validator } from "@earendil-works/pi-schema";
import { BUILTIN_EXECUTOR_ID, type InputMode, type ObservationProfile } from "@pivot/core";
import { ATTACH_POINTS, DEFAULT_TIME_ZONE, isEntryId, isTimeZone } from "@pivot/extension-api";
import { definePivotExtensionDefinition, type AttachPoint, type PivotExtensionDefinition } from "@pivot/extension-api";
import { isDefaultAgentEntry, withDefaultAgentEntries } from "./agent-entries.ts";
import { ConfigError } from "./config-error.ts";
import { MIGRATE_COMMAND } from "./home-layout.ts";
import { mainConfigOf, mainSchema, type MainConfig } from "./main-settings.ts";
import { CONFIG_PATH } from "./paths.ts";
import { DEFAULT_MAX_PENDING as DEFAULT_SERVER_MAX_PENDING } from "./proxy.ts";
import { DEFAULT_TAILNET_PORT, publicPortOf, tailnetSettingsOf } from "./tailnet.ts";

export const CONFIG_VERSION = 1;
// sysexits EX_CONFIG: the process manager sees a configuration failure, not a crash.
export const CONFIG_EXIT_CODE = 78;

// Identity is the entry id (02): reserved so a settings entry can never collide with a synthetic source the core itself
// emits for its own Triggers (the server's own "user", since 03). `BUILTIN_EXECUTOR_ID` is reserved too, checked
// separately above so its refusal keeps naming the built-in Executor.
const RESERVED_ENTRY_IDS: ReadonlySet<string> = new Set(["user"]);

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
  // The settings file as this load parsed and validated it: what a reload compares with, and what a fingerprint names.
  readonly root: Readonly<Record<string, unknown>>;
  readonly instance: string;
  readonly entries: readonly LoadedEntry[];
  // The Executor entry new Tickets run on unless Main names another. Absent: the built-in Executor.
  readonly defaultExecutor?: string;
  // `executors.builtin`: the built-in Executor's own settings. Absent keys are the core's defaults.
  readonly builtin?: BuiltinExecutorConfig;
  // `main`: the Main Session's own settings (main-settings.ts).
  readonly main: MainConfig;
  readonly models: ModelsConfig;
  // The host's own HTTP server: the API, the push slot and the person's page.
  readonly server: ServerConfig;
  // `update.check`: the console's update chip and the check behind it (update-check.ts). `update.channel`: the line an
  // update follows, `auto` being `main` for a release installation and `dev` for a checkout.
  readonly update: { readonly check: boolean; readonly channel: "auto" | "dev" | "main" };
  // `home.channel`: validated against the composed attach points at compose time (compose.ts), the way `executors.default` is.
  readonly home?: { readonly channel?: string };
  // `runtime`: tuning that only a restart applies. Absent keys are absent here: the core and Durable keep their defaults.
  readonly runtime: Static<typeof runtimeSchema>;
  readonly telemetry: Static<typeof telemetrySchema>; // `retentionDays` absent: TELEMETRY_RETENTION_DAYS
  // The zone every time in text a person or a model reads is rendered on (read tools, `status`, Watchdog notices).
  // Machine-readable times (state documents, logs, the person's JSON) stay UTC. Default: UTC, unchanged text.
  readonly timeZone: string;
  // `reportLanguage`: the language every Report, question and progress note is written in, as a language tag such as `ko`.
  // Absent: each Ticket reads it off the message that opened it (core language.ts), which is the default a person expects.
  readonly reportLanguage?: string;
  // `input`: how a person's own message reaches a turn that is already going.
  readonly input: InputConfig;
}

// Everything the prompt layers are composed from (prompts.ts), and nothing an extension package has to be imported
// for: a reload reads this off the settings file alone.
export type PromptSource = Pick<LoadedConfig, "instance" | "models" | "timeZone">;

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

/** The thinking levels a settings file and a person's request may name, in Pi's own order. */
export const THINKING_LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;
// A model choice names a provider and a model of Pi's registry: pi-ai's built-in providers and Pi's models.json.
const choiceFields = {
  provider: str({ minLength: 1, description: "Pi registry provider id for an entry's model override; applies by automatic swap. Default: models.executor.provider." }),
  model: str({ minLength: 1, description: "Pi registry model id for an entry's model override; applies by automatic swap. Default: models.executor.model." }),
};
export const modelChoice = obj(choiceFields);
// The Executor's choice may name a thinking level of its own, which then replaces the shared `models.thinkingLevel` for
// every Executor's Tickets: a Ticket's own request and an Executor's own setting (`executors.builtin.thinking`) still
// outrank it.
// thinkingLevel is a tunable: omitted, it is "medium".
export const modelsSchema = obj({
  main: obj({
    provider: str({ minLength: 1, description: "Pi registry provider for Main; applies automatically. Default: none (required)." }),
    model: str({ minLength: 1, description: "Pi registry model for Main; applies automatically. Default: none (required)." }),
  }),
  executor: obj({
    thinkingLevel: opt(oneOf(THINKING_LEVELS, { description: "Thinking level for every Executor's Tickets, unless an Executor entry or a Ticket names one; applies automatically. Default: models.thinkingLevel." })),
    provider: str({ minLength: 1, description: "Pi registry provider for Executors without an override; applies automatically. Default: none (required)." }),
    model: str({ minLength: 1, description: "Pi registry model for Executors without an override; applies automatically. Default: none (required)." }),
  }),
  thinkingLevel: opt(oneOf(THINKING_LEVELS, { description: "Shared thinking level for Main and Executors without an override; applies automatically. Default: medium." })),
  // #545: warm a live run's prompt cache with a one-token replay at 90% of its lifetime, only after a tool-call response
  // and only while the run is active. Off, the model path is unchanged; on, the host builds the provider limit gate
  // itself so the keeper can ask it without waiting. A model path is built at startup, so a new process applies it.
  cacheKeeper: opt(bool({ description: "Warm a live Executor run's prompt cache with a one-token replay at 90% of its lifetime; applies by automatic swap. Default: false." })),
});

export type ModelsConfig = Static<typeof modelsSchema>;
export type ModelChoice = Static<typeof modelChoice>;

const builtinExecutorSchema = obj({
  model: opt(obj({
    provider: str({ minLength: 1, description: "Pi registry provider for the built-in Executor; applies by automatic swap. Default: models.executor.provider." }),
    model: str({ minLength: 1, description: "Pi registry model for the built-in Executor; applies by automatic swap. Default: models.executor.model." }),
  })),
  thinking: opt(oneOf(THINKING_LEVELS, { description: "Thinking level for the built-in Executor, overriding models.executor.thinkingLevel; applies by automatic swap. Default: models.executor.thinkingLevel." })),
  maxTurns: opt(int({ minimum: 1, description: "Tool rounds per built-in Executor run, with up to three continuations of a capped run before a failed Report; applies automatically. Default: none (no turn limit)." })),
  skills: opt(
    obj({
      paths: opt(arr(str({ minLength: 1 }), { description: "Extra skill directories for the built-in Executor; applies by automatic swap. Default: none." })),
      include: opt(arr(str({ minLength: 1 }), { description: "Shared skills the built-in Executor may load; applies by automatic swap. Default: none." })),
    }),
  ),
  extensions: opt(arr(str({ minLength: 1 }), { description: "Durable extensions added to the built-in Executor by name; applies by automatic swap. Default: none." })),
  images: opt(bool({ description: "Downscale large images in read for Main and the built-in Executor, with false refusing images beyond the model's limits; applies by automatic swap. Default: true." })),
  codemode: opt(
    obj({
      enabled: opt(bool({ description: "Let a script call the built-in Executor's session tools; applies by automatic swap. Default: true." })),
      inlineBudget: opt(int({ minimum: 0, description: "Estimated tokens (characters / 4) spent listing tools for codemode scripts, with 0 listing none; applies by automatic swap. Default: 0." })),
    }),
  ),
});

// `default`: the Executor entry that new Tickets run on; omitted, the built-in Executor.
// `maxTurns` is the old location of the built-in Executor's turn limit; it is refused after parsing with the migration
// command, which rewrites it under `builtin` (`pivot migrate`). It stays in the schema so the refusal can say that.
const executorsSchema = obj({
  default: opt(str({ minLength: 1, description: "Executor entry used for new Tickets; applies by automatic swap. Default: builtin." })),
  maxTurns: opt(int({ minimum: 1, description: "Removed location of the built-in Executor's turn limit; pivot migrate moves it to executors.builtin.maxTurns. Default: none (refused when supplied)." })),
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
const homeSchema = obj({
  channel: opt(str({ minLength: 1, description: "The entry that answers when a Trigger's own source has no channel; applies by automatic swap. Default: the single channel entry, else none." })),
});

const DEFAULT_SERVER_MAX_STREAMS = 32;

// `server`: the one HTTP server the host runs. `port` is the public port, bound by the supervisor's proxy (structure
// 10); absent means an ephemeral port, so two Pivots on one machine never collide. Pin it to reach the same port
// every restart.
const serverSchema = obj({
  enabled: opt(bool({ description: "Serve the HTTP API and webhook routes; false leaves nothing listening, and changes apply by automatic swap. Default: true." })),
  port: opt(
    int({
      minimum: 1,
      maximum: 65535,
      description: `Local server port; requires a supervisor restart. Default: an ephemeral port chosen at startup, or ${DEFAULT_TAILNET_PORT} when server.tailscale.enabled is true.`,
    }),
  ),
  tailscale: opt(
    obj({
      enabled: opt(bool({ description: "Publish the server over Tailscale Serve (HTTPS, tailnet only, never Funnel); requires a supervisor restart. Default: false." })),
      allow: opt(
        arr(str({ minLength: 1 }), { minItems: 1, description: "Tailscale logins allowed to reach Pivot; requires a supervisor restart. Default: the machine owner's login." }),
      ),
    }),
  ),
  maxStreams: opt(int({ minimum: 1, description: `Maximum live follow streams, above which a follow answers 429; applies by automatic swap. Default: ${DEFAULT_SERVER_MAX_STREAMS}.` })),
  maxPending: opt(
    int({
      minimum: 1,
      description: `Connections the supervisor holds during a swap or restart, above which the oldest is answered 503; requires a supervisor restart. Default: ${DEFAULT_SERVER_MAX_PENDING}.`,
    }),
  ),
});

interface ServerConfig {
  readonly enabled: boolean;
  readonly port?: number;
  // `server.tailscale`: off unless `enabled` is true. The supervisor creates the Serve mapping (supervisor-cli.ts);
  // a generation only learns the authority it must check (main.ts).
  readonly tailscale?: { readonly enabled: boolean; readonly allow?: readonly string[] };
  readonly maxStreams?: number;
  readonly maxPending?: number;
}

// `update.check`: whether this tree compares itself with its channel and shows the console's header chip, and whether
// the chip may apply an update a person asks for. The count itself is read-only (a fetch, a comparison of commits and
// files); the pull, the install and the page's build run only when a person presses update. Off: no git runs and the
// header is what it was.
// `update.channel`: the line an update follows. `auto` is the installation's own: `main` for an installed release,
// deployed from the releases published on main, and `dev` for a development checkout's `origin/dev`.
const updateSchema = obj({
  check: opt(
    bool({
      description:
        "Comparison with the update channel for the console's update chip (commits behind, whether an install or console build is owed, and what applying would do); applies by automatic swap. Default: true.",
    }),
  ),
  channel: opt(
    oneOf(["auto", "dev", "main"] as const, {
      description:
        "Branch line an update follows: auto (main for an installed release, dev for a checkout), dev, or main. Default: auto.",
    }),
  ),
});

// Runtime tuning. Every key is optional and omitted means the common policy (restartLimit 5; compaction enabled, with its
// thresholds by the window of the model that reads the conversation: reserveTokens 16384, keepRecentTokens 20000,
// backgroundTokens 32768 below 500k tokens). `compaction` overrides that for the Main Session only. Only a restart applies a change.
// Counts and token sizes only: no durations. `backgroundPercent` is a percent of that window rather than a token count, so it
// means the same thing after a change of model; `runtimeOf` refuses a file that names both it and `backgroundTokens`.
const runtimeSchema = obj({
  restartLimit: opt(int({ minimum: 1, description: "Consecutive crash restarts before a task ends; applies by automatic swap. Default: 5." })),
  compaction: opt(
    obj({
      enabled: opt(bool({ description: "Compact Main's context near the model's window; applies by automatic swap. Default: true." })),
      reserveTokens: opt(int({ minimum: 1, description: "Room kept free for the answer; applies by automatic swap. Default: by Main's model window, 16384 below 500k tokens, 32768 from 500k." })),
      keepRecentTokens: opt(int({ minimum: 1, description: "Approximate size of recent context a summary keeps verbatim; applies by automatic swap. Default: by the window, 20000 below 500k tokens, 40000 from 500k, 60000 from 1M." })),
      backgroundTokens: opt(int({ minimum: 0, description: "Background compaction starts this many tokens below the threshold, with 0 disabling it; set either this or backgroundPercent; applies by automatic swap. Default: by the window, 32768 below 500k tokens, 65536 from 500k, 131072 from 1M." })),
      backgroundPercent: opt(
        int({
          minimum: 1,
          maximum: 99,
          description:
            "Background compaction starts when Main's context reaches this percent of its model's context window, so the setting keeps its meaning when the model changes; set either this or backgroundTokens; applies by automatic swap. A start at or beyond the blocking threshold disables background compaction. Earlier starts respect keepRecentTokens. 30 is the value measured for Main (docs/environments.md). Default: none, the token count above.",
        }),
      ),
    }, { description: "Compaction policy for the Main Session only, over the common policy every conversation follows by its model's window. Executor conversations follow the common policy." }),
  ),
});

// `runtime` as the rest of the host reads it: `runtime.compaction` names one start for background compaction, a token count
// or a percent of the window, never both, because a silent winner between them is a setting nobody can read off the file.
function runtimeOf(root: Static<typeof rootSchema>, path: string): Static<typeof runtimeSchema> {
  const runtime = root.runtime ?? {};
  const compaction = runtime.compaction;
  if (compaction?.backgroundPercent !== undefined && compaction.backgroundTokens !== undefined) {
    throw new ConfigError(
      "invalid",
      `Settings file ${path} is invalid:\nruntime.compaction: set backgroundPercent or backgroundTokens, not both; the percent follows Main's model window and the token count does not`,
    );
  }
  return runtime;
}

// Log rotation of the supervisor's log files (log-rotate.ts); the supervisor reads these as plain JSON.
const logsSchema = obj({
  maxBytes: opt(int({ minimum: 1, description: "Size in bytes past which pivot.out.log and pivot.err.log are copied aside and emptied; read at each check, at start and hourly. Default: 10485760 (10 MiB)." })),
  keep: opt(int({ minimum: 1, description: "Rotated copies kept per log file (<name>.1 is newest); read at each check. Default: 5." })),
});

/** The two observation profiles (#695, T-350): `prod` keeps lengths and shapes only, `dev` also keeps short content samples. */
export const OBSERVATION_PROFILES = ["prod", "dev"] as const satisfies readonly ObservationProfile[];

// Telemetry storage: days, a wall-clock threshold a person thinks of in days. Only a new process applies it.
const telemetrySchema = obj({
  retentionDays: opt(int({ minimum: 2, description: "Days raw telemetry is kept, at least 2 so a whole ended day remains to summarise; applies by automatic swap. Default: 90." })),
  profile: opt(
    oneOf(OBSERVATION_PROFILES, {
      description:
        "Which observation records keep content (#695): prod keeps ids, counts, shapes and durations only; dev also keeps a short text sample for test instances; applies by automatic swap. Default: prod, whatever the home directory is called.",
    }),
  ),
});

// The zone text times are shown in. An IANA name such as "Asia/Seoul"; pi-schema has no enum of them, so the loader
// checks it with Intl after the schema.
const timeZoneSchema = str({
  minLength: 1,
  description: `IANA zone for times in text a person or model reads, with machine-readable times staying UTC and log lines following the machine's zone; applies by automatic swap. Default: the machine's own zone (${DEFAULT_TIME_ZONE} when the OS names none).`,
});

// The language a person's Reports are written in. A language tag such as "ko" or "en-US"; a code the name table does not
// know still names the language, as itself (core language.ts).
const reportLanguageSchema = str({
  minLength: 2,
  description:
    "Language tag for Reports, questions and progress notes, leaving code, identifiers, commands and quoted output unchanged; applies by automatic swap. Default: the language of the message that opened each Ticket.",
});

/** The two modes `input.mode` takes, in the order the settings screen offers them (a message may also say `other`). */
export const INPUT_MODES = ["queue", "steer"] as const satisfies readonly InputMode[];

/** How a person's own message reaches a turn that is already going (`input.mode`), in the Main Session and in a Ticket's
 * Executor. The core reads it at each admission, so a change reaches the next message the person sends. */
export const inputSchema = obj({
  mode: opt(
    oneOf(INPUT_MODES, {
      description:
        "How a person's message reaches a turn that is already going: queue waits for it to end, steer joins it at its next request so the words change the course of the run they are watching; applies by automatic swap. Default: queue.",
    }),
  ),
});

/** `input` as the rest of the host reads it: the mode in force, with the default applied. */
export interface InputConfig {
  readonly mode: InputMode;
}

/** The loader's shape of one settings entry, which the editor schema reuses instead of a copy. */
export const extensionEntrySchema = obj({
  package: str({ minLength: 1, description: "Extension package to load; applies by automatic swap. Default: none (required)." }),
  settings: unknown({ description: "Settings validated by the extension's own settings schema; applies by automatic swap. Default: none (required)." }),
  description: opt(str({ minLength: 1, description: "Description of an Executor entry shown to Main; applies by automatic swap. Default: none." })),
  model: opt(modelChoice),
  enabled: opt(bool({ description: "Whether this entry composes; applies by automatic swap. Default: true." })),
  provides: opt(
    arr(oneOf(ATTACH_POINTS), { minItems: 1, description: "Which of the package's attach points this entry binds; applies by automatic swap. Default: every one create returns." }),
  ),
});

export const rootSchema = obj({
  $schema: opt(str()),
  version: lit(CONFIG_VERSION, { description: "Settings format version. Default: none (required, must be 1)." }),
  instance: str({ minLength: 1, description: "Instance name included in the environment prompt; applies by automatic swap. Default: none (required)." }),
  models: modelsSchema,
  executors: opt(executorsSchema),
  main: opt(mainSchema),
  server: opt(serverSchema),
  update: opt(updateSchema),
  home: opt(homeSchema),
  runtime: opt(runtimeSchema),
  logs: opt(logsSchema),
  telemetry: opt(telemetrySchema),
  timeZone: opt(timeZoneSchema),
  reportLanguage: opt(reportLanguageSchema),
  input: opt(inputSchema),
  extensions: map(extensionEntrySchema, { description: "Extension entries indexed by entry id; applies by automatic swap. Default: none (required)." }),
});
const validateRoot = compile(rootSchema);

// The zone the machine runs in, which is the clock the person beside it reads; an unset `timeZone` follows it so a
// deployment shows local times without a setting. UTC when the runtime names no zone it can render.
export function systemTimeZone(): string {
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  return zone !== undefined && isTimeZone(zone) ? zone : DEFAULT_TIME_ZONE;
}

// pi-schema cannot enumerate IANA names, so the loader checks the setting with Intl after the schema.
function timeZoneOf(root: Static<typeof rootSchema>, path: string): string {
  const timeZone = root.timeZone ?? systemTimeZone();
  if (!isTimeZone(timeZone)) throw new ConfigError("invalid", `Settings file ${path} is invalid:\ntimeZone: not an IANA time zone name`);
  return timeZone;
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
      throw new ConfigError("missing", `Settings file ${path} does not exist; run setup: pnpm --filter @pivot/host run setup <entryId>`);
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
  if (typeof root !== "object" || root === null || Array.isArray(root)) return root;
  // A settings file written before providers moved to Pi still defines its providers; say where they went instead of "unknown field".
  if ("providers" in root) {
    throw new ConfigError("invalid", `Settings file ${path} is invalid:\nproviders: model providers now come from Pi's models.json; delete this section`);
  }
  // A settings file written before extensions were called that; the same shape under a new key, so the migration rewrites it.
  if ("plugins" in root) {
    throw new ConfigError("invalid", `Settings file ${path} is invalid:\nplugins: renamed to "extensions"; run \`pnpm --filter @pivot/host run migrate\` to rewrite it`);
  }
  // `prompts.projects` (once `instructions.projects`) quoted the same checkouts' AGENTS.md into every Executor; a Ticket
  // names its repository as a workspace now and gets that repository's files, so the migration deletes the key.
  if ("prompts" in root || "instructions" in root) {
    throw new ConfigError(
      "invalid",
      `Settings file ${path} is invalid:\n${"prompts" in root ? "prompts" : "instructions"}: removed; a ticket names its repository as a workspace and gets that repository's AGENTS.md; run \`${MIGRATE_COMMAND} --settings-only\` to delete the key`,
    );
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

/** Read settings against the startup schema without loading extension packages. */
export async function readValidatedRoot(path: string): Promise<Static<typeof rootSchema>> {
  return validatedRoot(await readRoot(path), path);
}

function validatedRoot(root: unknown, path: string): Static<typeof rootSchema> {
  if (!validateRoot.check(root)) {
    throw new ConfigError("invalid", `Settings file ${path} is invalid:\n${issues(validateRoot.errors(root), "")}`);
  }
  return root;
}

function serverConfigOf(input: Static<typeof serverSchema> | undefined): ServerConfig {
  const { enabled = true, tailscale, maxStreams, maxPending } = input ?? {};
  const port = publicPortOf(input);
  return { enabled, ...(port === undefined ? {} : { port }), ...(tailscale === undefined ? {} : { tailscale: tailnetSettingsOf(input) }),
    ...(maxStreams === undefined ? {} : { maxStreams }), ...(maxPending === undefined ? {} : { maxPending }) };
}

// Status reports these settings without importing extension packages or opening a serving host.
export async function readStatusSettings(path = configPath()): Promise<{ timeZone: string; server: ServerConfig }> {
  const root = await readValidatedRoot(path);
  return { timeZone: timeZoneOf(root, path), server: serverConfigOf(root.server) };
}

export async function loadPivotConfig(options: LoadConfigOptions = {}): Promise<LoadedConfig> {
  const path = options.path ?? configPath(options.env);
  return loadConfigSnapshot(await readRoot(path), path, options.importPackage);
}

/** Load the same bytes the settings writer will compare before publishing a change. */
export async function loadConfigSnapshot(snapshot: unknown, path: string, importPackage?: LoadConfigOptions["importPackage"]): Promise<LoadedConfig> {
  const root = validatedRoot(snapshot, path);
  const promptSource = promptSourceOf(root, path);
  // The host's own agent entries join the file's before anything is imported, so a settings file that names none still
  // gets today's tools and `enabled: false` on one of them is the way to drop one (agent-entries.ts).
  const entries = await loadExtensionEntries(withDefaultAgentEntries(root.extensions), path, importPackage);
  if (root.main?.replyGuard !== undefined) {
    throw new ConfigError(
      "invalid",
      `Settings file ${path} is invalid:
main.replyGuard: removed; a Main run's final text is now delivered to the message it answers; run \`${MIGRATE_COMMAND} --settings-only\` to delete the key`,
    );
  }
  if (root.executors?.maxTurns !== undefined) {
    throw new ConfigError(
      "invalid",
      `Settings file ${path} is invalid:\nexecutors.maxTurns: moved under executors.builtin in the role-split layout; run \`pnpm --filter @pivot/host run migrate\` to rewrite it`,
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
    root: root as Record<string, unknown>,
    instance: root.instance,
    entries,
    ...(defaultExecutor === undefined ? {} : { defaultExecutor }),
    ...(builtin === undefined ? {} : { builtin }),
    main: mainConfigOf(root.main),
    models: promptSource.models,
    server: serverConfigOf(root.server),
    update: { check: root.update?.check ?? true, channel: root.update?.channel ?? "auto" },
    ...(root.home?.channel === undefined ? {} : { home: { channel: root.home.channel } }),
    runtime: runtimeOf(root, path), telemetry: root.telemetry ?? {},
    timeZone: promptSource.timeZone,
    ...(root.reportLanguage === undefined ? {} : { reportLanguage: root.reportLanguage }),
    // The core's own default too, but named here so the page and the core can never disagree about the absent key.
    input: { mode: root.input?.mode ?? "queue" },
  };
}

// The prompt layers' own inputs, validated here at the boundary: the zone must be one Intl knows. Both loadPivotConfig and
// a reload read them the same way, so an edited file composes the same text a restart would.
function promptSourceOf(root: Static<typeof rootSchema>, path: string): PromptSource {
  return { instance: root.instance, models: root.models, timeZone: timeZoneOf(root, path) };
}

// What a reload reads: the whole file checked against the root schema, without importing an extension or building anything.
// `restartKeys` lists the top-level keys whose value differs from `previous`'s and that only a restart applies.
interface LiveConfig {
  readonly models: ModelsConfig;
  readonly maxTurns?: number;
  // `input.mode`, with the absent key read as its default.
  readonly input: { readonly mode: InputMode };
  readonly restartKeys: readonly string[];
  // What the prompt layers are composed from now: the instance and the models the environment layer names. A reload
  // recomposes the prompts from this.
  readonly promptSource: PromptSource;
}

const LIVE_KEYS = new Set(["models", "input", "$schema"]);

export async function loadLiveConfig(path: string, previousRoot: Readonly<Record<string, unknown>>): Promise<LiveConfig> {
  const root = await readValidatedRoot(path);
  const next = root as unknown as Record<string, unknown>;
  const same = (a: unknown, b: unknown): boolean => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
  const restartKeys = [...new Set([...Object.keys(next), ...Object.keys(previousRoot)])]
    .filter((key) => !LIVE_KEYS.has(key))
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
    input: { mode: root.input?.mode ?? "queue" },
    restartKeys,
    promptSource: promptSourceOf(root, path),
  };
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
  importPackage: (specifier: string) => Promise<unknown> = (specifier) => import(specifier),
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
    let validate: Validator;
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
