// The one line a schedule sends to Main when it stops for a reason the person did not choose: a schedule that ends in
// silence is the failure nobody sees. It goes through `receive` like any other Trigger, because an extension cannot post
// in a Channel itself.
import { DEFAULT_TIME_ZONE, entryId, formatTime, threadKey, type Trigger } from "@pivot/extension-api";
import type { EndReason, ScheduleItem } from "./store.ts";

/** How a schedule's end reads, in the words a person would use. */
export function endReasonText(reason: EndReason): string {
  switch (reason) {
    case "cancelled":
      return "cancelled by the person";
    case "ticket-stopped":
      return "the Ticket it wakes was stopped";
    case "unknown-ticket":
      return "the Ticket it wakes no longer exists";
    case "until":
      return "it reached the end the person set";
    case "undelivered":
      return "its one fire could not be delivered";
    case "expired":
      return "it came due while Pivot was down for longer than the catch-up window";
  }
}

/** Where a schedule's end notice is raised from, in the same place a fire is. */
export interface EndNoticeOptions {
  readonly entry: string;
  readonly threadKey: string;
  readonly receivedAt: number;
  readonly timeZone?: string;
}

/** The notice that says a schedule ended: one small Trigger to Main, which tells the person in a sentence. */
export function endNoticeTrigger(item: ScheduleItem, reason: EndReason, options: EndNoticeOptions): Trigger {
  const zone = item.zone === "" ? (options.timeZone ?? DEFAULT_TIME_ZONE) : item.zone;
  const last = item.lastResult === undefined ? "" : `, last fire ${formatTime(item.lastResult.atMs, zone)} ${item.lastResult.kind}${item.lastResult.why === undefined ? "" : ` (${item.lastResult.why})`}`;
  return {
    source: { entry: entryId(options.entry) },
    triggerId: `schedule-end:${item.id}:${reason}`,
    threadKeys: [threadKey(options.threadKey)],
    author: { id: "schedule", name: "Schedule" },
    addressed: true,
    receivedAt: options.receivedAt,
    text: `[event schedule ${item.id}] schedule ended: ${item.name} - ${endReasonText(reason)}${last}. Tell the person in one line; nothing asks them to act.`,
    raw: { scheduleId: item.id, notice: "ended", endReason: reason },
  };
}
