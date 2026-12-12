// The page's ages and clock times (src/state/time.ts), at a fixed now.
import assert from "node:assert/strict";
import { test } from "node:test";
import { ago, clock, duration } from "../src/state/time.ts";

const now = new Date(2026, 11, 1, 12, 30).getTime();
const minute = 60_000;
const hour = 60 * minute;

test("an age under a minute reads 방금", () => {
  assert.equal(ago(now - minute + 1, now), "방금");
});

test("an age in minutes and in hours counts whole units back from now", () => {
  assert.equal(ago(now - 9 * minute - 10_000, now), "9분 전");
  assert.equal(ago(now - 2 * hour - minute, now), "2시간 전");
});

test("an age past a day reads 어제 on yesterday's date, across a month boundary, and the date before that", () => {
  assert.equal(ago(new Date(2026, 10, 30, 8, 0).getTime(), now), "어제");
  assert.equal(ago(new Date(2026, 10, 28, 9, 7).getTime(), now), "11월 28일");
});

test("an event time is the clock time, with 어제 in front for yesterday", () => {
  assert.equal(clock(new Date(2026, 11, 1, 9, 7).getTime(), now), "09:07");
  assert.equal(clock(new Date(2026, 10, 30, 23, 5).getTime(), now), "어제 23:05");
});

test("a minute before midnight is 방금 as an age and 어제 as a clock time", () => {
  const then = new Date(2026, 10, 30, 23, 59, 30).getTime();
  const midnight = new Date(2026, 11, 1, 0, 0, 10).getTime();
  assert.equal(ago(then, midnight), "방금");
  assert.equal(clock(then, midnight), "어제 23:59");
});

test("how long a run took, in the units a person reads it in", () => {
  assert.equal(duration(0), "1초 미만");
  assert.equal(duration(940), "1초 미만");
  assert.equal(duration(48_000), "48초");
  assert.equal(duration(3 * minute), "3분");
  assert.equal(duration(3 * minute + 12_000), "3분 12초");
  assert.equal(duration(2 * hour), "2시간");
  assert.equal(duration(2 * hour + 5 * minute), "2시간 5분");
  assert.equal(duration(26 * hour), "1일 2시간");
  assert.equal(duration(-5_000), "1초 미만", "a span the clock ran backwards on is no less than none");
  // The seconds are floored, so nothing ever reads 60초 or 60분: a span under the next unit stays in the one below it.
  assert.equal(duration(1_500), "1초");
  assert.equal(duration(59_999), "59초");
  assert.equal(duration(59 * minute + 59_000), "59분 59초");
  assert.equal(duration(hour), "1시간", "a round hour names no minutes");
  assert.equal(duration(24 * hour), "1일", "and a whole day names no hours");
});
