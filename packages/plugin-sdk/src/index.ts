export const PLUGIN_SDK_PACKAGE_NAME = "@pivot/plugin-sdk";

export type {
  ExecutorContext,
  PluginContext,
  PluginCore,
  SourceContext,
  SourceCursors,
  ThreadCursor,
} from "./context.ts";
export type {
  ExecutorAgentProfile,
  ExecutorConversation,
  ExecutorRun,
  RunOutcome,
  RunStatus,
} from "./executor.ts";
export type { HealthEntry, HealthStatus } from "./health.ts";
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
