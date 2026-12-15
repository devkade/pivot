// This package's parts: the entry definition, the store it keeps, the look that fires, and what a fire says.
/** The package name an entry names in `settings.json`. */
export const EXTENSION_NAME = "@pivot/extension-schedule";
export { DEFAULT_SCHEDULE_CONFIG, resolveScheduleConfig, type ScheduleConfig } from "./config.ts";
export { pivotExtension, scheduleFromSettings, scheduleSettings, type ScheduleSettings } from "./definition.ts";
export { fireIdOf, fireText, fireTrigger, lateMinutes, type FireSentence, type FireTriggerOptions } from "./fire.ts";
export { scheduleEventLogger, type LogSink } from "./log.ts";
export { firstDueAtOrAfter, nextDueAfter, slotsDue, type DueSlots } from "./next-due.ts";
export { endNoticeTrigger, endReasonText, skipNoticeTrigger, skipReasonText, type SkipSentence } from "./notice.ts";
export { createSchedule, type Schedule, type ScheduleOptions } from "./schedule.ts";
export {
  emptyScheduleState,
  parseScheduleState,
  readScheduleState,
  commitScheduleState,
  scheduleOf,
  withItem,
  SCHEDULE_STORE_KEY,
  SCHEDULE_STORE_VERSION,
  type EndReason,
  type FireKind,
  type LastResult,
  type RefusalWhy,
  type ScheduleItem,
  type ScheduleRule,
  type ScheduleState,
  type ScheduleTarget,
} from "./store.ts";
export { healthOf, sweepDue, type ScheduleEvent, type SweepDeps, type SweepSummary } from "./sweep.ts";
export { wallClock } from "./zone.ts";
