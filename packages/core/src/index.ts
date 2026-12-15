export type {
  AbortCompactionResult,
  AgentChangeInput,
  ClearInput,
  ClearResult,
  CompactInput,
  CompactionRequestState,
  CompactionRequestView,
  CompactionStatus,
  CompactionTrigger,
  CompactResult,
  AgentSettings,
  ConsoleCore,
  ConsoleEntryPoint,
  ConversationEntry,
  ConversationRef,
  ApprovalView,
  DecisionLedger,
  DecisionRecord,
  DecisionScope,
  DecisionSource,
  PendingDecisionView,
  Core,
  CoreErrorCode,
  CreateTicketInput,
  CreateTicketResult,
  DeliverInput,
  DeliverResult,
  Disposition,
  EntriesPage,
  EntriesQuery,
  EntryKind,
  EntryWatch,
  HealthBoardEntry,
  InboxAction,
  InboxHow,
  InboxMark,
  InboxMarks,
  InboxReportRef,
  PartialAnswer,
  PartialBlock,
  PartialKind,
  ProgressInput,
  ProgressResult,
  QuestionView,
  ReadQuery,
  ReadResult,
  RunningCompaction,
  ReceiveResult,
  Receipt,
  ReplyInput,
  ReplyResult,
  ReportResult,
  RetryInput,
  RetryResult,
  S1aCore,
  S1aEntryPoint,
  S4Core,
  S4EntryPoint,
  StopInput,
  StopResult,
  TicketId,
  TicketPage,
  TicketStage,
  TicketStatus,
  TicketSummary,
  TicketsWhere,
  TicketActivity,
  ConversationActivity,
  TicketView,
  ThreadView,
  WatchEntriesInput,
} from "./api.ts";
export { CoreError } from "./errors.ts";
export { COMPACT_INSTRUCTIONS_MAX } from "./manual-compaction.ts";
export type { PivotEvent } from "./events.ts";
export { FAILPOINTS } from "./failpoints.ts";
export type { FailpointName, PivotProbe, PivotTestHooks } from "./failpoints.ts";
export { BUILTIN_EXECUTOR_ID, builtinExecutorExtension, builtinExecutorPrompt, createBuiltinExecutor } from "./builtin-executor.ts";
export type { BuiltinExecutor } from "./builtin-executor.ts";
export { createPivotCore } from "./runtime.ts";
// The readable half of a Ticket id (`<slug>-<ticketId>`): the slug rules, and the parse back to the bare key.
export { displayIdOf, SLUG_MAX, SLUG_WORDS_MAX, slugOf, slugOfTicket, ticketIdFrom } from "./slug.ts";
export { IdentityMigrationError } from "./migrate-identity.ts";
export type { IdentityResolution } from "./migrate-identity.ts";
export { readStatus } from "./status.ts";
export { readUsage } from "./usage.ts";
export type { UsageAnswer, UsageCall, UsageFacts, UsageReport, UsageRole, UsageTicket, UsageToolCall } from "./usage.ts";
export { requestLabelsOf } from "./request-labels.ts";
// The provider limit gate (#543): the host creates one when its cache keeper (#545) consults it, and reads its refusals.
/** The provider limit gate (#543): the host creates one when its cache keeper (#545) asks it without waiting. */
export { createProviderGate, failureKindOf, isProviderGate, limitKindOf, retryAfterOf, withProviderGate } from "./provider-limit.ts";
/** What the gate admits, refuses, leases and announces to a host that built it around its own models. */
export type { GateAdmission, ProviderFailureKind, ProviderGate, ProviderLease, ProviderLimitKind, ProviderLimitNotice } from "./provider-limit.ts";
/** How long the gate waits and how many waits one request may sit through (`providerGate` in the settings tests). */
export type { ProviderGateTimings } from "./options.ts";
export type { RequestLabels } from "./request-labels.ts";
// The stored-entry read boundary: a Report's own fields, its surface or the bounded reason it was refused, and its
// unreadable-picture kind. The page and the e2e read an entry through this rather than restating the rules.
export { reportOf } from "./report-entry.ts";
/** The canonical numbered chat card and its number map, shared by the chat relay and the Console's option numbering. */
export { renderInterviewText } from "./interview-surface.ts";
/** The owner-scoped Ticket file resolution shared by Report admission and the host's Console file route. */
export { resolveTicketFile, relativeTicketPathProblem, ticketDirectoryOf, worktreeDirectoryOf } from "./ticket-files.ts";
/** The roots and outcome of resolving a Ticket file path. */
export type { TicketFileRoots, TicketFileResolution } from "./ticket-files.ts";
export { watchdogReaderOf } from "./watchdogs.ts";
export type { FailedReceipt, PendingReceipt, PivotStatus, StatusOptions, ThreadLastTrigger } from "./status.ts";
export type { BuiltinExecutorOptions, ExecutorEntryOptions, LiveSettings, PivotCore, PivotCoreOptions, RunningPivot } from "./runtime.ts";
/** The settings file's `input.mode`, and one message's own pick of it: how a person's message reaches a running turn. */
export type { InputChoice, InputMode } from "./input-mode.ts";
/** Taking a person's message back before the conversation places it, and what the conversation answered. */
export type { WithdrawInput, WithdrawResult } from "./api.ts";
/** The three values a message's `mode` may name, in the order a surface offers them. */
export { INPUT_CHOICES } from "./input-mode.ts";
/** The wait budget of an automatic input queued behind a run that is going: its queue policy (#701). */
export { WAIT_BUDGET_MS } from "./input-mode.ts";
export type { TicketWorkspace, Workspaces, ChangedFiles, PullFiles, DoneChecks, DoneCheckResult } from "./options.ts";
/** The investigation records (#695): the profile that decides which records may keep content, and the record shapes. */
export type { ObservationProfile, Observations, SubmissionKind, ToolResultShape } from "./observe.ts";
/** The record names a reader queries telemetry by, the commit observer that writes them, and the tool result shape reader. */
export { observeHarness, PROVIDER_RETRIES_METRIC, PROVIDER_RETRY_RECORD, RUN_RECORD, SUBMISSION_RECORD, submissionKindOf, TICKET_IDLE_RECORD, TOOL_RESULT_RECORD, toolResultShape } from "./observe.ts";
