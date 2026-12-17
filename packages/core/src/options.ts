import type { ImageProcessor } from "@earendil-works/pi-durable/tools";
import type { Models, ModelThinkingLevel } from "@earendil-works/pi-ai";
import type { HarnessOptions, ModelRef, RegistryReader, Storage } from "@earendil-works/pi-durable";
import type { TelemetryContext } from "@earendil-works/pi-telemetry";
import type { Facet, Principal } from "@earendil-works/chord";
import type { WatchdogFactory } from "@pivot/extension-api";
import type { ConsoleCore } from "./api.ts";
import type { PivotEvent } from "./events.ts";
import type { PivotTestHooks } from "./failpoints.ts";
import type { MainCompactionPolicy } from "./harness-settings.ts";
import type { IdentityResolution } from "./migrate-identity.ts";
import type { InputMode } from "./input-mode.ts";
import type { ObservationProfile } from "./observe.ts";

// A Ticket's repository as create_ticket stored it: the repository's root, the branch the Ticket's worktree takes, and
// the commit it starts from (null: the remote's default branch, fetched when the worktree is made).
export interface TicketWorkspace {
  readonly root: string;
  readonly branch: string;
  readonly base: string | null;
}

/** #694: what a branch changes in a repository against its base: its head commit, the paths its commits change since the merge base, and the paths its worktree changes without committing them. */
export interface ChangedFiles {
  readonly head: string;
  readonly committed: readonly string[];
  readonly uncommitted: readonly string[];
}

/** #694: an open pull request of a repository: its number, its head branch, and the paths it changes. */
export interface PullFiles {
  readonly number: number;
  readonly branch: string;
  readonly files: readonly string[];
}

// The host's git (host workspace.ts). `resolve` checks what Main asked for when the Ticket is created and rejects what
// cannot be a workspace; `prepare` makes the Ticket's worktree under its work directory, or reuses the one already there,
// and returns where the Executor starts, the base it was made from, and the repository's context files as prompt text.
// `changedFiles` and `openPulls` answer the file-overlap warning (#694) and are cached by the host: a branch is diffed
// again only when its head commit moves, and the pull request list is refreshed at most once a minute. A branch with no
// commit yet answers null and a repository `gh` cannot read answers no pull requests: a warning, never an error.
export interface Workspaces {
  resolve(input: { readonly path: string; readonly branch?: string; readonly base?: string; readonly defaultBranch: string }): Promise<TicketWorkspace>;
  prepare(input: TicketWorkspace & { readonly workDir: string }, signal: AbortSignal): Promise<{ readonly cwd: string; readonly base: string; readonly context: string }>;
  changedFiles?(input: TicketWorkspace & { readonly worktree?: string }, signal?: AbortSignal): Promise<ChangedFiles | null>;
  openPulls?(input: { readonly root: string }, signal?: AbortSignal): Promise<readonly PullFiles[]>;
}

/** One command's measured result: the exit code, the output the runner kept, and whether the deadline stopped it. */
export interface DoneCheckResult {
  // The command's exit code; a command stopped at its time limit reports the one `timeout(1)` uses.
  readonly exitCode: number;
  // Combined stdout and stderr, cut by the runner to what it keeps. The core cuts it again to what a reader gets.
  readonly output: string;
  readonly timedOut: boolean;
}

/** The host's shell for a Ticket's done-when check: `dir` is the Ticket's own directory, null when the period recorded none. */
export interface DoneChecks {
  run(input: { readonly command: string; readonly ticketId: string; readonly dir: string | null }): Promise<DoneCheckResult>;
}

