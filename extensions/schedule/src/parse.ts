// The person's own words, read deterministically: a schedule is a time a person said out loud, and a model guessing at it
// would guess wrong silently. Every shape the grammar takes is listed here and nothing else is inferred; what it cannot
// read it refuses with the list of shapes, so the model asks again in words it does take rather than inventing a rule.
import { isTimeZone } from "@pivot/extension-api";
import { firstDueAtOrAfter } from "./next-due.ts";
import type { ScheduleRule, ScheduleWindow } from "./store.ts";
import { instantOf, nextWallInstant, zonedParts } from "./zone.ts";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** The bounds a rule must respect, all of them from the schedule spec's §4.2. */
export const SCHEDULE_LIMITS = Object.freeze({
  minIntervalMs: 10 * MINUTE,
  oneShotMinLeadMs: MINUTE,
  oneShotMaxLeadMs: 366 * DAY,
  minWindowMs: HOUR,
});

/** The shapes a person may say, as the refusal lists them and the tool description repeats them. */
export const SCHEDULE_SHAPES: readonly string[] = Object.freeze([
  '"in 30m" / "30분 뒤" (one shot, a delay)',
  '"at 7:00" / "오전 7시", "tomorrow 9am" / "내일 9시", "fri 17:30" / "금요일 17:30" (one shot, a wall clock)',
  '"every 2h" / "2시간마다" (a fixed interval, at least 10m)',
  '"every day 8:00" / "매일 8시", "every weekday 8:00" / "평일 8시", "every mon,thu 9:00" / "월요일, 목요일 9시" (a wall clock on days)',
  '"every 30m between 9:00 and 17:00 on weekdays" / "평일 9시~17시 30분마다" (an interval inside a window)',
]);

/** What the words are read against: the instant they mean "now", the zone, and the two limits a test may lower. */
export interface ParseOptions {
  // The instant "now" is, and the zone the person's words are read in.
  readonly now: number;
  readonly zone: string;
  readonly minIntervalMs?: number;
  readonly oneShotMaxLeadMs?: number;
}

/** What the parser says: the rule and its normalized words, or the reason it could not read them and the shapes it takes. */
export type ParseResult =
  | { readonly ok: true; readonly rule: ScheduleRule; readonly text: string; readonly nextDueMs: number }
  | { readonly ok: false; readonly reason: string; readonly shapes: readonly string[] };

const WEEKDAYS = [1, 2, 3, 4, 5];
const WEEKEND = [0, 6];
const EVERY_DAY = [0, 1, 2, 3, 4, 5, 6];
const NAMES: Readonly<Record<string, number>> = {
  sun: 0, sunday: 0, mon: 1, monday: 1, tue: 2, tues: 2, tuesday: 2, wed: 3, weds: 3, wednesday: 3,
  thu: 4, thur: 4, thurs: 4, thursday: 4, fri: 5, friday: 5, sat: 6, saturday: 6,
  // The Korean day letters, as a week-day list writes them ("매주 월·목").
  일: 0, 월: 1, 화: 2, 수: 3, 목: 4, 금: 5, 토: 6,
};

const refused = (reason: string): ParseResult => ({ ok: false, reason, shapes: SCHEDULE_SHAPES });

