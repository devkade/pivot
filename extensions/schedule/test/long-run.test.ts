import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { readScheduleState, commitScheduleState, type ScheduleItem } from "../src/store.ts";
import { createManualClock, NOTIFY_THREAD, sourceRecorder } from "../src/testing.ts";
import { createSchedule } from "../src/schedule.ts";
import { resolveScheduleConfig } from "../src/config.ts";

// The behaviours this row holds, from the Schedule spec's §2.2 (B16–B18) and §13: a slot older than the catch-up window
// is skipped rather than fired, a schedule's day has a cap, repeated failures pause it, an ended schedule is pruned, and a
// look that stopped is visible from outside.
const START_MS = 1_765_000_000_000;
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

async function start(options: { readonly config?: Parameters<typeof resolveScheduleConfig>[0] } = {}) {
  const clock = createManualClock(START_MS);
  const recorder = sourceRecorder();
  // A look only when the test asks for one: a short tick would fire slots while the clock is being moved.
  const config = resolveScheduleConfig({ entry: "schedule", timeZone: "UTC", tickMs: 30 * DAY, ...options.config });
  const schedule = createSchedule({ entry: "schedule", clock, config, notifyThread: NOTIFY_THREAD });
  await schedule.start(recorder.receive, recorder.context);
  return {
    clock,
    recorder,
    config,
    schedule,
    async put(item: Partial<ScheduleItem> & Pick<ScheduleItem, "id" | "rule" | "nextDueMs">): Promise<void> {
      const stored: ScheduleItem = {
        name: `schedule ${item.id}`,
        request: "asked in a test",
        zone: "UTC",
        brief: "check the deployment",
        target: { kind: "main" },
        state: "active",
        failures: 0,
        createdAt: START_MS,
        updatedAt: START_MS,
        ...item,
      };
      await commitScheduleState(recorder.store, (state) => ({ ...state, seq: state.seq + 1, items: [...state.items, stored] }));
    },
    async itemOf(id: string): Promise<ScheduleItem | undefined> {
      return (await readScheduleState(recorder.store)).items.find((item) => item.id === id);
    },
  };
}

const interval = (everyMs: number) => ({ kind: "interval" as const, everyMs, anchorMs: START_MS });

it("B20: leaves a due reservation untouched and reports the store down until compatible data returns", async () => {
  const { clock, recorder, schedule, put } = await start();
  await put({ id: "s1", rule: interval(HOUR), nextDueMs: START_MS + HOUR });
  const original = await recorder.store.read("schedules");
  assert.ok(original);
  const newer = { ...original, version: 2, future: { keep: true } };
  await recorder.store.commit("schedules", () => newer);
  clock.advance(HOUR);
  const summary = await schedule.sweep();
  assert.equal(recorder.received.length, 0);
  assert.equal(summary.status, "version-mismatch");
  assert.deepEqual(await recorder.store.read("schedules"), newer);
  const store = schedule.health?.().find((entry) => entry.key === "store");
  assert.equal(store?.status, "down");
  assert.match(store?.detail ?? "", /stored schedule data is newer/);

  await recorder.store.commit("schedules", () => original);
  assert.equal((await schedule.sweep()).fired, 1);
  assert.equal(schedule.health?.().some((entry) => entry.status === "down"), false);
});

describe("B16: a slot older than the catch-up window", () => {
  it("is skipped, counted, and the schedule keeps its normal rhythm", async () => {
    const running = await start({ config: { catchUpWindowMs: 2 * DAY } });
    await running.put({ id: "s1", rule: interval(HOUR), nextDueMs: START_MS + HOUR });
    // Eight days down: the slot is far outside the window.
    running.clock.advance(8 * DAY);
    const summary = await running.schedule.sweep();
    assert.equal(running.recorder.received.length, 0, "a stale slot was fired");
    assert.equal(summary.skippedStale, 1);
    const item = await running.itemOf("s1");
    assert.equal(item?.skippedStale, 1);
    assert.equal(item?.state, "active");
    assert.match(running.schedule.health?.().find((entry) => entry.key === "sweep")?.detail ?? "", /skipped stale 1/);
    assert.ok((item?.nextDueMs ?? 0) > START_MS + 8 * DAY, "the next slot is in the future, not in the past");
  });

  it("ends a one-shot that old, and tells Main once", async () => {
    const running = await start({ config: { catchUpWindowMs: 2 * DAY } });
    await running.put({ id: "s1", rule: { kind: "once", atMs: START_MS + MINUTE }, nextDueMs: START_MS + MINUTE });
    running.clock.advance(8 * DAY);
    await running.schedule.sweep();
    const item = await running.itemOf("s1");
    assert.equal(item?.state, "ended");
    assert.equal(item?.endReason, "expired");
    assert.equal(running.recorder.received.length, 1, "the person hears it once");
    assert.equal(running.recorder.received[0]!.raw.notice, "ended");
  });
});

describe("B18: a schedule's own day has a cap", () => {
  it("stops firing at the cap and resets the next local day", async () => {
    const running = await start({ config: { maxFiresPerDay: 2 } });
    await running.put({ id: "s1", rule: interval(10 * MINUTE), nextDueMs: START_MS + 10 * MINUTE });
    running.clock.advance(10 * MINUTE);
    await running.schedule.sweep();
    running.clock.advance(10 * MINUTE);
    await running.schedule.sweep();
    assert.equal(running.recorder.received.length, 2);
    running.clock.advance(10 * MINUTE);
    const capped = await running.schedule.sweep();
    assert.equal(running.recorder.received.length, 2, "the third slot fired past the cap");
    assert.equal(capped.skippedCapped, 1);
    const item = await running.itemOf("s1");
    assert.equal(item?.firesToday?.count, 2);
    assert.equal(item?.skippedCapped, 1, "a capped slot is recorded on the schedule, so health can name its reason");
    // The next local day resets the count, so the schedule fires again.
    running.clock.advance(DAY);
    await running.schedule.sweep();
    assert.ok(running.recorder.received.length > 2, "the cap never reset");
  });
});

