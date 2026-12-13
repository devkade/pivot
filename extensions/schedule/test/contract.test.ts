import { describe } from "node:test";
import { entryId, type AgentAPI, type SourceContext } from "@pivot/extension-api";
import { createFakeHostServices, runAgentContract, runSourceContract, type SourceHarness } from "@pivot/extension-api/testing";
import { pivotExtension } from "../src/definition.ts";
import { createSchedule } from "../src/schedule.ts";
import { commitScheduleState, emptyScheduleState, type ScheduleItem } from "../src/store.ts";
import { createManualClock, NOTIFY_THREAD, sourceRecorder } from "../src/testing.ts";

const START_MS = 1_765_000_000_000;
const MINUTE = 60_000;

// The Source contract, over this extension's real sweep and its real store: an interval whose first slot is five minutes
// away, so the harness can make it due without waiting.
describe("source contract", () => {
  runSourceContract(async (): Promise<SourceHarness> => {
    const clock = createManualClock(START_MS);
    const recorder = sourceRecorder();
    const schedule = createSchedule({ entry: "schedule", clock, config: { tickMs: MINUTE }, notifyThread: NOTIFY_THREAD });
    const handle = await schedule.start(recorder.receive, recorder.context as SourceContext);
    const item: ScheduleItem = {
      id: "s1",
      name: "check the deployment",
      request: "asked in a test",
      rule: { kind: "interval", everyMs: 5 * MINUTE, anchorMs: START_MS },
      zone: "UTC",
      brief: "check the deployment",
      target: { kind: "main" },
      state: "active",
      nextDueMs: START_MS + 5 * MINUTE,
      failures: 0,
      createdAt: START_MS,
      updatedAt: START_MS,
    };
    await commitScheduleState(recorder.store, () => ({ ...emptyScheduleState(), seq: 1, items: [item] }));
    return {
      entry: entryId("schedule"),
      extension: schedule,
      clock,
      async advanceToNextDue() {
        clock.advance(5 * MINUTE);
        await schedule.sweep();
      },
      async lookAgain() {
        await schedule.sweep();
      },
      async stop() {
        await handle?.stop();
      },
      received: recorder.received,
    };
  }, "schedule source");
});

// The agent surface's contract: one scope, names contributed once, the Durable extension installs.
describe("agent contract", () => {
  runAgentContract(() => ({
    extension: pivotExtension.create(
      { notify: "notify" },
      createFakeHostServices({ entryId: "schedule", messengers: { notify: { homeThread: () => NOTIFY_THREAD } } }),
    ).agent as AgentAPI,
  }));
});