// What the built-in Executor needs; the host derives every value. Nothing here is a default of the core.
export interface BuiltinExecutorOptions {
  /** The packaged host requires section Reports from its built-in Executor. Older embedders can transition independently. */
  readonly reportContract?: "sections/1";
  // Each Ticket works in <workRoot>/<ticketId>.
  readonly workRoot: string;
  // HOME of every Executor shell.
  readonly agentHome: string;
  readonly maxTurns?: number;
  // Overrides `executorModel` for Tickets on the built-in Executor (`executors.builtin.model`), unless the Ticket
  // carries a model the person requested.
  readonly model?: ModelRef;
  // Overrides the host's thinking level for the built-in Executor's Tickets (`executors.builtin.thinking`).
  readonly thinkingLevel?: ModelThinkingLevel;
  // Durable extensions to add to the built-in Executor's profile, after its own (`executors.builtin.extensions`).
  readonly extensions?: readonly string[];
  // The Durable extensions of the agent entries scoped to the Executor, named in settings order; they come before the
  // core's own bundle in the profile. The host composes them (compose.ts); the core only names them.
  readonly agentExtensions?: readonly string[];
  // The codemode experiment (`executors.builtin.codemode`): off is unchanged, byte for byte.
  readonly codemode?: boolean;
  // Estimated tokens (characters / 4) the codemode section may spend re-declaring tools for scripts. 0 lists none and
  // leaves scripts to `searchTools()`/`ALL_TOOLS`; Durable's own default is 3000. Pivot's flat six-tool set fits in 1 000,
  // so listing them twice is what costs ~680 tokens a request.
  readonly codemodeInlineBudget?: number;
  // The built-in Executor runs in-process conversations, not OS panes, so it has no natural ceiling of its own; absent,
  // it accepts any number of concurrent Tickets (`executors.builtin.maxSessions`).
  readonly maxSessions?: number;
}

// One configured Executor extension, addressed by an id the host chooses (the entry id in the settings file). The id is what a
// Ticket stores; it is never an extension name the core looks for, and it can never be BUILTIN_EXECUTOR_ID.
export interface ExecutorEntryOptions {
  // The Executor extension's name in the extension table.
  readonly extension: string;
  // Overrides the extension's own description in what Main sees.
  readonly description?: string;
  // Overrides `executorModel` for Tickets on this Executor.
  readonly model?: ModelRef;
  // P7's count limit, read off the extension's own `ExecutorAPI.maxSessions` at compose time (host/compose.ts); counted by
  // the core, never enforced here. Carried for a later ticket's `mayStart` to read.
  readonly maxSessions?: number;
}

/** The provider limit gate's tunable timings (#543, provider-limit.ts); every field has `DEFAULT_PROVIDER_GATE_TIMINGS`'s value when omitted. */
export interface ProviderGateTimings {
  readonly baseDelayMs?: number;
  readonly maxDelayMs?: number;
  readonly maxHintWaitMs?: number;
  readonly maxWaits?: number;
  readonly refuseForMs?: number;
  readonly releaseSpacingMs?: number;
}