// The input as the grammar reads it. The Korean shapes are rewritten into the English ones they mean, in an order that
// keeps each rewrite from feeding the next: a window before an interval, "마다" (every) before a bare duration, a clock
// before a date.
function normalize(text: string): string {
  const koreanClock = (hour: string, minute: string | undefined, meridiem: string): string => {
    const at = `${Number(hour)}:${String(Number(minute ?? "0")).padStart(2, "0")}${meridiem}`;
    return at;
  };
  return (
    text
      .toLowerCase()
      .replace(/[\u3000\s]+/g, " ")
      .replace(/[·、]/g, ",")
      // A Korean window reads "평일 9시~17시 30분마다": the trailing number is the interval, not a second clock reading, so
      // the window is rewritten before any clock is.
      .replace(/([가-힣]+요일|[가-힣]+|[a-z]+)?\s*(\d{1,2})\s*시\s*~\s*(\d{1,2})\s*시\s*(\d+)\s*(분|시간)\s*마다/g, (_all, days: string | undefined, from: string, to: string, amount: string, unit: string) => {
        const named = days === undefined ? "day" : koreanDays(days).replace(/^every /, "");
        return `every ${amount}${unit === "분" ? "m" : "h"} between ${from}:00 and ${to}:00 on ${named}`;
      })
      .replace(/아침|점심|저녁|밤/g, "")
      // A Korean clock reading, with its am/pm word. `시(?!간)` keeps "2시간" (two hours) out of it, and the trailing space
      // keeps the word before it from running into the reading.
      .replace(/(오전|오후)?\s*(\d{1,2})\s*시(?!간)(?:\s*(\d{1,2})\s*분)?\s*(오전|오후)?/g, (_all, lead: string | undefined, hour: string, minute: string | undefined, trail: string | undefined) => {
        const word = trail ?? lead;
        return ` ${koreanClock(hour, minute, word === "오후" ? "pm" : word === "오전" ? "am" : "")} `;
      })
      .replace(/([가-힣]+요일|[가-힣]+|[a-z]+)?\s*(\d{1,2}:\d{2})\s*~\s*(\d{1,2}:\d{2})\s*(\d+)\s*(분|시간)\s*마다/g, (_all, days: string | undefined, from: string, to: string, amount: string, unit: string) => {
        const named = days === undefined ? "day" : koreanDays(days).replace(/^every /, "");
        return `every ${amount}${unit === "분" ? "m" : "h"} between ${from} and ${to} on ${named}`;
      })
      .replace(/(\d+)\s*분\s*마다/g, "every $1m")
      .replace(/(\d+)\s*시간\s*마다/g, "every $1h")
      .replace(/매\s*(\d+)\s*(분|시간)/g, (_all, amount: string, unit: string) => `every ${amount}${unit === "분" ? "m" : "h"}`)
      .replace(/(\d+)\s*분\s*(?:뒤|후)/g, "in $1m")
      .replace(/(\d+)\s*시간\s*(?:뒤|후)/g, "in $1h")
      .replace(/(\d+)\s*일\s*(?:뒤|후)/g, "in $1d")
      .replace(/(\d+)\s*월\s*(\d+)\s*일/g, "$1-$2")
      .replace(/매일/g, "every day")
      .replace(/매주/g, "every week")
      .replace(/평일/g, "weekdays")
      .replace(/주말/g, "weekends")
      .replace(/매\s*/g, "every ")
      .replace(/내일/g, "tomorrow")
      .replace(/모레/g, "overmorrow")
      .replace(/오늘/g, "today")
      .replace(/([가-힣]+요일)/g, (match) => KOREAN_DAYS[match] ?? match)
      .replace(/\s*~\s*/g, " between ")
      .replace(/\s*사이\s*/g, " ")
      .replace(/\s+/g, " ")
      .trim()
  );
}

function koreanDays(words: string): string {
  const mapped = words.replace(/([가-힣]+요일)/g, (match) => KOREAN_DAYS[match] ?? match).replace(/평일/g, "weekdays").replace(/주말/g, "weekends").replace(/매일/g, "every day");
  return mapped;
}

const KOREAN_DAYS: Readonly<Record<string, string>> = {
  월요일: "mon",
  화요일: "tue",
  수요일: "wed",
  목요일: "thu",
  금요일: "fri",
  토요일: "sat",
  일요일: "sun",
};

// "30m", "2h", "1d", or a bare number of minutes: how long a delay or an interval is.
function durationOf(text: string): number | undefined {
  const match = /^(\d+)\s*(m|min|minute|minutes|h|hr|hour|hours|d|day|days)$/.exec(text.trim());
  if (match === null) return undefined;
  const amount = Number(match[1]);
  const unit = match[2] ?? "";
  if (unit.startsWith("d")) return amount * DAY;
  if (unit.startsWith("h")) return amount * HOUR;
  return amount * MINUTE;
}

