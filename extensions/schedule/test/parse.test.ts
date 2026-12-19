import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { SCHEDULE_LIMITS, SCHEDULE_SHAPES, parseWhen, type ParseResult } from "../src/parse.ts";
import type { ScheduleRule } from "../src/store.ts";
import { zonedParts, instantOf } from "../src/zone.ts";

const ZONE = "Asia/Seoul";
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
// 2026-12-15 08:00 in Seoul: a Tuesday.
const NOW = instantOf(ZONE, { year: 2026, month: 12, day: 15, hour: 8, minute: 0 });

const parsed = (text: string, options: { zone?: string; now?: number } = {}): ParseResult => parseWhen(text, { now: options.now ?? NOW, zone: options.zone ?? ZONE });
const ruleOf = (text: string, options: { zone?: string; now?: number } = {}): ScheduleRule => {
  const result = parsed(text, options);
  assert.equal(result.ok, true, `${text}: ${result.ok ? "" : result.reason}`);
  return (result as { rule: ScheduleRule }).rule;
};
const reasonOf = (text: string): string => {
  const result = parsed(text);
  assert.equal(result.ok, false, `${text} was accepted`);
  return (result as { reason: string }).reason;
};

describe("§4.1 one-shot delays", () => {
  for (const text of ["in 30m", "30분 뒤", "30분 후", "in 30 minutes"]) {
    it(`reads ${text} as thirty minutes from now`, () => {
      assert.deepEqual(ruleOf(text), { kind: "once", atMs: NOW + 30 * MINUTE });
    });
  }

  it("reads hours and days as digits", () => {
    assert.deepEqual(ruleOf("in 2h"), { kind: "once", atMs: NOW + 2 * HOUR });
    assert.deepEqual(ruleOf("2시간 뒤"), { kind: "once", atMs: NOW + 2 * HOUR });
    assert.deepEqual(ruleOf("in 3d"), { kind: "once", atMs: NOW + 3 * DAY });
  });

  it("refuses a word numeral rather than guessing at one", () => {
    assert.match(reasonOf("한 시간 뒤"), /write numbers as digits/);
    assert.match(reasonOf("두 시간 뒤"), /write numbers as digits/);
  });

  it("refuses a one-shot sooner than a minute, or further than 366 days", () => {
    assert.match(reasonOf("in 0m"), /at least 1m away/);
    assert.match(reasonOf("in 400d"), /at most 366 days away/);
    assert.equal(SCHEDULE_LIMITS.oneShotMaxLeadMs, 366 * DAY);
  });
});

describe("§4.1 one-shot wall clocks", () => {
  it("reads today's next clock time", () => {
    assert.deepEqual(ruleOf("at 9:00"), { kind: "once", atMs: instantOf(ZONE, { year: 2026, month: 12, day: 15, hour: 9, minute: 0 }) });
    assert.deepEqual(ruleOf("오후 3시 30분"), { kind: "once", atMs: instantOf(ZONE, { year: 2026, month: 12, day: 15, hour: 15, minute: 30 }) });
    assert.deepEqual(ruleOf("9am"), { kind: "once", atMs: instantOf(ZONE, { year: 2026, month: 12, day: 15, hour: 9, minute: 0 }) });
  });

  it("reads tomorrow, the day after, a weekday and a date", () => {
    assert.deepEqual(ruleOf("tomorrow 9am"), { kind: "once", atMs: instantOf(ZONE, { year: 2026, month: 12, day: 16, hour: 9, minute: 0 }) });
    assert.deepEqual(ruleOf("내일 9시"), { kind: "once", atMs: instantOf(ZONE, { year: 2026, month: 12, day: 16, hour: 9, minute: 0 }) });
    assert.deepEqual(ruleOf("모레 9시"), { kind: "once", atMs: instantOf(ZONE, { year: 2026, month: 12, day: 17, hour: 9, minute: 0 }) });
    // A Tuesday morning asking for Friday lands on this week's Friday.
    assert.deepEqual(ruleOf("fri 17:30"), { kind: "once", atMs: instantOf(ZONE, { year: 2026, month: 12, day: 18, hour: 17, minute: 30 }) });
    assert.deepEqual(ruleOf("금요일 17:30"), { kind: "once", atMs: instantOf(ZONE, { year: 2026, month: 12, day: 18, hour: 17, minute: 30 }) });
    assert.deepEqual(ruleOf("12-25 09:00"), { kind: "once", atMs: instantOf(ZONE, { year: 2026, month: 12, day: 25, hour: 9, minute: 0 }) });
    assert.deepEqual(ruleOf("12월 25일 9시"), { kind: "once", atMs: instantOf(ZONE, { year: 2026, month: 12, day: 25, hour: 9, minute: 0 }) });
  });

  for (const text of ["today 7:00", "오늘 7시", "today 8:00"]) {
    it(`refuses ${text} instead of scheduling tomorrow`, () => {
      assert.match(reasonOf(text), /passed today/);
    });
  }

  it("keeps an explicit future time on the same day", () => {
    assert.deepEqual(ruleOf("오늘 9시"), { kind: "once", atMs: NOW + HOUR });
  });

  for (const text of ["02-30 09:00", "2월 30일 9시", "04-31 09:00", "13-01 09:00", "01-00 09:00", "02-29 09:00"]) {
    it(`refuses ${text} when no such date exists within the lead time`, () => {
      assert.equal(parsed(text).ok, false);
    });
  }

  it("keeps a valid calendar date when the clock skips its time", () => {
    const options = { zone: "Europe/Berlin", now: Date.parse("2026-03-28T12:00Z") };
    assert.deepEqual(ruleOf("03-29 02:30", options), { kind: "once", atMs: Date.parse("2026-03-29T01:00Z") });
  });

  it("skips a non-leap year and preserves the dates around leap day", () => {
    const now = Date.parse("2027-03-01T01:00Z");
    for (const [text, date] of [["02-28 09:00", "2028-02-28"], ["2월 29일 9시", "2028-02-29"], ["03-01 09:00", "2028-03-01"]] as const) {
      assert.deepEqual(ruleOf(text, { now }), { kind: "once", atMs: Date.parse(`${date}T00:00Z`) });
    }
  });

  it("reads a bare hour as 24-hour, and a clock time that passed today as tomorrow's", () => {
    // 07:00 has passed at 08:00, so it is tomorrow's 07:00, read as 24-hour rather than guessed at.
    assert.deepEqual(ruleOf("7시"), { kind: "once", atMs: instantOf(ZONE, { year: 2026, month: 12, day: 16, hour: 7, minute: 0 }) });
    assert.deepEqual(ruleOf("7:00"), { kind: "once", atMs: instantOf(ZONE, { year: 2026, month: 12, day: 16, hour: 7, minute: 0 }) });
  });
});

