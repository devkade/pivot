export const PLUGIN_SDK_PACKAGE_NAME = "@pivot/plugin-sdk";

export { systemClock } from "./clock.ts";
export type { Clock } from "./clock.ts";
export { DEFAULT_TIME_ZONE, formatTime, isTimeZone } from "./time.ts";
export { definePivotPluginDefinition } from "./definition.ts";
export type {
  CheckResult,
  ExecutorInstance,
  HostServices,
  MessengerRef,
  PivotPluginDefinition,
  PluginInstance,
} from "./definition.ts";
export type {
  ExecutorContext,
  PluginContext,
  PluginCore,
  SourceContext,
  SourceCursors,
  ThreadCursor,
} from "./context.ts";
export { profilePrompt } from "./executor.ts";
export type {
  ExecutorAgentProfile,
  ExecutorConversation,
  ExecutorRun,
  RunOutcome,
  RunStatus,
  ThinkingLevel,
} from "./executor.ts";
export type { HealthEntry, HealthStatus } from "./health.ts";
export { OperatorError } from "./operator-error.ts";
export type { PluginSetup, SetupChoice, SetupContext, SetupResult } from "./setup.ts";
export { contributePivotPlugin, definePivotPlugin } from "./plugin.ts";
export type {
  Delivery,
  ExecutorPlugin,
  MessengerPlugin,
  PivotPlugin,
  PivotPluginContribution,
  PivotPluginKind,
  PluginHandle,
  SendAttempt,
  SourcePlugin,
  StartResult,
  WatchdogPlugin,
} from "./plugin.ts";
export type { Assignment, AssignmentReason, Report, ReportState } from "./report.ts";
export { threadKey } from "./thread.ts";
export type { ThreadKey } from "./thread.ts";
export type { Author, Receive, SourceInstance, Trigger } from "./trigger.ts";
export type { ReceiptSnapshot, TicketSnapshot, WatchdogFactory, WatchdogReader } from "./watchdog-reader.ts";