// A clock reading as minutes from midnight, 24-hour unless the words say am/pm. A bare hour is read as 24-hour, which the
// result's rendered text then shows so a person can correct it.
function clockOf(text: string): number | undefined {
  const match = /^(?:at\s+)?(?:(\d{1,2}):(\d{2})|(\d{1,2})\s*(am|pm)?)(?:\s*(am|pm))?$/.exec(text.trim());
  if (match === null) return undefined;
  let hour = match[1] === undefined ? Number(match[3]) : Number(match[1]);
  const minute = match[1] === undefined ? 0 : Number(match[2]);
  const meridiem = match[4] ?? match[5];
  if (minute > 59) return undefined;
  if (meridiem === "pm" && hour < 12) hour += 12;
  if (meridiem === "am" && hour === 12) hour = 0;
  if (hour > 23) return undefined;
  return hour * 60 + minute;
}

// A set of local weekdays from the words a person uses for them.
function daysOf(text: string): readonly number[] | undefined {
  const words = text.split(/[, ]+/).filter((word) => word !== "" && word !== "every" && word !== "week" && word !== "on");
  if (words.length === 0) return undefined;
  const days = new Set<number>();
  for (const word of words) {
    if (word === "weekdays" || word === "weekday") for (const day of WEEKDAYS) days.add(day);
    else if (word === "weekends" || word === "weekend") for (const day of WEEKEND) days.add(day);
    else if (word === "day" || word === "daily") for (const day of EVERY_DAY) days.add(day);
    else if (NAMES[word] !== undefined) days.add(NAMES[word] ?? 0);
    else return undefined;
  }
  return days.size === 0 ? undefined : [...days].sort((left, right) => left - right);
}

// The wall-clock instant the words name, at or after `now`: "today", "tomorrow", a date, or a weekday jumps forward.
function wallOnceOf(text: string, options: { readonly now: number; readonly zone: string }): number | undefined {
  const parts = zonedParts(options.now, options.zone);
  let words = text.trim();
  let dayShift = 0;
  if (words.startsWith("today ")) {
    words = words.slice(6);
  } else if (words.startsWith("tomorrow ")) {
    words = words.slice(9);
    dayShift = 1;
  } else if (words.startsWith("overmorrow ")) {
    words = words.slice(11);
    dayShift = 2;
  }
  const dateMatch = /^(\d{1,2})-(\d{1,2})\s+(.*)$/.exec(words);
  let month = parts.month;
  let day = parts.day + dayShift;
  let onDate = false;
  if (dateMatch !== null) {
    month = Number(dateMatch[1]);
    day = Number(dateMatch[2]);
    words = dateMatch[3] ?? "";
    onDate = true;
  }
  const weekdayOnly = /^([a-z]+)\s+(.*)$/.exec(words);
  let weekday: number | undefined;
  const named = weekdayOnly === null ? undefined : NAMES[weekdayOnly[1] ?? ""];
  if (weekdayOnly !== null && named !== undefined) {
    weekday = named;
    words = weekdayOnly[2] ?? "";
  }
  const clock = clockOf(words);
  if (clock === undefined) return undefined;
  const hour = Math.floor(clock / 60);
  const minute = clock % 60;
  if (weekday !== undefined) {
    // The next occurrence of that weekday, today included when its time is still ahead.
    for (let ahead = 0; ahead <= 8; ahead += 1) {
      const candidateDay = new Date(Date.UTC(parts.year, parts.month - 1, parts.day + ahead));
      if (candidateDay.getUTCDay() !== weekday) continue;
      const instant = instantOf(options.zone, { year: candidateDay.getUTCFullYear(), month: candidateDay.getUTCMonth() + 1, day: candidateDay.getUTCDate(), hour, minute });
      if (instant > options.now) return instant;
    }
    return undefined;
  }
  if (onDate) {
    // An explicit date resolves to its next occurrence: this year, or the next one once the day has passed.
    for (const year of [parts.year, parts.year + 1]) {
      const instant = instantOf(options.zone, { year, month, day, hour, minute });
      if (instant > options.now) return instant;
    }
    return undefined;
  }
  // A bare clock reading that has passed today means the next one: tomorrow, not a year from now.
  for (const ahead of [0, 1]) {
    const shift = new Date(Date.UTC(parts.year, parts.month - 1, parts.day + dayShift + ahead));
    const instant = instantOf(options.zone, { year: shift.getUTCFullYear(), month: shift.getUTCMonth() + 1, day: shift.getUTCDate(), hour, minute });
    if (instant > options.now) return instant;
  }
  return undefined;
}

