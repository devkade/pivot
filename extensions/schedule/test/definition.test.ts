import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createFakeHostServices } from "@pivot/extension-api/testing";
import { resolveScheduleConfig } from "../src/config.ts";
import { pivotExtension, scheduleFromSettings, scheduleSettings } from "../src/definition.ts";
import { createManualClock, NOTIFY_THREAD, sourceRecorder } from "../src/testing.ts";
import { createSchedule } from "../src/schedule.ts";
import { commitScheduleState, emptyScheduleState } from "../src/store.ts";

const START_MS = 1_765_000_000_000;

function services() {
  return createFakeHostServices({ entryId: "schedule", messengers: { notify: { homeThread: () => NOTIFY_THREAD } } });
}

describe("the entry's definition", () => {
  it("builds a trigger entry and the agent surface over it", () => {
    const apis = pivotExtension.create({ notify: "notify" }, services());
    assert.deepEqual(Object.keys(apis).sort(), ["agent", "trigger"]);
    assert.equal(typeof apis.trigger?.start, "function");
    assert.equal(typeof apis.trigger?.health, "function");
    assert.equal(apis.agent?.scope, "main");
    assert.equal((apis.agent?.durable.tools ?? []).length, 3, "the three tools are the agent surface");
  });

  it("refuses a notify setting that names no messenger", () => {
    assert.throws(() => scheduleFromSettings({ notify: "nowhere" }, services()), /is not a messenger/);
  });

  it("takes the settings schema's defaults from one place, and the schema accepts them", async () => {
    const { compile } = await import("@earendil-works/pi-schema");
    const validator = compile(scheduleSettings);
    assert.equal(validator.check({ notify: "notify" }), true, "an entry may set only notify");
    assert.equal(validator.check({ notify: "" }), false, "notify may not be empty");
    assert.equal(validator.check({ notify: "notify", tickMs: 0 }), false, "tickMs must be positive");
    assert.equal(validator.check({ notify: "notify", maxFiresPerTick: 2 }), true);
    // The defaults a person reads in the schema's descriptions are the ones the code runs.
    const config = resolveScheduleConfig({ entry: "schedule" });
    assert.equal(config.tickMs, 10_000);
    assert.equal(config.maxFiresPerTick, 4);
  });
});

describe("health", () => {
  it("reports a look and the last fire under their own keys", async () => {
    const clock = createManualClock(START_MS);
    const recorder = sourceRecorder();
    const schedule = createSchedule({ entry: "schedule", clock, config: { tickMs: 1_000 }, notifyThread: NOTIFY_THREAD });
    await schedule.start(recorder.receive, recorder.context);
    await commitScheduleState(recorder.store, () => ({
      ...emptyScheduleState(),
      seq: 1,
      items: [
        {
          id: "s1",
          name: "check the thing",
          request: "asked in a test",
          rule: { kind: "once", atMs: START_MS + 60_000 },
          zone: "UTC",
          brief: "check the thing",
          target: { kind: "main" },
          state: "active",
          nextDueMs: START_MS + 60_000,
          failures: 0,
          createdAt: START_MS,
          updatedAt: START_MS,
        },
      ],
    }));
    clock.advance(60_000);
    await schedule.sweep();
    const health = schedule.health?.() ?? [];
    assert.deepEqual(
      health.map((entry) => entry.key),
      ["sweep", "fire"],
    );
    assert.equal(health[0]!.status, "ok");
    // The one-shot ended as it fired, so the look reports what it did rather than an active schedule.
    assert.match(health[0]!.detail ?? "", /due 1 · fired 1 · paused 0/);
    assert.match(health[1]!.detail ?? "", /s1 .* main/);
  });

  it("says so before its first look", () => {
    const schedule = createSchedule({ entry: "schedule", clock: createManualClock(START_MS), notifyThread: NOTIFY_THREAD });
    assert.deepEqual(
      (schedule.health?.() ?? []).map((entry) => entry.detail),
      ["no look yet"],
    );
  });
});
