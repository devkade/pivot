import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { DEFAULT_TIME_ZONE, formatTime, isTimeZone } from "../src/index.ts";

// 2026-11-10T02:26:47Z, the instant Kade read as "asof 02:26:47Z" while his clock said 11:26.
const T = Date.parse("2026-11-10T02:26:47Z");

describe("formatTime", () => {
  it("TZ1 UTC, the default, is byte for byte Date#toISOString", () => {
    for (const ms of [T, 0, 1_700_000_000_123, -1, 8.64e15]) {
      assert.equal(formatTime(ms), new Date(ms).toISOString());
      assert.equal(formatTime(ms, DEFAULT_TIME_ZONE), new Date(ms).toISOString());
    }
  });

  it("TZ2 the same instant on another zone's wall clock, with that zone's numeric offset", () => {
    assert.equal(formatTime(T, "Asia/Seoul"), "2026-11-10T11:26:47.000+09:00");
    assert.equal(formatTime(T, "America/New_York"), "2026-11-09T21:26:47.000-05:00");
  });

  it("TZ3 a day rollover moves the date, not only the clock", () => {
    const lateUtc = Date.parse("2026-11-10T23:30:00Z");
    assert.equal(formatTime(lateUtc, "Asia/Seoul"), "2026-11-11T08:30:00.000+09:00");
  });

  it("TZ4 a summer instant in a DST zone carries that day's offset", () => {
    assert.equal(formatTime(Date.parse("2026-07-01T12:00:00Z"), "America/New_York"), "2026-07-01T08:00:00.000-04:00");
    assert.equal(formatTime(Date.parse("2026-01-01T12:00:00Z"), "America/New_York"), "2026-01-01T07:00:00.000-05:00");
  });

  it("TZ5 an unrepresentable time is written as it came in, never a broken date", () => {
    assert.equal(formatTime(Number.NaN), "NaN");
    assert.equal(formatTime(Number.POSITIVE_INFINITY), "Infinity");
    assert.equal(formatTime(8.64e15 + 1), String(8.64e15 + 1));
  });

  it("TZ6 isTimeZone accepts IANA names and rejects a typo, so the settings boundary can refuse startup", () => {
    for (const good of ["UTC", "Asia/Seoul", "America/New_York", "Europe/Berlin"]) assert.equal(isTimeZone(good), true, good);
    for (const bad of ["", "Seoul", "Asia/Seoul2", "utc+9"]) assert.equal(isTimeZone(bad), false, bad);
  });
});
