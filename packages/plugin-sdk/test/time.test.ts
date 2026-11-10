import assert from "node:assert/strict";
import { test } from "node:test";
import { DEFAULT_TIME_ZONE, formatTime, isTimeZone } from "../src/time.ts";

const INSTANT = Date.UTC(2026, 10, 10, 2, 26, 47);

test("the default zone renders exactly what toISOString did", () => {
  assert.equal(DEFAULT_TIME_ZONE, "UTC");
  for (const ms of [0, INSTANT, -1, 8.64e15]) assert.equal(formatTime(ms), new Date(ms).toISOString());
  assert.equal(formatTime(INSTANT, "UTC"), "2026-11-10T02:26:47.000Z");
});

test("another zone renders its wall clock with its numeric offset, as one token", () => {
  assert.equal(formatTime(INSTANT, "Asia/Seoul"), "2026-11-10T11:26:47.000+09:00");
  assert.equal(formatTime(INSTANT, "America/New_York"), "2026-11-09T21:26:47.000-05:00");
  assert.equal(formatTime(INSTANT + 7, "Asia/Kolkata"), "2026-11-10T07:56:47.007+05:30");
  assert.equal(Date.parse(formatTime(INSTANT, "Asia/Seoul")), INSTANT, "the text parses back to the same instant");
});

test("a zone whose offset is zero but is not UTC writes +00:00", () => {
  assert.equal(formatTime(INSTANT, "Africa/Abidjan"), "2026-11-10T02:26:47.000+00:00");
});

test("a value that is not a representable time is its own string", () => {
  for (const ms of [Number.NaN, Number.POSITIVE_INFINITY, 8.64e15 + 1]) {
    assert.equal(formatTime(ms, "Asia/Seoul"), String(ms));
    assert.equal(formatTime(ms), String(ms));
  }
});

test("isTimeZone accepts IANA names and rejects the rest", () => {
  for (const zone of ["UTC", "Asia/Seoul", "America/New_York"]) assert.equal(isTimeZone(zone), true, zone);
  for (const zone of ["", "Mars/Olympus", "not a zone"]) assert.equal(isTimeZone(zone), false, zone);
});
