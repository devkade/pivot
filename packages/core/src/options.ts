import type { Models, ModelThinkingLevel } from "@earendil-works/pi-ai";
import type { CompactionSettings, HarnessOptions, ModelRef, RegistryReader, Storage } from "@earendil-works/pi-durable";
import type { TelemetryContext } from "@earendil-works/pi-telemetry";
import type { Facet, Principal } from "@earendil-works/chord";
import type { WatchdogFactory } from "@pivot/extension-api";
import type { ConsoleCore, PlanApproval } from "./api.ts";
import type { PivotEvent } from "./events.ts";
import type { PivotTestHooks } from "./failpoints.ts";
import type { IdentityResolution } from "./migrate-identity.ts";

// A Ticket's repository as create_ticket stored it: the repository's root, the branch the Ticket's worktree takes, and
// the commit it starts from (null: the remote's default branch, fetched when the worktree is made).
export interface TicketWorkspace {
  readonly root: string;
  readonly branch: string;
  readonly base: string | null;
}

// The host's git (host workspace.ts). `resolve` checks what Main asked for when the Ticket is created and rejects what
// cannot be a workspace; `prepare` makes the Ticket's worktree under its work directory, or reuses the one already there,
// and returns where the Executor starts, the base it was made from, and the repository's context files as prompt text.
export interface Workspaces {
  resolve(input: { readonly path: string; readonly branch?: string; readonly base?: string; readonly defaultBranch: string }): Promise<TicketWorkspace>;
  prepare(input: TicketWorkspace & { readonly workDir: string }, signal: AbortSignal): Promise<{ readonly cwd: string; readonly base: string; readonly context: string }>;
}

// What the built-in Executor needs; the host derives every value. Nothing here is a default of the core.
export interface BuiltinExecutorOptions {
  // Each Ticket works in <workRoot>/<ticketId>.
  readonly workRoot: string;
  // HOME of every Executor shell.
  readonly agentHome: string;
  readonly maxTurns?: number;
  // Overrides `executorModel` for Tickets on the built-in Executor (`executors.builtin.model`). A Ticket's stored model
  // is what a Resume configures, so this is the only place the choice is made.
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

export interface PivotCoreOptions {
  models: Models | (() => Models);
  mainModel: ModelRef;
  // The model of every Executor without a model of its own: the built-in one and entries that name none.
  executorModel: ModelRef;
  thinkingLevel?: ModelThinkingLevel;
  telemetry?: TelemetryContext;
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
  // How many ready Reports one Assignment may return to its Executor for an unmet required plan criterion before the
  // unmet criteria open a blocking question in the Ticket's Inbox. A count; absent or omitted is 1 (the plan's rule: one
  // return, then a person). Reset when the Inbox question is opened.
  planRetryLimit?: number;
  // Whether the card's required criteria decide completion (`required`, the default: an unmet one returns the Ready
  // and, past planRetryLimit, goes to the Inbox) or are only recorded (`off`: the Ticket completes and the failure is
  // carried as `unverified` on the completion and in the reads). The judgement itself always runs, in both modes.
  planGate?: "off" | "required";
  // Whether a Ticket's proposed plan card waits for a person (`on`, the default) or is approved by the core once its
  // rules pass (`off`). The card, its criteria, the ledger and the result are the same in both modes.
  planApproval?: PlanApproval;
  // Whether a Ticket can only open from an approved card. The host turns it on for a deployment; a test harness that
  // drives the Console core directly leaves it off, and the create gate's own tests turn it on.
  planRequired?: boolean;
  // Main's compaction policy, over the common policy (harness-settings.ts) every conversation follows by its model's window. Omitted
  // fields and Executor conversations take the common policy. @slice S8
  compaction?: CompactionSettings;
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
  /** Null clears the override and restores the built-in default. */
  readonly maxTurns?: number | null;
  // Main's composed layers. Written to the Main Session at once, so its next turn carries them; an empty string drops them.
  readonly mainPromptSuffix?: string;
  // The Executors' composed layers. Read at each Assignment, so a Ticket that starts after the change gets them and a
  // running Executor conversation keeps the text it was opened with.
  readonly executorPromptSuffix?: string;
}

export interface PivotCore {
  readonly facet: Facet<Principal>;
  open(input: { storage: Storage; registry: RegistryReader }): Promise<RunningPivot>;
  // Applies `live` to what runs next: the Main Session from its next turn, a Ticket from its next Assignment. A run in
  // progress keeps the settings it started with. Before `open` and after a close it only records the values for the next open.
  reconfigure(live: LiveSettings): Promise<void>;
}

export interface RunningPivot {
  readonly core: ConsoleCore;
  readonly closed: Promise<{ kind: "closed" } | { kind: "failed"; error: unknown }>;
  close(): Promise<void>;
  // After an extension hot reload: stops every messenger and Watchdog this open started, then starts the messengers from
  // the extension table as it is now and the Watchdogs from `watchdogs` (absent: the factories it started with). The
  // Harness, Main and running Tickets are untouched; an Executor is looked up in the table at each use already.
  restartSources(input?: { readonly watchdogs?: readonly WatchdogFactory[] }): Promise<void>;
}