describe("§4.1 intervals", () => {
  it("anchors a fixed interval at the moment it was made", () => {
    assert.deepEqual(ruleOf("every 2h"), { kind: "interval", everyMs: 2 * HOUR, anchorMs: NOW });
    assert.deepEqual(ruleOf("2시간마다"), { kind: "interval", everyMs: 2 * HOUR, anchorMs: NOW });
    assert.deepEqual(ruleOf("매 30분"), { kind: "interval", everyMs: 30 * MINUTE, anchorMs: NOW });
  });

  it("refuses an interval under ten minutes, names the shortest, and suggests one it takes", () => {
    assert.match(reasonOf("매 5분"), /shortest repeat is every 10m/);
    assert.match(reasonOf("every 5m"), /shortest repeat is every 10m/);
    assert.match(reasonOf("매 5분"), /such as "every 10m"/);
    assert.match(reasonOf("every 5m"), /such as "every 10m"/);
  });

  it("accepts exactly the minimum, and the caller may lower it for a test", () => {
    assert.deepEqual(ruleOf("every 10m"), { kind: "interval", everyMs: 10 * MINUTE, anchorMs: NOW });
    assert.equal(parseWhen("every 1m", { now: NOW, zone: ZONE, minIntervalMs: MINUTE }).ok, true);
  });
});

describe("§4.1 wall-clock rules", () => {
  it("reads a daily and a weekday wall clock", () => {
    assert.deepEqual(ruleOf("every day 8:00"), { kind: "wall", days: [0, 1, 2, 3, 4, 5, 6], hour: 8, minute: 0 });
    assert.deepEqual(ruleOf("매일 8시"), { kind: "wall", days: [0, 1, 2, 3, 4, 5, 6], hour: 8, minute: 0 });
    assert.deepEqual(ruleOf("매일 아침 8시"), { kind: "wall", days: [0, 1, 2, 3, 4, 5, 6], hour: 8, minute: 0 });
    assert.deepEqual(ruleOf("평일 8시"), { kind: "wall", days: [1, 2, 3, 4, 5], hour: 8, minute: 0 });
    assert.deepEqual(ruleOf("every weekday 8:00"), { kind: "wall", days: [1, 2, 3, 4, 5], hour: 8, minute: 0 });
    assert.deepEqual(ruleOf("every mon,thu 9:00"), { kind: "wall", days: [1, 4], hour: 9, minute: 0 });
    assert.deepEqual(ruleOf("매주 월·목 9시"), { kind: "wall", days: [1, 4], hour: 9, minute: 0 });
    assert.deepEqual(ruleOf("월요일, 목요일 9시"), { kind: "wall", days: [1, 4], hour: 9, minute: 0 });
    assert.deepEqual(ruleOf("주말 10시"), { kind: "wall", days: [0, 6], hour: 10, minute: 0 });
  });
});

