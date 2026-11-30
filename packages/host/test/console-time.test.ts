// The page's ages and clock times (static/state/time.js), at a fixed now.
import assert from "node:assert/strict";
import { test } from "node:test";
import { ago, clock } from "../src/server/static/state/time.js";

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
