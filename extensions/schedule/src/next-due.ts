// When a rule is due, and when it is due next. A fixed interval is division; a wall-clock rule is calendar arithmetic in
// the item's own zone (`zone.ts`), so "every weekday at 08:00" keeps its wall clock across a deployment's zone change.
import { insideWindow, nextWallInstant } from "./zone.ts";
import type { ScheduleRule } from "./store.ts";

// A rule whose slots never come back (an exhausted window, a day set that matched nothing) stops here rather than
// looping: a look is bounded work.
const MAX_PROBE = 1000;

/** The due slots a schedule has reached by `now`, counted from the slot it was waiting for. */
export interface DueSlots {
  // The newest due slot at or before `now`: the one fire reports.
  readonly nominal: number;
  // How many slots were reached in total, this one included. One fire stands in for all of them.
  readonly count: number;
}

/** Whether `ms` is a slot of `rule` at all: inside the window for an interval, on its day and reading for a wall rule. */
export function isSlot(rule: ScheduleRule, zone: string, ms: number): boolean {
  if (rule.kind === "interval") return rule.window === undefined || insideWindow(zone, rule.window, ms);
  return true;
}

/** The first slot of `rule` at or after `ms` that is inside its window, or undefined when a thousand attempts find none. */
export function firstSlotAtOrAfter(rule: ScheduleRule, zone: string, ms: number): number | undefined {
  if (rule.kind === "once") return rule.atMs;
  if (rule.kind === "wall") return nextWallInstant(zone, rule.days, rule.hour, rule.minute, ms - 1);
  if (rule.window === undefined) {
    if (ms <= rule.anchorMs) return rule.anchorMs;
    return rule.anchorMs + Math.ceil((ms - rule.anchorMs) / rule.everyMs) * rule.everyMs;
  }
  let candidate = rule.anchorMs + Math.max(0, Math.ceil((ms - rule.anchorMs) / rule.everyMs)) * rule.everyMs;
  for (let probe = 0; probe < MAX_PROBE; probe += 1) {
    if (insideWindow(zone, rule.window, candidate)) return candidate;
    candidate += rule.everyMs;
  }
  return undefined;
}

/**
 * The slots reached by `now`, counted from the slot the schedule was waiting for (`nextDueMs`, never the rule's anchor: a
 * schedule made at 08:00 and first due at 08:10 has not missed 08:00). Undefined while its slot is still ahead.
 */
export function slotsDue(rule: ScheduleRule, zone: string, nextDueMs: number, now: number): DueSlots | undefined {
  if (now < nextDueMs) return undefined;
  let nominal = nextDueMs;
  let count = 1;
  for (;;) {
    const following = nextDueAfter(rule, zone, nominal);
    if (following === undefined || following > now || count >= MAX_PROBE) break;
    nominal = following;
    count += 1;
  }
  return { nominal, count };
}

/** The slot after the one that just fired, or undefined when the rule has none left. */
export function nextDueAfter(rule: ScheduleRule, zone: string, nominalDueMs: number): number | undefined {
  if (rule.kind === "once") return undefined;
  if (rule.kind === "wall") return nextWallInstant(zone, rule.days, rule.hour, rule.minute, nominalDueMs);
  return firstSlotAtOrAfter(rule, zone, nominalDueMs + rule.everyMs);
}

/** The first slot after `at`: where a new schedule starts, so one never fires in the past nor at the instant it was made. */
export function firstDueAtOrAfter(rule: ScheduleRule, zone: string, at: number): number | undefined {
  return firstSlotAtOrAfter(rule, zone, at + 1);
}