const windowOf = (from: number, to: number, days: readonly number[]): ScheduleWindow => ({ days, fromMin: from, toMin: to });

/** One interval rule, with its window when the words name one. */
function intervalRule(every: number, window: ScheduleWindow | undefined, options: ParseOptions): ParseResult {
  const minIntervalMs = options.minIntervalMs ?? SCHEDULE_LIMITS.minIntervalMs;
  if (every < minIntervalMs) {
    const shortest = Math.round(minIntervalMs / MINUTE);
    return refused(`the shortest repeat is every ${shortest}m; ask the person for a longer interval, such as "every ${shortest}m"`);
  }
  if (window !== undefined) {
    if (window.toMin - window.fromMin < SCHEDULE_LIMITS.minWindowMs / MINUTE) {
      return refused(`a window is at least ${SCHEDULE_LIMITS.minWindowMs / HOUR}h wide; the times you gave are narrower than that`);
    }
    if (every / MINUTE >= window.toMin - window.fromMin) return refused("the interval is longer than its window, so it would never fire inside it");
  }
  const rule: ScheduleRule = { kind: "interval", everyMs: every, anchorMs: options.now, ...(window === undefined ? {} : { window }) };
  const nextDueMs = firstDueAtOrAfter(rule, options.zone, options.now + Math.min(every, MINUTE));
  if (nextDueMs === undefined) return refused("that window and interval never meet");
  return { ok: true, rule, text: describe(rule), nextDueMs };
}

