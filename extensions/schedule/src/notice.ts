// The two lines a schedule sends to Main when a round did not do its work: one that says a round was skipped and why (the
// Ticket is busy, the period is full, Pivot is closing), and one that says the schedule ended. They go through `receive`
// like any other Trigger, because an extension cannot post in a Channel itself, and their ids name the round so a restart
// repeats the line rather than sending it twice.
import { DEFAULT_TIME_ZONE, entryId, threadKey, type Trigger } from "@pivot/extension-api";
import type { EndReason, RefusalWhy, ScheduleItem } from "./store.ts";
import { wallClock } from "./zone.ts";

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

/** How a round that was skipped reads: why the Target could not take it this time. */
export function skipReasonText(why: RefusalWhy): string {
  switch (why) {
    case "attention":
      return "the Ticket is waiting for a person's answer, so the message would pile up behind the question";
    case "too_many":
      return "this entry already handed the Ticket its limit of messages for its current period";
    case "unavailable":
      return "Pivot is closing or could not hand it over";
    case "stopped":
      return "the Ticket it wakes was stopped";
    case "unknown_ticket":
      return "the Ticket it wakes no longer exists";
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
  const last = item.lastResult === undefined ? "" : `, last fire ${wallClock(item.lastResult.atMs, zone)} ${item.lastResult.kind}${item.lastResult.why === undefined ? "" : ` (${item.lastResult.why})`}`;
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

/** One round that was skipped, in the words the notice carries. */
export interface SkipSentence {
  readonly item: ScheduleItem;
  // The due slot that was skipped: it identifies the round, so a repeated look sends one line.
  readonly nominalDueMs: number;
  readonly why: RefusalWhy;
  // Where the schedule goes next; absent when no slot follows.
  readonly nextDueMs?: number;
  // The skipped round was the last one: repeated refusals paused the schedule, so it has no next round until resumed.
  readonly paused?: true;
}

/**
 * The notice that says one round was skipped and why, with the next run in the person's wall clock: the next round keeps
 * its normal rhythm, so a person never has to wonder whether the message was lost.
 */
export function skipNoticeTrigger(sentence: SkipSentence, options: EndNoticeOptions): Trigger {
  const zone = sentence.item.zone === "" ? (options.timeZone ?? DEFAULT_TIME_ZONE) : sentence.item.zone;
  const next = sentence.nextDueMs === undefined ? "-" : `${wallClock(sentence.nextDueMs, zone)} (${zone})`;
  const after =
    sentence.paused === true
      ? " Tell the person in one line why they did not hear from it this time, and that it paused itself after repeated refusals until they resume it."
      : " Tell the person in one line why they did not hear from it this time; the next round comes at its normal time.";
  return {
    source: { entry: entryId(options.entry) },
    triggerId: `schedule-skip:${sentence.item.id}:${String(sentence.nominalDueMs)}`,
    threadKeys: [threadKey(options.threadKey)],
    author: { id: "schedule", name: "Schedule" },
    addressed: true,
    receivedAt: options.receivedAt,
    text: `[event schedule ${sentence.item.id}] schedule skipped: ${sentence.item.name} - this round was skipped because ${skipReasonText(sentence.why)}. next: ${next}.${after}`,
    raw: { scheduleId: sentence.item.id, notice: "skipped", why: sentence.why, nominalDueMs: sentence.nominalDueMs, ...(sentence.paused === true ? { paused: true } : {}) },
  };
}