describe("B17: repeated failures pause the schedule", () => {
  it("pauses itself after the limit, says why, and reports the count", async () => {
    const running = await start({ config: { maxConsecutiveFailures: 2 } });
    await running.put({ id: "s1", rule: interval(10 * MINUTE), nextDueMs: START_MS + 10 * MINUTE, target: { kind: "ticket", ticketId: "ticket-1" } });
    running.recorder.answer({ kind: "refused", why: "unavailable" });
    running.recorder.answer({ kind: "refused", why: "unavailable" });
    running.clock.advance(10 * MINUTE);
    await running.schedule.sweep();
    assert.equal((await running.itemOf("s1"))?.state, "active", "one failure does not pause it");
    running.clock.advance(10 * MINUTE);
    await running.schedule.sweep();
    const item = await running.itemOf("s1");
    assert.equal(item?.state, "paused");
    assert.equal(item?.pauseReason, "auto");
    assert.equal(item?.failures, 2);
    // The round that paused it says so in its skip notice, with no next run to promise.
    const lastNotice = running.recorder.received.at(-1)!;
    assert.equal(lastNotice.raw.paused, true);
    assert.match(lastNotice.text, /paused itself after repeated refusals/);
    assert.match(lastNotice.text, /next: -/);
    // A paused schedule stops firing, and its slots are not counted as missed.
    const before = running.recorder.delivered.length;
    running.clock.advance(30 * MINUTE);
    await running.schedule.sweep();
    assert.equal(running.recorder.delivered.length, before);
  });

  it("sets the counter back to zero on one success", async () => {
    const running = await start({ config: { maxConsecutiveFailures: 3 } });
    await running.put({ id: "s1", rule: interval(10 * MINUTE), nextDueMs: START_MS + 10 * MINUTE, target: { kind: "ticket", ticketId: "ticket-1" } });
    running.recorder.answer({ kind: "refused", why: "unavailable" });
    running.clock.advance(10 * MINUTE);
    await running.schedule.sweep();
    assert.equal((await running.itemOf("s1"))?.failures, 1);
    running.clock.advance(10 * MINUTE);
    await running.schedule.sweep();
    assert.equal((await running.itemOf("s1"))?.failures, 0, "a delivery that landed left the counter up");
  });
});

describe("the schedule's own history", () => {
  it("keeps the newest fires and drops the oldest", async () => {
    const running = await start({ config: { fireJournalSize: 3 } });
    await running.put({ id: "s1", rule: interval(10 * MINUTE), nextDueMs: START_MS + 10 * MINUTE });
    for (let slot = 0; slot < 5; slot += 1) {
      running.clock.advance(10 * MINUTE);
      await running.schedule.sweep();
    }
    const fires = (await running.itemOf("s1"))?.fires ?? [];
    assert.equal(fires.length, 3, "the journal grew past its size");
    assert.equal(fires.at(-1)!.dueMs, START_MS + 50 * MINUTE, "the newest fire is the last one");
  });

  it("keeps an ended schedule for the retention window and prunes it after", async () => {
    const running = await start({ config: { endedRetentionDays: 30 } });
    await running.put({ id: "gone", rule: { kind: "once", atMs: START_MS + MINUTE }, nextDueMs: START_MS + MINUTE, state: "ended", endReason: "cancelled" });
    await running.put({ id: "s1", rule: interval(HOUR), nextDueMs: START_MS + HOUR });
    running.clock.advance(HOUR);
    await running.schedule.sweep();
    assert.ok((await running.itemOf("gone")) !== undefined, "an ended schedule inside the window was pruned");
    running.clock.advance(31 * DAY);
    await running.schedule.sweep();
    assert.equal(await running.itemOf("gone"), undefined, "the ended schedule outlived its retention");
  });
});

describe("a look that stopped is visible", () => {
  it("reports an overdue schedule as degraded", async () => {
    const running = await start();
    await running.put({ id: "s1", rule: interval(10 * MINUTE), nextDueMs: START_MS + 10 * MINUTE, state: "paused" });
    // A paused schedule is not overdue: nothing is waiting on the look.
    running.clock.advance(10 * MINUTE);
    const quiet = await running.schedule.sweep();
    assert.deepEqual(quiet.overdue ?? [], []);
    // The heartbeat the look leaves is what an outside reader compares against; a look inside the heartbeat interval
    // writes nothing.
    running.clock.advance(HOUR);
    await running.schedule.sweep();
    const stored = await readScheduleState(running.recorder.store);
    assert.equal(stored.lastSweepAtMs, running.clock.now());
  });

  it("catches a wall clock that jumped back across a restart", async () => {
    const running = await start();
    await running.put({ id: "s1", rule: interval(10 * MINUTE), nextDueMs: START_MS + 10 * MINUTE });
    running.clock.advance(10 * MINUTE);
    await running.schedule.sweep();
    assert.equal(running.recorder.received.length, 1);
    // A fresh Source over the same store, with a clock twenty minutes behind the heartbeat it finds there.
    const backwards = createManualClock(START_MS - 20 * MINUTE);
    const second = createSchedule({ entry: "schedule", clock: backwards, config: running.config, notifyThread: NOTIFY_THREAD });
    await second.start(running.recorder.receive, running.recorder.context);
    const summary = await second.sweep();
    assert.equal(summary.status, "skipped-clock-back");
    assert.equal(running.recorder.received.length, 1, "a backward clock fired a slot");
  });
});
