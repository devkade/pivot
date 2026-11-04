export const PLUGIN_NAME = "@pivot/plugin-watchdog";
export { systemClock, type Clock } from "./clock.ts";
export { DEFAULT_WATCHDOG_CONFIG, resolveConfig, type WatchdogConfig } from "./config.ts";
export { detectConnection, detectPendingReceipts, detectStalled, type Finding, type FindingKind } from "./detect.ts";
export { noticeText, triggerOf, WATCHDOG_SOURCE_PLUGIN } from "./notice.ts";
export { ACK_MESSAGE_PREFIX, type ReceiptSnapshot, type TicketSnapshot, type WatchdogReader } from "./reader.ts";
export {
  createWatchdog,
  type TickSummary,
  type Watchdog,
  type WatchdogEvent,
  type WatchdogOptions,
  type WatchdogTestHooks,
} from "./watchdog.ts";