export interface PivotCoreOptions {
  models: Models | (() => Models);
  readonly executorImages?: ImageProcessor;
  mainModel: ModelRef;
  // The model of every Executor without a model of its own: the built-in one and entries that name none.
  executorModel: ModelRef;
  // `reportLanguage`: the language every Report, question and progress note is written in, as a code such as `ko`. Set,
  // every new Ticket is named in it and detection is skipped (language.ts). Absent: the message that opens each Ticket
  // decides, by its script.
  reportLanguage?: string;
  // `input.mode`: how a person's own message reaches a turn that is already going, in the Main Session and in a Ticket's
  // Executor. Absent or "queue": it waits for the turn to end, which is what Pivot did before the setting existed.
  inputMode?: InputMode;
  // Main's thinking level, and the level every Executor falls back to.
  thinkingLevel?: ModelThinkingLevel;
  // The level every Executor's Tickets run at, when the settings file gives the Executor one of its own
  // (`models.executor.thinkingLevel`). A Ticket's own request and an Executor's own setting sit above it; absent, the
  // Executors follow `thinkingLevel` exactly as before.
  executorThinkingLevel?: ModelThinkingLevel;
  telemetry?: TelemetryContext;
  // `telemetry.profile` (#695, T-350): `dev` lets an investigation record keep a short content sample; `prod`, the
  // default, keeps lengths and shapes only.
  observationProfile?: ObservationProfile;
  now?: () => number;
  // The configured Executors by id. Several may be listed; a Ticket stores the id it runs on.
  executors?: Readonly<Record<string, ExecutorEntryOptions>>;
  // The id a Ticket gets when its creator names none. Absent: the built-in Executor, which needs `builtinExecutor`.
  defaultExecutor?: string;
  // The built-in Executor, always available under BUILTIN_EXECUTOR_ID when this is given. The host derives every value.
  builtinExecutor?: BuiltinExecutorOptions;
  // The Main Session's working directory. Main now holds coding tools (`@pivot/agent-entries` 02), and a conversation's
  // cwd is where a relative path resolves; the host passes the agent home. Absent: Main has no environment and a path tool
  // refuses everything.
  mainWorkDir?: string;
  messengers: readonly string[];
  // `composed.homeChannel` (issue 05): the entry a new Thread answers through when its own source has none. Absent:
  // such a Thread keeps answering in plain text in Main, exactly as today.
  homeChannel?: string;
  // The Durable extensions of the agent entries scoped to Main, named in settings order and resolved in the registry at
  // open. Empty or absent: Main's bundle is the core's own, byte for byte as before.
  mainExtensions?: readonly string[];
  // Built and started per open with a scoped read of the core API and a read-only SourceContext.
  watchdogs?: readonly WatchdogFactory[];
  // Receives a Watchdog that failed to build, start or stop. Absent: reported through `onReport` as an extension error.
  onWatchdogError?: (error: unknown) => void;
  env?: HarnessOptions["env"];
  mainPrompt?: string;
  // Appended after the Main or Executor core text, never replacing it: the host's prompt layers.
  mainPromptSuffix?: string;
  executorPromptSuffix?: string;
  // Per-Ticket git worktrees (create_ticket's `workspace`). Absent: create_ticket refuses a workspace.
  workspaces?: Workspaces;
  // Runs a Ticket's done-when check (`create_ticket`'s `doneWhen`) before a ready Report is recorded. Absent: no Ticket
  // carries a check, and nothing about a Report changes.
  doneChecks?: DoneChecks;
  testHooks?: PivotTestHooks;
  // The reply nudge (reply-nudge.ts): a Main run asked to answer in a messenger thread that ends in text without `reply`
  // is asked once more. Off in the core, so a scripted Main that ends its turns with filler text sees nothing new; the
  // host turns it on.
  replyNudge?: boolean;
  // The loop stop (loop-stop.ts): after this many rounds in a row of the same tool calls in one Main run, Main is told it
  // is repeating itself; after as many more, the run ends. Absent or 0: off, and Main's runs are what they were; the
  // host sets it from `main.loopRounds`.
  mainLoopRounds?: number;
  restartLimit?: number;
  // The provider limit gate's timings (#543, provider-limit.ts): the waits of the one backoff per provider that every
  // model request shares. Absent: DEFAULT_PROVIDER_GATE_TIMINGS; the host leaves it unset, tests shorten it.
  providerGate?: ProviderGateTimings;
  // A gate a host created itself (#545, host cache-keeper.ts) instead of timings: the host that keeps the prompt cache
  // warm builds the gate around its models, so the keeper can ask it without waiting (`tryBegin`). The core keeps that
  // instance, wraps no models of its own (the host's already send every request through it) and adds its notice
  // listener. Checked by its shape (`isProviderGate`); typed `unknown` because naming the gate's interface would tie
  // options.ts into the gate's import cycle with runtime-context.ts.
  providerGateInstance?: unknown;
  // Main's compaction policy, over the common policy (harness-settings.ts) every conversation follows by its model's window. Omitted
  // fields and Executor conversations take the common policy. `backgroundPercent` is where background compaction starts as a
  // percent of the window of the model that reads Main, resolved by `mainCompactionOf` so it follows a change of model. @slice S8
  compaction?: MainCompactionPolicy;
  outboxSweepMs?: number;
  // How long a newly created Ticket's Thread may stay silent before the core writes the held opening line (outbox.ts
  // OPEN_NOTICE_DELAY_MS, default 60000). Main's own reply is what a person should see; this only bounds the silence.
  openNoticeDelayMs?: number;
  // How long `deliver` waits for the previous period to settle before it rejects `unavailable` (default RESUME_WAIT_MS).
  resumeWaitMs?: number;
  // How long `stop` waits for the Ticket task to end before it rejects `unavailable` (default STOP_WAIT_MS).
  stopWaitMs?: number;
  // Receives non-fatal failures: Durable's own reports, and an extension that threw in `deliver` outside a task.
  onReport?: HarnessOptions["onReport"];
  // Receives one PivotEvent per lifecycle step, after the step is committed. A listener that throws is ignored.
  onEvent?: (event: PivotEvent) => void;
  // codemode in the Main Session (`.scratch/codemode/issues/02`), off by default (the Executor's is on). Main has no work
  // tools, so a script there can only compose the core's own tool list; the Router and completion rules still hold because every call a
  // script makes is a call through the same tool execution API, with the same Receipts and the same deterministic ids.
  readonly mainCodemode?: boolean;
  // The Main Session's codemode section budget; 0 lists no declarations.
  readonly mainCodemodeInlineBudget?: number;
  // The zone the read tools render times in (`read_health`, `read_tickets`). Absent or
  // "UTC": ISO 8601 UTC exactly as before. The compaction snapshot stays UTC either way.
  readonly timeZone?: string;
  // The host's resolved map from a stored package name to the entry id it is now (compose.ts), read and validated at
  // that boundary. `open()` runs the one-time identity migration (migrate-identity.ts) against it before every open;
  // `parseTriggerRef` reads the same map to accept a legacy `extension:instance:triggerId` the model may still quote
  // from before the migration (03). Absent: treated as `{}`, so only the person's own rename still applies.
  readonly migrateIdentity?: Readonly<Record<string, IdentityResolution>>;
}

