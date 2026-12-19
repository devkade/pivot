// The zone calendar the wall-clock rules are arithmetic on: which local day a moment is, and which moment a local
// reading is. `Intl` is the only time-zone database Node carries, so a local reading is found by asking it what the
// offset was and correcting the guess, and a reading the zone skipped (a DST gap) moves to the next one it did not.
import { formatTime } from "@pivot/extension-api";

const DAY_MS = 86_400_000;

/** A local reading of a moment, to the minute: what a person would see on a wall clock in that zone. */
export interface ZonedParts {
  readonly year: number;
  readonly month: number;
  readonly day: number;
  readonly hour: number;
  readonly minute: number;
  // 0 = Sunday … 6 = Saturday.
  readonly weekday: number;
}

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatterFor(zone: string): Intl.DateTimeFormat {
  const known = formatters.get(zone);
  if (known !== undefined) return known;
  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone: zone,
    hour12: false,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    weekday: "short",
  });
  formatters.set(zone, formatter);
  return formatter;
}

const WEEKDAY_OF: Readonly<Record<string, number>> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

/** The local reading of `ms` in `zone`. */
export function zonedParts(ms: number, zone: string): ZonedParts {
  const parts = new Map(formatterFor(zone).formatToParts(new Date(ms)).map((part) => [part.type, part.value]));
  const hour = Number(parts.get("hour"));
  return {
    year: Number(parts.get("year")),
    month: Number(parts.get("month")),
    day: Number(parts.get("day")),
    // `hour12: false` still reports the midnight hour as 24 in some locales' data.
    hour: hour === 24 ? 0 : hour,
    minute: Number(parts.get("minute")),
    weekday: WEEKDAY_OF[parts.get("weekday") ?? "Sun"] ?? 0,
  };
}

/** The zone's offset from UTC at `ms`, in milliseconds (positive east of Greenwich), to the minute. */
function offsetAt(ms: number, zone: string): number {
  const parts = zonedParts(ms, zone);
  // Seconds are below the resolution a schedule uses, so the reading to the minute is enough to place the offset.
  const asUtc = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute);
  return asUtc - Math.floor(ms / 60_000) * 60_000;
}

/**
 * The moment a local reading names. A reading the zone skipped (the hour a DST change removed) resolves to the next
 * reading it did have, so a rule set at 02:30 runs at 03:00 that day instead of never. A reading the zone had twice (the
 * hour it repeated) resolves to the first of them: one fire, not two.
 */
export function instantOf(zone: string, reading: { year: number; month: number; day: number; hour: number; minute: number }): number {
  const guess = Date.UTC(reading.year, reading.month - 1, reading.day, reading.hour, reading.minute);
  // Start with the pre-transition offset so a repeated reading lands on its first occurrence
  // even east of UTC. Correct ordinary readings that fall after the transition.
  const initial = guess - offsetAt(guess - DAY_MS, zone);
  const candidate = guess - offsetAt(initial, zone);
  if (isReading(zonedParts(candidate, zone), reading)) return candidate;
  // The zone skipped this reading (the hour a DST change removed). The rule runs at the first reading the clock did have
  // after it that day, so 02:30 runs at 03:00 rather than never. Searched at minute resolution around the candidate,
  // because the correction above can land on either side of the gap.
  const target = reading.hour * 60 + reading.minute;
  let best: number | undefined;
  for (let step = -180; step <= 180; step += 1) {
    const probe = candidate + step * 60_000;
    const parts = zonedParts(probe, zone);
    if (parts.day !== reading.day || parts.month !== reading.month || minuteOfDay(parts) < target) continue;
    if (best === undefined || probe < best) best = probe;
  }
  return best ?? candidate;
}

function isReading(parts: ZonedParts, reading: { year: number; month: number; day: number; hour: number; minute: number }): boolean {
  return parts.year === reading.year && parts.month === reading.month && parts.day === reading.day && parts.hour === reading.hour && parts.minute === reading.minute;
}

function addDays(reading: ZonedParts, days: number): { year: number; month: number; day: number } {
  const shifted = new Date(Date.UTC(reading.year, reading.month - 1, reading.day + days));
  return { year: shifted.getUTCFullYear(), month: shifted.getUTCMonth() + 1, day: shifted.getUTCDate() };
}

/** The minutes since local midnight of a reading. */
export const minuteOfDay = (parts: ZonedParts): number => parts.hour * 60 + parts.minute;

/**
 * The first moment strictly after `after` whose local reading is one of `days` at `hour:minute`, or undefined when the
 * next eight days hold none (which only a rule with an empty day set could ask for).
 */
export function nextWallInstant(zone: string, days: readonly number[], hour: number, minute: number, after: number): number | undefined {
  const today = zonedParts(after, zone);
  for (let ahead = 0; ahead <= 8; ahead += 1) {
    const date = addDays(today, ahead);
    const weekday = new Date(Date.UTC(date.year, date.month - 1, date.day)).getUTCDay();
    if (!days.includes(weekday)) continue;
    const instant = instantOf(zone, { ...date, hour, minute });
    if (instant > after) return instant;
  }
  return undefined;
}

/** Whether a moment's local reading falls inside a window: one of its days, from `fromMin` up to but not including `toMin`. */
export function insideWindow(zone: string, window: { readonly days: readonly number[]; readonly fromMin: number; readonly toMin: number }, ms: number): boolean {
  const parts = zonedParts(ms, zone);
  if (!window.days.includes(parts.weekday)) return false;
  const at = minuteOfDay(parts);
  return at >= window.fromMin && at < window.toMin;
}

/** A moment as the schedule's zone shows it, to the minute: what a fire's text carries. */
export function localText(ms: number, zone: string): string {
  return formatTime(ms, zone);
}

/**
 * The wall clock a person reads in the schedule's zone, to the minute: `2026-12-15 08:00`. A fire, a skip notice and a
 * tool's answer say the next run this way so a person sees 08:00 rather than an ISO offset they have to convert.
 */
export function wallClock(ms: number, zone: string): string {
  const parts = zonedParts(ms, zone === "" ? "UTC" : zone);
  const two = (value: number): string => String(value).padStart(2, "0");
  return `${parts.year}-${two(parts.month)}-${two(parts.day)} ${two(parts.hour)}:${two(parts.minute)}`;
}

export { DAY_MS };