/** The rule's normalized words: what the result reads back, and what a listing shows. */
export function describe(rule: ScheduleRule): string {
  const clock = (minutes: number): string => `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
  const dayWords = (set: readonly number[]): string => {
    if (set.length === 7) return set.length === 7 && set.every((day) => day >= 0 && day <= 6) ? "day" : "days";
    if (set.length === 5 && set.every((day) => day >= 1 && day <= 5)) return "weekday";
    if (set.length === 2 && set.includes(0) && set.includes(6)) return "weekend";
    const names = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
    return set.map((day) => names[day]).join(",");
  };
  const days = (set: readonly number[]): string => `every ${dayWords(set)}`;
  const length = (ms: number): string => (ms % HOUR === 0 ? `${ms / HOUR}h` : `${ms / MINUTE}m`);
  if (rule.kind === "once") return `once at ${new Date(rule.atMs).toISOString()}`;
  if (rule.kind === "wall") return `${days(rule.days)} ${clock(rule.hour * 60 + rule.minute)}`;
  const base = `every ${length(rule.everyMs)}`;
  if (rule.window === undefined) return base;
  const windowDays = dayWords(rule.window.days);
  return `${base} between ${clock(rule.window.fromMin)} and ${clock(rule.window.toMin)} on ${windowDays === "day" ? "every day" : `${windowDays}s`}`;
}

/**
 * The rule a person's words name, in the zone they were read in. `undefined` zone: the words are read in UTC, which only a
 * test does.
 */
export function parseWhen(input: string, options: ParseOptions): ParseResult {
  if (typeof input !== "string" || input.trim() === "") return refused("no time was given");
  if (!isTimeZone(options.zone)) return refused(`"${options.zone}" is not a time zone name`);
  if (/[한두세네]\s*(?:시간|분|번|달|주)/.test(input)) {
    // A word numeral cannot be read back to a number here, and guessing one would be wrong silently.
    return refused("write numbers as digits: \"in 2h\" / \"2시간 뒤\", not \"한 시간 뒤\"");
  }
  const text = normalize(input);

  // "every 30m between 9:00 and 17:00 on weekdays" / "평일 9시~17시 30분마다"
  const windowed = /every\s+(\d+)\s*(m|h)\s+between\s+(\d{1,2}:\d{2})\s+and\s+(\d{1,2}:\d{2})(?:\s+(?:on\s+)?(.+))?/.exec(text);
  if (windowed !== null) {
    const every = durationOf(`${windowed[1] ?? ""}${windowed[2] ?? ""}`);
    const from = clockOf(windowed[3] ?? "");
    const to = clockOf(windowed[4] ?? "");
    const days = daysOf(windowed[5] ?? "every day");
    if (every === undefined || from === undefined || to === undefined || days === undefined || from >= to) {
      return refused("a window reads as \"every 30m between 9:00 and 17:00 on weekdays\"");
    }
    return intervalRule(every, windowOf(from, to, days), options);
  }

  // "every day 8:00", "every weekday 8:00", "every mon,thu 9:00", "매일 8시", "평일 8시"
  const walled = /(?:every\s+)?([a-z, 가-힣]+?)\s+(\d{1,2}(?::\d{2})?\s*(?:am|pm)?)$/.exec(text);
  if (walled !== null) {
    const spoken = walled[1] ?? "";
    const days = daysOf(spoken);
    const clock = clockOf(walled[2] ?? "");
    // "every weekday 8:00", "평일 8시" and "월요일, 목요일 9시" repeat; "fri 17:30" is one date, and only the first of
    // those is a wall rule.
    const repeats = /^every\s/.test(text) || /day|week|,/.test(spoken);
    if (days !== undefined && clock !== undefined && repeats) {
      const rule: ScheduleRule = { kind: "wall", days, hour: Math.floor(clock / 60), minute: clock % 60 };
      const nextDueMs = nextWallInstant(options.zone, days, rule.hour, rule.minute, options.now);
      return nextDueMs === undefined ? refused("those days and that time never come round") : { ok: true, rule, text: describe(rule), nextDueMs };
    }
  }

  // "every 2h", "2시간마다", "매 2시간"
  const interval = /every\s+(\d+)\s*(m|h|d)(?:\s+from\s+(\d{1,2}:\d{2}))?/.exec(text);
  if (interval !== null) {
    const every = durationOf(`${interval[1]}${interval[2]}`);
    if (every === undefined) return refused("an interval reads as \"every 30m\" / \"30분마다\"");
    return intervalRule(every, undefined, options);
  }

  // "in 30m", "30m", "30분 뒤", "2시간 뒤"
  const delay = /^(?:in\s+)?(\d+)\s*(m|min|minute|minutes|h|hr|hour|hours|d|day|days)$/.exec(text);
  if (delay !== null) {
    const lead = durationOf(`${delay[1]}${delay[2]}`);
    if (lead === undefined) return refused("a delay reads as \"in 30m\" / \"30분 뒤\"");
    if (lead < SCHEDULE_LIMITS.oneShotMinLeadMs) return refused("a one-shot is at least 1m away; anything sooner is a message, not a schedule");
    const maxLead = options.oneShotMaxLeadMs ?? SCHEDULE_LIMITS.oneShotMaxLeadMs;
    if (lead > maxLead) return refused(`a one-shot is at most ${Math.round(maxLead / DAY)} days away`);
    const rule: ScheduleRule = { kind: "once", atMs: options.now + lead };
    return { ok: true, rule, text: describe(rule), nextDueMs: rule.atMs };
  }

  // "7:00", "at 7:00", "9am", "tomorrow 9am", "fri 17:30", "12-15 09:00", "내일 9시", "금요일 17:30"
  const at = wallOnceOf(text, options);
  if (at !== undefined) {
    const outOfRange = at - options.now > (options.oneShotMaxLeadMs ?? SCHEDULE_LIMITS.oneShotMaxLeadMs);
    if (outOfRange) return refused("a one-shot is at most 366 days away");
    if (at - options.now < SCHEDULE_LIMITS.oneShotMinLeadMs) return refused("that time has passed today; name the next one (\"tomorrow 9am\" / \"내일 9시\")");
    const rule: ScheduleRule = { kind: "once", atMs: at };
    return { ok: true, rule, text: describe(rule), nextDueMs: at };
  }

  return refused(`the time could not be read; use one of: ${SCHEDULE_SHAPES.join("; ")}`);
}