// The settings a running core can change without a restart: the models, the thinking level, the built-in Executor's turn
// limit and the host's prompt layers. A given field replaces the current value; an absent one changes nothing.
export interface LiveSettings {
  readonly mainModel?: ModelRef;
  readonly executorModel?: ModelRef;
  readonly thinkingLevel?: ModelThinkingLevel;
  // `models.executor.thinkingLevel`: read at each Assignment, so a Ticket that starts after the change gets it.
  readonly executorThinkingLevel?: ModelThinkingLevel;
  /** Null clears the override and restores the built-in default. */
  readonly maxTurns?: number | null;
  // `input.mode`: read at each admission a person starts, so the next message the person sends follows it.
  readonly inputMode?: InputMode;
  // Main's composed layers. Written to the Main Session at once, so its next turn carries them; an empty string drops them.
  readonly mainPromptSuffix?: string;
  // The Executors' composed layers. Read at each Assignment, so a Ticket that starts after the change gets them and a
  // running Executor conversation keeps the text it was opened with.
  readonly executorPromptSuffix?: string;
}

export interface PivotCore {
  readonly facet: Facet<Principal>;
  open(input: { storage: Storage; registry: RegistryReader; standby?: boolean }): Promise<RunningPivot>;
  // Applies `live` to what runs next: the Main Session from its next turn, a Ticket from its next Assignment. A run in
  // progress keeps the settings it started with. Before `open` and after a close it only records the values for the next open.
  reconfigure(live: LiveSettings): Promise<void>;
}

export interface RunningPivot {
  readonly core: ConsoleCore;
  /** Start recovery and sources only after the supervisor has verified the public route. */
  activate(): Promise<void>;
  /** Close admission synchronously, then wait for work already admitted. */
  drain(signal: AbortSignal, mode?: "handover"): Promise<void>;
  /** Read the work that a drain would wait for without closing admission. */
  pendingWork(): Promise<Record<string, number>>;
  resume(): void;
  /** Count a host extension call through its last continuation on the same work barrier. */
  withExtension<T>(call: (core: Pick<ConsoleCore, "receive">) => Promise<T>): Promise<T>;
  readonly closed: Promise<{ kind: "closed" } | { kind: "failed"; error: unknown }>;
  close(): Promise<void>;
  // After an extension hot reload: stops every messenger and Watchdog this open started, then starts the messengers from
  // the extension table as it is now and the Watchdogs from `watchdogs` (absent: the factories it started with). The
  // Harness, Main and running Tickets are untouched; an Executor is looked up in the table at each use already.
  restartSources(input?: { readonly watchdogs?: readonly WatchdogFactory[]; readonly install?: () => Promise<void> }): Promise<void>;
}
