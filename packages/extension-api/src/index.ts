export const EXTENSION_SDK_PACKAGE_NAME = "@pivot/extension-api";

export { systemClock } from "./clock.ts";
export type { Clock } from "./clock.ts";
export { entryId, isEntryId } from "./entry.ts";
export type { EntryId } from "./entry.ts";
export type { Binding, CompletionJudge, CompletionVerdict, StartJudge } from "./judges.ts";
export { DEFAULT_TIME_ZONE, formatTime, isTimeZone } from "./time.ts";
export { definePivotExtensionDefinition } from "./definition.ts";
export type {
  CheckResult,
  ExecutorInstance,
  HostServices,
  MessengerRef,
  PivotExtensionDefinition,
  ExtensionInstance,
} from "./definition.ts";
export type {
  ExecutorContext,
  ExtensionContext,
  ExtensionCore,
  SourceContext,
  SourceCursors,
  ThreadCursor,
} from "./context.ts";
export { profilePrompt } from "./executor.ts";
export type {
  Evidence,
  ExecutorAgentProfile,
  ExecutorConversation,
  ExecutorRun,
  RunOutcome,
  RunStatus,
  ThinkingLevel,
  TicketPath,
} from "./executor.ts";
export type { HealthEntry, HealthStatus } from "./health.ts";
export { OperatorError } from "./operator-error.ts";
export type { ExtensionSetup, SetupChoice, SetupContext, SetupResult } from "./setup.ts";
export { contributePivotExtension, definePivotExtension } from "./extension.ts";
export type {
  Delivery,
  ExecutorExtension,
  MessengerExtension,
  PivotExtension,
  PivotExtensionContribution,
  PivotExtensionKind,
  ExtensionHandle,
  SendAttempt,
  SourceExtension,
  StartResult,
  WatchdogExtension,
} from "./extension.ts";
export type { Assignment, AssignmentReason, Report, ReportState } from "./report.ts";
export { threadKey } from "./thread.ts";
export type { ThreadKey } from "./thread.ts";
export type { Author, Receive, SourceInstance, Trigger } from "./trigger.ts";
export type { ReceiptSnapshot, TicketSnapshot, WatchdogFactory, WatchdogReader } from "./watchdog-reader.ts";
