// Event loop delay and SQLite write contention metrics (#695): a stalled phase had no lag or lock number behind it.
import assert from "node:assert/strict";
import { test } from "node:test";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { Storage } from "@earendil-works/pi-durable";
import { InMemoryTelemetryContext } from "@earendil-works/pi-telemetry";
import {
  EVENT_LOOP_DELAY_METRIC,
  EVENT_LOOP_P99_METRIC,
  EVENT_LOOP_STALLS_METRIC,
  isBusyError,
  observeStorage,
  SQLITE_BUSY_METRIC,
  SQLITE_COMMIT_METRIC,
  STALL_MS,
  startEventLoopMonitor,
} from "../src/contention.ts";

test("the event loop monitor records each window's peak and p99 delay and counts only the stalls", () => {
  const telemetry = new InMemoryTelemetryContext();
  let maxMs = 42;
  let p99Ms = 12;
  let resets = 0;
  const monitor = startEventLoopMonitor(telemetry, {
    intervalMs: 60_000,
    sampler: {
      get maxMs() {
        return maxMs;
      },
      get p99Ms() {
        return p99Ms;
      },
      reset() {
        resets += 1;
      },
    },
  });
  monitor.sample();
  maxMs = STALL_MS + 1;
  p99Ms = 55;
  monitor.sample();
  monitor.stop();

  assert.equal(resets, 2, "each sample starts a fresh window");
  const measurements = telemetry.getMetrics();
  const of = (name: string) => measurements.filter((measurement) => measurement.name === name);
  assert.deepEqual(
    of(EVENT_LOOP_DELAY_METRIC).map((measurement) => measurement.value),
    [42, STALL_MS + 1],
  );
  assert.deepEqual(
    of(EVENT_LOOP_P99_METRIC).map((measurement) => measurement.value),
    [12, 55],
  );
  assert.equal(of(EVENT_LOOP_STALLS_METRIC).length, 1, "only the window at or past the threshold is a stall");
});

test("a storage commit is timed by outcome and a busy refusal is counted", async () => {
  const telemetry = new InMemoryTelemetryContext();
  let refuse = false;
  const storage = {
    commit: async () => {
      if (refuse) throw new Error("database is locked");
      return { kind: "stored", stored: 1 };
    },
  } as unknown as Storage;
  const observed = observeStorage(storage, telemetry);
  await observed.commit([], () => {}, BACKGROUND_CONTEXT);
  refuse = true;
  await assert.rejects(() => observed.commit([], () => {}, BACKGROUND_CONTEXT), /database is locked/);

  const measurements = telemetry.getMetrics();
  assert.deepEqual(
    measurements.filter((measurement) => measurement.name === SQLITE_COMMIT_METRIC).map((measurement) => measurement.attributes.outcome),
    ["stored", "error"],
  );
  assert.equal(measurements.filter((measurement) => measurement.name === SQLITE_BUSY_METRIC).length, 1, "another writer's lock is counted once");
  assert.equal(isBusyError(new Error("SQLITE_BUSY: cannot start a transaction")), true);
  assert.equal(isBusyError(new Error("UNIQUE constraint failed")), false);
});
