import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { firstDueAtOrAfter, nextDueAfter, slotsDue } from "../src/next-due.ts";
import type { ScheduleRule } from "../src/store.ts";
import { instantOf, zonedParts } from "../src/zone.ts";

const SEOUL = "Asia/Seoul";
const NEW_YORK = "America/New_York";
const MINUTE = 60_000;
const at = (zone: string, year: number, month: number, day: number, hour: number, minute = 0): number => instantOf(zone, { year, month, day, hour, minute });

describe("a fixed interval", () => {
  it("counts its slots from the slot it was waiting for", () => {
    const rule: ScheduleRule = { kind: "interval", everyMs: 10 * MINUTE, anchorMs: at(SEOUL, 2026, 12, 15, 8) };
    const nextDueMs = at(SEOUL, 2026, 12, 15, 8, 10);
    // 08:37: the slots 08:10, 08:20 and 08:30 were reached; one fire stands in for all three.
    assert.deepEqual(slotsDue(rule, SEOUL, nextDueMs, at(SEOUL, 2026, 12, 15, 8, 37)), { nominal: at(SEOUL, 2026, 12, 15, 8, 30), count: 3 });
    assert.equal(nextDueAfter(rule, SEOUL, at(SEOUL, 2026, 12, 15, 8, 30)), at(SEOUL, 2026, 12, 15, 8, 40));
  });

  it("is not due before its first slot", () => {
    const rule: ScheduleRule = { kind: "interval", everyMs: 10 * MINUTE, anchorMs: at(SEOUL, 2026, 12, 15, 8) };
    assert.equal(slotsDue(rule, SEOUL, at(SEOUL, 2026, 12, 15, 8, 10), at(SEOUL, 2026, 12, 15, 8, 9)), undefined);
  });

  it("moves to the first slot after a new schedule is made, never into the past", () => {
    const rule: ScheduleRule = { kind: "interval", everyMs: 30 * MINUTE, anchorMs: at(SEOUL, 2026, 12, 15, 8, 5) };
    assert.equal(firstDueAtOrAfter(rule, SEOUL, at(SEOUL, 2026, 12, 15, 8, 5)), at(SEOUL, 2026, 12, 15, 8, 35));
  });
});

describe("a window", () => {
  const window = { days: [1, 2, 3, 4, 5], fromMin: 9 * 60, toMin: 17 * 60 };

  it("keeps its slots inside the window, skipping the closed hours", () => {
    // 2026-12-15 is a Tuesday. Created at 16:40, the next slot inside the window is 09:00 on Wednesday.
    const anchor = at(SEOUL, 2026, 12, 15, 16, 40);
    const rule: ScheduleRule = { kind: "interval", everyMs: 30 * MINUTE, anchorMs: anchor, window };
    const first = firstDueAtOrAfter(rule, SEOUL, anchor);
    assert.equal(first, at(SEOUL, 2026, 12, 16, 9, 10), "16:40 plus 30m steps to the first slot inside the window");
    assert.equal(zonedParts(first as number, SEOUL).hour, 9);
  });

  it("skips a weekend", () => {
    // Friday 16:50: the next slot inside a weekday window is Monday 09:00.
    const anchor = at(SEOUL, 2026, 12, 18, 16, 50);
    const rule: ScheduleRule = { kind: "interval", everyMs: 30 * MINUTE, anchorMs: anchor, window };
    const first = firstDueAtOrAfter(rule, SEOUL, anchor);
    const parts = zonedParts(first as number, SEOUL);
    assert.equal(parts.weekday, 1, "the next slot is on a Monday");
    assert.equal(parts.hour, 9);
  });

  it("gives up rather than looping when no slot can be inside", () => {
    const rule: ScheduleRule = { kind: "interval", everyMs: 30 * MINUTE, anchorMs: at(SEOUL, 2026, 12, 15, 8), window: { days: [], fromMin: 9 * 60, toMin: 17 * 60 } as never };
    assert.equal(firstDueAtOrAfter(rule, SEOUL, at(SEOUL, 2026, 12, 15, 8)), undefined);
  });
});