describe("B3: a daylight-saving zone keeps the wall clock", () => {
  const NEW_YORK = "America/New_York";
  // 2026-03-08 02:00 moves to 03:00 in New York, and 2026-11-01 02:00 falls back to 01:00. 08:00 is not in either gap,
  // so a daily 08:00 stays 08:00 and only its UTC instant moves.
  it("keeps every day 8:00 at 8:00 across the spring-forward night", () => {
    const before = instantOf(NEW_YORK, { year: 2026, month: 3, day: 7, hour: 9, minute: 0 });
    const result = parseWhen("every day 8:00", { now: before, zone: NEW_YORK }) as { ok: true; nextDueMs: number };
    assert.equal(result.ok, true);
    assert.equal(zonedParts(result.nextDueMs, NEW_YORK).hour, 8);
    assert.equal(new Date(result.nextDueMs).toISOString(), "2026-03-08T12:00:00.000Z", "08:00 EDT is 12:00Z, an hour earlier than yesterday's UTC");
  });

  it("keeps every day 8:00 at 8:00 across the fall-back night", () => {
    const before = instantOf(NEW_YORK, { year: 2026, month: 10, day: 31, hour: 9, minute: 0 });
    const result = parseWhen("every day 8:00", { now: before, zone: NEW_YORK }) as { ok: true; nextDueMs: number };
    assert.equal(result.ok, true);
    assert.equal(zonedParts(result.nextDueMs, NEW_YORK).hour, 8);
    assert.equal(new Date(result.nextDueMs).toISOString(), "2026-11-01T13:00:00.000Z", "08:00 EST is 13:00Z");
  });

  it("Asia/Seoul has no daylight saving: its 8:00 is always 23:00Z the day before", () => {
    const result = parseWhen("매일 8시", { now: NOW, zone: ZONE }) as { ok: true; nextDueMs: number };
    assert.equal(new Date(result.nextDueMs).toISOString().slice(11), "23:00:00.000Z");
  });
});

describe("§4.1 windows", () => {
  it("reads an interval inside a window, in both languages", () => {
    const expected = { kind: "interval", everyMs: 30 * MINUTE, anchorMs: NOW, window: { days: [1, 2, 3, 4, 5], fromMin: 9 * 60, toMin: 17 * 60 } };
    assert.deepEqual(ruleOf("every 30m between 9:00 and 17:00 on weekdays"), expected);
    assert.deepEqual(ruleOf("평일 9시~17시 30분마다"), expected);
  });

  it("refuses a window narrower than an hour, or one its interval cannot fit in", () => {
    assert.match(reasonOf("every 30m between 9:00 and 9:30"), /at least 1h wide/);
    assert.match(reasonOf("every 2h between 9:00 and 10:00"), /longer than its window/);
  });
});

describe("what the grammar refuses", () => {
  it("lists the shapes it does take", () => {
    const result = parsed("whenever you feel like it");
    assert.equal(result.ok, false);
    assert.deepEqual((result as { shapes: readonly string[] }).shapes, SCHEDULE_SHAPES);
    assert.match((result as { reason: string }).reason, /could not be read/);
  });

  it("refuses an empty time and a zone that is not one", () => {
    assert.match(reasonOf("  "), /no time was given/);
    assert.match(parsed("in 30m", { zone: "Mars/Olympus" }).ok === false ? (parsed("in 30m", { zone: "Mars/Olympus" }) as { reason: string }).reason : "", /not a time zone/);
  });

  it("reads the words in the zone they were given, not in the host's", () => {
    const seoul = ruleOf("평일 8시") as { hour: number; days: readonly number[] };
    const newYork = ruleOf("평일 8시", { zone: "America/New_York" }) as { hour: number };
    assert.equal(seoul.hour, 8);
    assert.equal(newYork.hour, 8);
    // The same words are the same reading in their own zone: 08:00 in each, not a shifted instant.
    const next = parsed("평일 8시") as { nextDueMs: number };
    const parts = zonedParts(next.nextDueMs, ZONE);
    assert.equal(parts.hour, 8);
    assert.equal(parts.minute, 0);
    assert.equal(parts.weekday, 3, "the next weekday 08:00 after a Tuesday morning is Wednesday");
  });

  it("says back what it read, so a person can correct the reading", () => {
    const result = parsed("평일 9시~17시 30분마다") as { text: string };
    assert.equal(result.text, "every 30m between 09:00 and 17:00 on weekdays");
    assert.equal((parsed("평일 8시") as { text: string }).text, "every weekday 08:00");
  });
});
