export const EXTENSION_SDK_PACKAGE_NAME = "@pivot/extension-api";

export { systemClock } from "./clock.ts";
export type { Clock } from "./clock.ts";
export { entryId, isEntryId } from "./entry.ts";
export type { EntryId } from "./entry.ts";
export type { BlockCloseEvent, BlockDeltaEvent, BlockEvent, BlockKind, BlockMeta, BlockOpenEvent, GenerationEndEvent } from "./block-events.ts";
export { ATTACH_POINTS, CONTRACT_VERSIONS } from "./attach-points.ts";
export type { AttachPoint, ExtensionAPIs, ExtensionContracts } from "./attach-points.ts";
export * from "./browser.ts";
export * from "./emphasis.ts";
export { isViewAPI, type PanelProjection, type PanelSnapshot, type ViewAPI } from "./view.ts";
export type { TriggerAPI } from "./trigger-api.ts";
export type { ChannelAPI, ChannelPost, ChannelSendResult, SendAttempt } from "./channel-api.ts";
export { postIsAfter } from "./channel-api.ts";
export { splitText, textLength } from "./text.ts";
export {
  decodeImageData,
  IMAGE_MAX_BASE64_BYTES,
  IMAGE_MAX_EDGE,
  IMAGE_REQUEST_MAX_BYTES,
  IMAGE_UPLOAD_MAX_BYTES,
  IMAGES_PER_MESSAGE_MAX,
  INLINE_IMAGE_MIME_TYPES,
  imageDimensions,
  imageRefOf,
  preparationLimits,
  sniffImageMimeType,
} from "./image.ts";
export type { ImageMimeType, ImageRef, TriggerImage } from "./image.ts";
export { prepareImage } from "./prepare-image.ts";
export type { TextLimit, TextUnit } from "./text.ts";
export { verifyHmac, verifySecret, WEBHOOK_BODY_BYTES, WEBHOOK_MAX_HEADERS } from "./webhook-api.ts";
export type { DoorRoute, PublicReply, PublicRoute, VerifiedSender, WebhookAPI, WebhookRequest, WebhookRoute, WebhookTrigger } from "./webhook-api.ts";
export { agentRole, CORE_EXTENSION_NAMES } from "./agent-api.ts";
export { defineReplyPolicy, REPLY_POLICY_NAME } from "./reply-policy.ts";
export type { AgentAPI, ReplyPolicy, ReplySummary, SubagentSpec } from "./agent-api.ts";
export type { Binding, CompletionJudge, CompletionVerdict, StartJudge } from "./judges.ts";
export { DEFAULT_TIME_ZONE, formatTime, isTimeZone } from "./time.ts";
/** The store's rules (C1), so an extension or a test double holds a write to the ones the core holds it to. */
export {
  checkStoreFormat,
  checkStoreKey,
  checkStoreValue,
  commitToStore,
  copyValue,
  STORE_FORMAT,
  STORE_KEY_MAX,
  STORE_MAX_BYTES,
  StoreRefusal,
  storeBytes,
} from "./store.ts";
/** Why the store refused a read or a commit. */
export type { StoreRefusalReason } from "./store.ts";
export { definePivotExtensionDefinition } from "./definition.ts";
export type { CheckResult, HostServices, MessengerRef, PivotExtensionDefinition } from "./definition.ts";
export type {
  DeliveryRefusal,
  ExecutorContext,
  ExecutorCore,
  ExtensionContext,
  ExtensionCore,
  ExtensionStateValue,
  ExtensionStore,
  Activity,
  SourceContext,
  SourceCursors,
  SourceDelivery,
  ThreadCursor,
} from "./context.ts";
export { checkEvidence, inputText, profilePrompt, ticketPath, type ExecutorInput, type ExecutorImage, type ExecutorText } from "./executor.ts";
export type {
  AssignmentProgress,
  Claim,
  ClaimStore,
  Evidence,
  ExecutorAgentProfile,
  ExecutorConversation,
  ExecutorRun,
  ProgressOutcome,
  RunOutcome,
  RunStatus,
  ThinkingLevel,
  TicketPath,
} from "./executor.ts";
export type { HealthEntry, HealthStatus } from "./health.ts";
export { PersonError } from "./person-error.ts";
export type { ExtensionSetup, SetupChoice, SetupContext, SetupResult } from "./setup.ts";
export { contributePivotExtension, definePivotExtension } from "./extension.ts";
export type {
  Delivery,
  ExecutorAPI,
  ExecutorExtension,
  PivotExtension,
  PivotExtensionContribution,
  PivotExtensionKind,
  ExtensionHandle,
  SourceExtension,
  StartResult,
  SurfaceExtension,
  WatchdogExtension,
} from "./extension.ts";
export type {
  Assignment,
  AssignmentReason,
  InterviewInput,
  InterviewOption,
  InterviewQuestion,
  QuestionContext,
  Report,
  ReportBlock,
  ReportCompletion,
  ReportObservation,
  ReportStep,
  ReportWork,
  ReportChartLabels,
  ReportChartPoints,
  ReportChartValues,
  ReportChoice,
  ReportCommand,
  ReportGraphEdge,
  ReportGraphNode,
  ReportNext,
  ReportOption,
  ReportParts,
  ReportPicture,
  StoredReportPicture,
  StoredReportStructureColumns,
  ReportState,
} from "./report.ts";
export { cardMarker, parseCardMarker } from "./report.ts";
export { SURFACE_CATALOGS, SURFACE_CATALOG_CONTRACTS, SURFACE_LIMITS } from "./surface.ts";
export type {
  A2uiMessage,
  CreateSurfaceMessage,
  ReportSurface,
  SurfaceCatalog,
  SurfaceCatalogContract,
  SurfaceCatalogId,
  SurfaceCatalogName,
  SurfaceComponent,
  SurfaceLimits,
  SurfaceMessage,
  SurfacePath,
  SurfaceValue,
  UpdateComponentsMessage,
  UpdateDataModelMessage,
} from "./surface.ts";
export { threadKey } from "./thread.ts";
export type { ThreadKey } from "./thread.ts";
export type { Author, CardReply, Receive, ReplyTarget, SourceInstance, Trigger } from "./trigger.ts";
export type { ThreadSnapshot, TicketSnapshot, WatchdogFactory, WatchdogReader } from "./watchdog-reader.ts";
