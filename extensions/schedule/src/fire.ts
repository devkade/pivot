// The text a due schedule hands the Ticket or Main, and the Trigger that carries it. The header is what tells a model this
// is not a person's new instruction, and "next:" is the only place a schedule's future is visible to a person in this row.
import { readFileSync } from "node:fs";
import { DEFAULT_TIME_ZONE, entryId, threadKey, type Trigger } from "@pivot/extension-api";
import type { ScheduleItem } from "./store.ts";
import { wallClock } from "./zone.ts";

// The sentence that bounds what a wake-up may do lives in ../prompts/ so it can be tuned as prose; it is this extension's
// own asset, read once at load. One trailing newline is the file's, not the text's.
const FIRE_ACTION = readFileSync(new URL("../prompts/fire-action.md", import.meta.url), "utf8").replace(/\n$/, "");

/** The fire's own identity: the schedule and the due slot it stands for. A repeat of one slot is one fire, in the core. */
export function fireIdOf(id: string, nominalDueMs: number): string {
  return `schedule:${id}:${String(nominalDueMs)}`;
}

/** How late the fire is, in whole minutes, as the text and the log report it. */
export function lateMinutes(lateMs: number): number {
  return Math.floor(Math.max(0, lateMs) / 60_000);
}

/** What one fire says about itself: the slot it stands for, how late it is, and where the schedule goes next. */
export interface FireSentence {
  readonly item: ScheduleItem;
  readonly nominalDueMs: number;
  // Due slots this fire stands in for besides `nominalDueMs`.
  readonly missed: number;
  readonly lateMs: number;
  // Where the schedule goes next; absent when this fire ends it.
  readonly nextDueMs?: number;
}

/**
 * The sentence a fire carries. The times are the schedule's own zone's wall clock, `YYYY-MM-DD HH:MM`, so the next run reads
 * as the hour a person knows; a one-shot says `next: -` because there is nothing after it.
 */
export function fireText(sentence: FireSentence, timeZone: string = DEFAULT_TIME_ZONE): string {
  const zone = sentence.item.zone === "" ? timeZone : sentence.item.zone;
  const lateness = lateMinutes(sentence.lateMs);
  const when = [wallClock(sentence.nominalDueMs, zone), lateness > 0 ? `late ${lateness}m` : undefined, sentence.missed > 0 ? `missed ${sentence.missed}` : undefined]
    .filter((part) => part !== undefined)
    .join(", ");
  const lines = [
    `[event schedule ${sentence.item.id}] schedule fired: ${sentence.item.name}`,
    `when: ${when} (${zone})`,
    `next: ${sentence.nextDueMs === undefined ? "-" : `${wallClock(sentence.nextDueMs, zone)} (${zone})`}`,
    // Whether the person's standing brief gave this schedule the permission to start Tickets (#692): the same fact the
    // core enforces, said where Main reads it, so the wrapper below can point at it instead of guessing.
    `may start tickets: ${sentence.item.mayStart === true ? "yes" : "no"}`,
    sentence.item.brief,
    FIRE_ACTION,
  ];
  return lines.join("\n");
}

/** Where a fire's Trigger comes from: this entry, the notify Thread, and when it was raised. */
export interface FireTriggerOptions {
  readonly entry: string;
  // The Thread a person can answer in: the notify messenger's home Thread.
  readonly threadKey: string;
  readonly receivedAt: number;
  readonly timeZone?: string;
}

/** The Trigger one fire hands over: its id names the due slot, so the core dedupes a repeated look at the same slot. */
export function fireTrigger(sentence: FireSentence, options: FireTriggerOptions): Trigger {
  const result = sentence.item.lastResult;
  return {
    source: { entry: entryId(options.entry) },
    triggerId: fireIdOf(sentence.item.id, sentence.nominalDueMs),
    threadKeys: [threadKey(options.threadKey)],
    author: { id: "schedule", name: "Schedule" },
    addressed: true,
    // Explicitly, never absent: a fire nobody gave the permission to start work may not start a Ticket, and a schedule
    // that was given it says so (`mayStart` in the store, `schedule_set`'s `mayStart`).
    mayStart: sentence.item.mayStart === true,
    receivedAt: options.receivedAt,
    text: fireText(sentence, options.timeZone),
    raw: {
      scheduleId: sentence.item.id,
      nominalDueMs: sentence.nominalDueMs,
      missed: sentence.missed,
      lateMs: sentence.lateMs,
      target: sentence.item.target.kind,
      // What the schedule's own history says, which a reader of the raw data (a test, an eval) can check.
      ...(result === undefined ? {} : { lastResult: result.kind }),
    },
  };
}