describe("a wall-clock rule", () => {
  it("finds the next reading on its days, in its own zone", () => {
    // Tuesday 08:00, every weekday at 08:00: the next one is Wednesday.
    const rule: ScheduleRule = { kind: "wall", days: [1, 2, 3, 4, 5], hour: 8, minute: 0 };
    const tuesday = at(SEOUL, 2026, 12, 15, 8);
    assert.equal(nextDueAfter(rule, SEOUL, tuesday), at(SEOUL, 2026, 12, 16, 8));
    // Friday's next weekday 08:00 is Monday's.
    assert.equal(nextDueAfter(rule, SEOUL, at(SEOUL, 2026, 12, 18, 8)), at(SEOUL, 2026, 12, 21, 8));
  });

  it("keeps its wall clock when the deployment's zone would differ", () => {
    const rule: ScheduleRule = { kind: "wall", days: [3], hour: 8, minute: 0 };
    const seoul = nextDueAfter(rule, SEOUL, at(SEOUL, 2026, 12, 15, 9));
    const newYork = nextDueAfter(rule, NEW_YORK, at(NEW_YORK, 2026, 12, 15, 9));
    assert.equal(zonedParts(seoul as number, SEOUL).hour, 8);
    assert.equal(zonedParts(newYork as number, NEW_YORK).hour, 8);
    // The stored zone decides the reading: the same instant is a different local hour in the other zone.
    assert.notEqual(zonedParts(seoul as number, NEW_YORK).hour, 8);
  });

  it("counts the readings it passed while the host was down", () => {
    const rule: ScheduleRule = { kind: "wall", days: [0, 1, 2, 3, 4, 5, 6], hour: 8, minute: 0 };
    // Down from Tuesday 08:00 for three days: three more readings were reached, and one fire stands in for them.
    const slots = slotsDue(rule, SEOUL, at(SEOUL, 2026, 12, 16, 8), at(SEOUL, 2026, 12, 18, 12));
    assert.equal(slots?.count, 3);
    assert.equal(slots?.nominal, at(SEOUL, 2026, 12, 18, 8));
  });
});

describe("a daylight-saving zone, which this deployment does not have", () => {
  // The spec's §4.3: a reading a zone skipped moves to the next one it had, and a reading it had twice fires once. Our
  // deployment is Asia/Seoul, where no DST exists, so this is proved on a synthetic zone rather than measured.
  it("moves a skipped reading to the next the clock had", () => {
    const rule: ScheduleRule = { kind: "wall", days: [0, 1, 2, 3, 4, 5, 6], hour: 2, minute: 30 };
    const beforeGap = at(NEW_YORK, 2026, 3, 7, 12);
    const next = nextDueAfter(rule, NEW_YORK, beforeGap);
    // 2026-03-08 02:30 EST does not exist; the fire happens at 03:00 EDT instead.
    assert.equal(new Date(next as number).toISOString(), "2026-03-08T07:00:00.000Z");
  });

  it("uses only the first Berlin 02:30 when clocks fall back", () => {
    const rule: ScheduleRule = { kind: "wall", days: [0], hour: 2, minute: 30 };
    const zone = "Europe/Berlin";
    const first = Date.parse("2026-10-25T00:30Z");
    assert.equal(nextDueAfter(rule, zone, Date.parse("2026-10-24T12:00Z")), first);
    assert.deepEqual(slotsDue(rule, zone, first, Date.parse("2026-10-25T01:30Z")), { nominal: first, count: 1 });
    const following = Date.parse("2026-11-01T01:30Z");
    assert.equal(nextDueAfter(rule, zone, first), following);
    assert.equal(firstDueAtOrAfter(rule, zone, Date.parse("2026-10-25T01:00Z")), following);
  });

  it("fires a repeated reading once", () => {
    const rule: ScheduleRule = { kind: "wall", days: [0], hour: 1, minute: 30 };
    // 2026-11-01 01:30 happens twice in New York; the first of them is the schedule's slot.
    const next = nextDueAfter(rule, NEW_YORK, at(NEW_YORK, 2026, 10, 31, 12));
    assert.equal(new Date(next as number).toISOString(), "2026-11-01T05:30:00.000Z");
    // And the slot after it is the next week's, not the second 01:30 of the same morning.
    const following = nextDueAfter(rule, NEW_YORK, next as number);
    assert.equal(new Date(following as number).toISOString(), "2026-11-08T06:30:00.000Z");
  });
});
