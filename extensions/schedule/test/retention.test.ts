import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { STORE_MAX_BYTES } from "@pivot/extension-api";
import { commitScheduleState, readScheduleState, type ScheduleItem } from "../src/store.ts";
import { createManualClock, NOTIFY_THREAD, sourceRecorder } from "../src/testing.ts";
import { createSchedule } from "../src/schedule.ts";
import { resolveScheduleConfig } from "../src/config.ts";

// The store's size is a long-run property: what one entry holds after months of use has to stay inside the limit the store
// enforces, and the rules that keep it there are the journal's size, the ended schedules' retention and the entry's cap.
const START_MS = 1_765_000_000_000;
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

const briefOf = (length: number): string => "x".repeat(length);

function itemAt(index: number, brief: number, fires: number): ScheduleItem {
  return {
    id: `s${index}`,
    name: `schedule ${index}`,
    request: briefOf(brief),
    rule: { kind: "interval", everyMs: 10 * MINUTE, anchorMs: START_MS },
    zone: "UTC",
    brief: briefOf(brief),
    target: { kind: "main" },
    state: "active",
    nextDueMs: START_MS + 10 * MINUTE,
    failures: 0,
    fires: Array.from({ length: fires }, (_, at) => ({ dueMs: START_MS + at * MINUTE, atMs: START_MS + at * MINUTE, result: "main" as const, missed: 0, lateMs: 0 })),
    createdAt: START_MS,
    updatedAt: START_MS,
  };
}

async function start(options: Parameters<typeof resolveScheduleConfig>[0] = {}) {
  const clock = createManualClock(START_MS);
  const recorder = sourceRecorder();
  const config = resolveScheduleConfig({ entry: "schedule", timeZone: "UTC", tickMs: 30 * DAY, ...options });
  const schedule = createSchedule({ entry: "schedule", clock, config, notifyThread: NOTIFY_THREAD });
  await schedule.start(recorder.receive, recorder.context);
  return { clock, recorder, config, schedule };
}

describe("what one entry's store holds at the limit", () => {
  it("32 schedules with the longest briefs and full journals stay inside the limit the store enforces", async () => {
    const running = await start();
    const brief = running.config.briefMaxChars;
    await commitScheduleState(running.recorder.store, (state) => ({
      ...state,
      seq: running.config.maxSchedules,
      items: Array.from({ length: running.config.maxSchedules }, (_, index) => itemAt(index + 1, brief, running.config.fireJournalSize)),
    }));
    const written = await running.recorder.store.read("schedules");
    assert.ok(written !== undefined);
    const bytes = new TextEncoder().encode(JSON.stringify(written)).length;
    assert.ok(bytes < STORE_MAX_BYTES, `the full entry is ${bytes} bytes, over the ${STORE_MAX_BYTES} limit`);
    // And the store agrees: a further commit that stays inside the same value is accepted.
    await commitScheduleState(running.recorder.store, (state) => ({ ...state, seq: state.seq }));
    assert.equal((await readScheduleState(running.recorder.store)).items.length, running.config.maxSchedules);
  });

  it("a value past the store's own limit is refused, never cut", async () => {
    const running = await start();
    // The entry's cap is what keeps a real store small; the store's own limit is the backstop under a setting raised past
    // its sense, and it refuses rather than cutting what it cannot hold.
    await assert.rejects(
      commitScheduleState(running.recorder.store, (state) => ({ ...state, items: [itemAt(1, STORE_MAX_BYTES, 0)] })),
      (error: unknown) => String(error).length > 0,
    );
    assert.equal((await readScheduleState(running.recorder.store)).items.length, 0, "a refused commit stored something");
  });

  it("prunes an ended schedule after its retention and leaves the active ones alone", async () => {
    const running = await start({ endedRetentionDays: 30 });
    await commitScheduleState(running.recorder.store, (state) => ({
      ...state,
      seq: 3,
      items: [
        { ...itemAt(1, 10, 0), state: "ended", endReason: "cancelled", updatedAt: START_MS },
        { ...itemAt(2, 10, 0), state: "active" },
        itemAt(3, 10, 0),
      ],
    }));
    running.clock.advance(31 * DAY);
    await running.schedule.sweep();
    const stored = await readScheduleState(running.recorder.store);
    assert.deepEqual(
      stored.items.map((item) => item.id),
      ["s2", "s3"],
      "the ended schedule outlived its retention, or an active one was pruned",
    );
  });
});
