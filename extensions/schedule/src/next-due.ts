// When a rule is due, and when it is due next. Pure arithmetic on epoch milliseconds: the wall-clock reading that turns
// "평일 8시" into an instant belongs to the grammar (`parse.ts`) and, from the row that adds it, to a zone calendar here.
import type { ScheduleRule } from "./store.ts";

/** The due slots a schedule has reached by `now`, counted from the slot it was waiting for. */
export interface DueSlots {
  // The newest due slot at or before `now`: the one fire reports.
  readonly nominal: number;
  // How many slots were reached in total, this one included. One fire stands in for all of them.
  readonly count: number;
}

/**
 * The slots reached by `now`, counted from the slot the schedule was waiting for (`nextDueMs`, never the rule's anchor:
 * a schedule made at 08:00 and first due at 08:10 has not missed 08:00). Undefined while its slot is still ahead.
 */
export function slotsDue(rule: ScheduleRule, nextDueMs: number, now: number): DueSlots | undefined {
  if (now < nextDueMs) return undefined;
  if (rule.kind === "once") return { nominal: nextDueMs, count: 1 };
  const count = Math.floor((now - nextDueMs) / rule.everyMs) + 1;
  return { nominal: nextDueMs + (count - 1) * rule.everyMs, count };
}

/** The slot after the one that just fired: the rhythm continues from the due slot, not from when the fire happened. */
export function nextDueAfter(rule: ScheduleRule, nominalDueMs: number): number {
  if (rule.kind === "once") return nominalDueMs;
  return nominalDueMs + rule.everyMs;
}

/** The first slot at or after `at`: where a new schedule starts, so one never fires in the past. */
export function firstDueAtOrAfter(rule: ScheduleRule, at: number): number {
  if (rule.kind === "once") return rule.atMs;
  if (at <= rule.anchorMs) return rule.anchorMs;
  return rule.anchorMs + Math.ceil((at - rule.anchorMs) / rule.everyMs) * rule.everyMs;
}
