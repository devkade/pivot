import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { threadKey, type Trigger } from "@pivot/extension-api";
import { commitScheduleState, readScheduleState, scheduleOf, type ScheduleItem } from "../src/store.ts";
import { createManualClock, NOTIFY_THREAD, sourceRecorder } from "../src/testing.ts";
import { createSchedule } from "../src/schedule.ts";
import { fireIdOf } from "../src/fire.ts";

// The behaviours this row holds, from the Schedule spec's §2.2: one fire per due, a repeated due repeated as the same key,
// missed slots coalesced into one fire, a clock that went backwards firing nothing, a paused schedule not firing, a
// Ticket that is busy skipped, and two entries never seeing each other's schedules.
const START_MS = 1_765_000_000_000;
const MINUTE = 60_000;

async function start(options: { readonly tickMs?: number; readonly maxFiresPerTick?: number; readonly startMs?: number; readonly onFire?: () => Promise<void> } = {}) {
  const clock = createManualClock(options.startMs ?? START_MS);
  const recorder = sourceRecorder();
  // A test drives the looks itself unless it is the one about the loop: a long tick keeps the timer out of the way of
  // an assertion about how many fires a due slot made.
  const schedule = createSchedule({ entry: "schedule", clock, config: { tickMs: options.tickMs ?? 60 * MINUTE, maxFiresPerTick: options.maxFiresPerTick ?? 4 }, notifyThread: NOTIFY_THREAD });
  const handle = await schedule.start(async (trigger) => {
    await options.onFire?.();
    return recorder.receive(trigger);
  }, recorder.context);
  return {
    handle,
    clock,
    recorder,
    schedule,
    async put(item: Partial<ScheduleItem> & Pick<ScheduleItem, "id" | "rule" | "nextDueMs">): Promise<ScheduleItem> {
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
      return stored;
    },
    async itemOf(id: string): Promise<ScheduleItem | undefined> {
      return scheduleOf(await readScheduleState(recorder.store), id);
    },
  };
}

const interval = (everyMs: number, anchorMs = START_MS) => ({ kind: "interval" as const, everyMs, anchorMs });

describe("B1: a due fires once", () => {
  it("preserves a cancellation committed while delivery was in flight", async () => {
    const running = await start({ onFire: async () => {
      await commitScheduleState(running.recorder.store, (state) => ({
        ...state, items: state.items.map((item) => ({ ...item, state: "ended", endReason: "cancelled" })),
      }));
    } });
    await running.put({ id: "s1", rule: interval(MINUTE), nextDueMs: START_MS });
    await running.schedule.sweep();
    running.clock.advance(MINUTE);
    await running.schedule.sweep();
    assert.equal(running.recorder.received.length, 1);
    assert.equal((await running.itemOf("s1"))?.endReason, "cancelled");
  });

  it("reports only still-pending reservations more than three ticks overdue", async () => {
    const running = await start({ tickMs: MINUTE, maxFiresPerTick: 1 });
    for (const [id, age] of [["s1", 5 * MINUTE], ["s2", 4 * MINUTE], ["s3", 40_000]] as const) {
      const due = START_MS - age;
      await running.put({ id, rule: interval(10 * MINUTE, due), nextDueMs: due });
    }
    const result = await running.schedule.sweep();
    assert.equal(result.fired, 1);
    assert.deepEqual(result.overdue, ["s2"]);
  });

  it("fires the due slot, records it, and does not fire it again on the next looks", async () => {
    const running = await start();
    await running.put({ id: "s1", rule: interval(10 * MINUTE), nextDueMs: START_MS + 10 * MINUTE });
    running.clock.advance(10 * MINUTE);
    await running.schedule.sweep();
    assert.deepEqual(
      running.recorder.received.map((trigger) => trigger.triggerId),
      [fireIdOf("s1", START_MS + 10 * MINUTE)],
    );
    const fired = running.recorder.received[0]!;
    assert.match(fired.text, /^\[event schedule s1\] schedule fired/);
    assert.match(fired.text, /next: /);
    // Ten seconds later the same schedule is not due again.
    running.clock.advance(10_000);
    await running.schedule.sweep();
    assert.equal(running.recorder.received.length, 1);
    const item = await running.itemOf("s1");
    assert.equal(item?.lastDueMs, START_MS + 10 * MINUTE);
    assert.equal(item?.nextDueMs, START_MS + 20 * MINUTE);
    assert.deepEqual(item?.lastResult && { kind: item.lastResult.kind, missed: item.lastResult.missed }, { kind: "main", missed: 0 });
  });

  it("a fire to a Ticket goes through the core's deliver, keeping the (entry, triggerId) identity", async () => {
    const running = await start();
    await running.put({ id: "s1", rule: interval(10 * MINUTE), nextDueMs: START_MS + 10 * MINUTE, target: { kind: "ticket", ticketId: "ticket-1" } });
    running.clock.advance(10 * MINUTE);
    await running.schedule.sweep();
    assert.equal(running.recorder.delivered.length, 1);
    assert.equal(running.recorder.delivered[0]!.ticketId, "ticket-1");
    assert.equal(running.recorder.delivered[0]!.trigger.triggerId, fireIdOf("s1", START_MS + 10 * MINUTE));
    assert.equal(running.recorder.received.length, 0, "a Ticket fire is not also relayed to Main");
  });
});

describe("B2: a fire whose commit failed is repeated, with the same key", () => {
  it("retries the same due slot, and the core's dedupe is what makes it one fire", async () => {
    const running = await start();
    await running.put({ id: "s1", rule: interval(10 * MINUTE), nextDueMs: START_MS + 10 * MINUTE });
    running.clock.advance(10 * MINUTE);
    // The commit never lands, as after a crash between the fire and the store write.
    const failing = { ...running.recorder.context.store, commit: async () => Promise.reject(new Error("store is closed")) };
    const original = running.recorder.context.store;
    (running.recorder.context as { store: typeof original }).store = failing as never;
    assert.equal((await running.schedule.sweep()).status, "store-failed");
    (running.recorder.context as { store: typeof original }).store = original;
    await running.handle?.stop();
    assert.equal(running.clock.pending(), 0);
    running.clock.advance(10_000);
    const replacement = createSchedule({ entry: "schedule", clock: running.clock, notifyThread: NOTIFY_THREAD });
    const handle = await replacement.start(running.recorder.receive, running.recorder.context);
    // A fresh source must derive the same receipt key without the old source's memory.
    await replacement.sweep();
    await handle?.stop();
    const ids = running.recorder.received.map((trigger) => trigger.triggerId);
    assert.deepEqual(ids, [fireIdOf("s1", START_MS + 10 * MINUTE), fireIdOf("s1", START_MS + 10 * MINUTE)]);
  });
});

describe("B4: slots missed while the host was down coalesce into one fire", () => {
  it("fires once for three missed slots and says how many it stood in for", async () => {
    const running = await start();
    await running.put({ id: "s1", rule: interval(10 * MINUTE), nextDueMs: START_MS + 10 * MINUTE });
    // 08:00, 08:10, 08:20 and 08:30 all passed; 08:37 is now.
    running.clock.advance(37 * MINUTE);
    await running.schedule.sweep();
    assert.equal(running.recorder.received.length, 1);
    const trigger = running.recorder.received[0]!;
    assert.equal(trigger.triggerId, fireIdOf("s1", START_MS + 30 * MINUTE), "the fire reports the newest passed slot");
    assert.match(trigger.text, /missed 2/);
    assert.match(trigger.text, /late 7m/);
    const item = await running.itemOf("s1");
    assert.equal(item?.nextDueMs, START_MS + 40 * MINUTE, "the next due is the first slot after now");
  });
});

describe("B5: a one-shot that came due while the host was down fires once and ends", () => {
  it("fires late, and never again", async () => {
    const running = await start();
    await running.put({ id: "s1", rule: { kind: "once", atMs: START_MS + 9 * MINUTE }, nextDueMs: START_MS + 9 * MINUTE });
    running.clock.advance(140 * MINUTE);
    await running.schedule.sweep();
    assert.equal(running.recorder.received.length, 1);
    assert.match(running.recorder.received[0]!.text, /late 131m/);
    assert.match(running.recorder.received[0]!.text, /next: -/);
    const item = await running.itemOf("s1");
    assert.equal(item?.state, "ended");
    running.clock.advance(60 * MINUTE);
    await running.schedule.sweep();
    assert.equal(running.recorder.received.length, 1);
  });
});

describe("B6: a wall clock that went backwards fires nothing", () => {
  it("takes the backward jump as a reset, not as a new due", async () => {
    const running = await start();
    await running.put({ id: "s1", rule: interval(10 * MINUTE), nextDueMs: START_MS + 10 * MINUTE });
    running.clock.advance(10 * MINUTE);
    await running.schedule.sweep();
    assert.equal(running.recorder.received.length, 1);
    // The clock jumps back twenty minutes: every slot looks due again.
    const backwards = createManualClock(START_MS - 20 * MINUTE);
    Object.assign(running.clock, { now: () => backwards.now(), advance: (ms: number) => backwards.advance(ms) });
    await running.schedule.sweep();
    assert.equal(running.recorder.received.length, 1, "the backward jump fired a slot");
    const item = await running.itemOf("s1");
    assert.equal(item?.lastDueMs, START_MS + 10 * MINUTE, "the fire that already happened is still the last one");
  });
});

describe("B11: a paused schedule does not fire, and resuming starts after now", () => {
  it("skips its slots while paused and does not count them as missed", async () => {
    const running = await start();
    await running.put({ id: "s1", rule: interval(10 * MINUTE), nextDueMs: START_MS + 10 * MINUTE, state: "paused" });
    running.clock.advance(30 * MINUTE);
    await running.schedule.sweep();
    assert.equal(running.recorder.received.length, 0);
    const paused = await running.itemOf("s1");
    assert.equal(paused?.lastResult, undefined, "a paused schedule recorded a fire it did not make");
  });
});

describe("B12: a Ticket that is waiting on a person is skipped, not piled on", () => {
  it("records the refusal and keeps the schedule running", async () => {
    const running = await start();
    await running.put({ id: "s1", rule: interval(10 * MINUTE), nextDueMs: START_MS + 10 * MINUTE, target: { kind: "ticket", ticketId: "ticket-1" } });
    running.recorder.answer({ kind: "refused", why: "attention" });
    running.clock.advance(10 * MINUTE);
    await running.schedule.sweep();
    const item = await running.itemOf("s1");
    assert.equal(item?.state, "active", "a busy Ticket ended the schedule");
    assert.equal(item?.lastResult?.why, "attention");
    assert.equal(item?.nextDueMs, START_MS + 20 * MINUTE, "the next slot is the normal rhythm");
  });
});

describe("B7/B8: a Ticket that is gone ends the schedule and Main hears it once", () => {
  it("ends on a stopped Ticket and tells Main", async () => {
    const running = await start();
    await running.put({ id: "s1", rule: interval(10 * MINUTE), nextDueMs: START_MS + 10 * MINUTE, target: { kind: "ticket", ticketId: "ticket-1" } });
    running.recorder.answer({ kind: "refused", why: "stopped" });
    running.clock.advance(10 * MINUTE);
    await running.schedule.sweep();
    const item = await running.itemOf("s1");
    assert.equal(item?.state, "ended");
    assert.equal(item?.endReason, "ticket-stopped");
    assert.equal(running.recorder.received.length, 1, "Main was told in one line");
    assert.match(running.recorder.received[0]!.text, /schedule ended: /);
    assert.equal(running.recorder.received[0]!.raw.notice, "ended");
  });
});

describe("B13: two entries never see each other's schedules", () => {
  it("keys the state by entry", async () => {
    const one = await start();
    const two = await start();
    await one.put({ id: "s1", rule: interval(10 * MINUTE), nextDueMs: START_MS + 10 * MINUTE });
    one.clock.advance(10 * MINUTE);
    await one.schedule.sweep();
    await two.schedule.sweep();
    assert.equal(one.recorder.received.length, 1);
    assert.equal(two.recorder.received.length, 0);
  });
});

describe("a look's own limits", () => {
  it("fires at most maxFiresPerTick, in due order, and leaves the rest for the next look", async () => {
    const running = await start({ maxFiresPerTick: 2 });
    await running.put({ id: "s2", rule: interval(10 * MINUTE), nextDueMs: START_MS + 10 * MINUTE });
    await running.put({ id: "s1", rule: interval(10 * MINUTE), nextDueMs: START_MS + 10 * MINUTE });
    await running.put({ id: "s3", rule: interval(10 * MINUTE), nextDueMs: START_MS + 10 * MINUTE });
    running.clock.advance(10 * MINUTE);
    await running.schedule.sweep();
    assert.equal(running.recorder.received.length, 2);
    await running.schedule.sweep();
    assert.equal(running.recorder.received.length, 3);
  });

  it("fires the rest of the look when one schedule's fire throws", async () => {
    const running = await start({ maxFiresPerTick: 3 });
    await running.put({ id: "s1", rule: interval(10 * MINUTE), nextDueMs: START_MS + 10 * MINUTE, target: { kind: "ticket", ticketId: "ticket-1" } });
    await running.put({ id: "s2", rule: interval(10 * MINUTE), nextDueMs: START_MS + 10 * MINUTE });
    // The first delivery's own call throws, as a store or core fault would.
    const store = running.recorder.context.store;
    const failing = {
      ...store,
      read: (key: string) => store.read(key),
    };
    running.recorder.context.deliver = async () => {
      throw new Error("the core went away");
    };
    void failing;
    running.clock.advance(10 * MINUTE);
    const summary = await running.schedule.sweep();
    assert.equal(summary.failed, 1);
    assert.equal(summary.fired, 1, "the second schedule still fired");
    assert.equal(running.recorder.received.length, 1);
  });

  it("refuses a heartbeat when a newer schema lands after the read", async () => {
    const { recorder, schedule } = await start();
    const newer = { version: 2, seq: 3, items: [], future: true };
    const store = recorder.context.store;
    const snapshot = await store.read("schedules");
    await store.commit("schedules", () => newer);
    const stale = { ...store, read: async () => snapshot };
    (recorder.context as { store: typeof store }).store = stale;
    const summary = await schedule.sweep();
    assert.deepEqual(await store.read("schedules"), newer);
    assert.equal(summary.status, "version-mismatch");
    assert.equal(schedule.health?.().find((entry) => entry.key === "store")?.status, "down");
  });

  it("writes nothing when nothing was due, inside its heartbeat interval", async () => {
    const running = await start();
    await running.put({ id: "s1", rule: interval(10 * MINUTE), nextDueMs: START_MS + 10 * MINUTE });
    // The first look leaves the heartbeat; the next one, a second later, has nothing to say.
    await running.schedule.sweep();
    running.clock.advance(1_000);
    let commits = 0;
    const store = running.recorder.context.store;
    const recording = {
      ...store,
      commit: (key: string, update: Parameters<typeof store.commit>[1]) => {
        commits += 1;
        return store.commit(key, update);
      },
    };
    (running.recorder.context as { store: typeof store }).store = recording as never;
    await running.schedule.sweep();
    assert.equal(commits, 0, "a look with nothing due committed a change");
  });
});

describe("the fire's sentence", () => {
  it("carries the header, the slot, the next slot, the brief and the bounded action", async () => {
    const running = await start();
    await running.put({ id: "s7", rule: interval(30 * MINUTE), nextDueMs: START_MS + 30 * MINUTE, brief: "look at the dev deployment" });
    running.clock.advance(30 * MINUTE);
    await running.schedule.sweep();
    const fired = running.recorder.received[0] as Trigger;
    const text = fired.text;
    assert.match(text, /^\[event schedule s7\] schedule fired: schedule s7/);
    assert.ok(text.includes(`when: ${new Date(START_MS + 30 * MINUTE).toISOString()}`), text);
    assert.ok(text.includes(`next: ${new Date(START_MS + 60 * MINUTE).toISOString()}`), text);
    assert.match(text, /may start tickets: no/, "the fire says whether the person's brief gave it that permission");
    assert.match(text, /look at the dev deployment/);
    assert.match(text, /Start Tickets only when the brief names work that starts them/);
    assert.match(text, /coming due is not an approval/i);
    assert.equal(fired.mayStart, false, "a schedule set with no permission starts no Ticket");
  });

  it("carries the standing permission to start Tickets when the person's brief was given it (#692)", async () => {
    const running = await start();
    await running.put({ id: "s8", rule: interval(30 * MINUTE), nextDueMs: START_MS + 30 * MINUTE, brief: "run the bug batch", mayStart: true });
    running.clock.advance(30 * MINUTE);
    await running.schedule.sweep();
    const fired = running.recorder.received[0] as Trigger;
    assert.equal(fired.mayStart, true);
    assert.match(fired.text, /may start tickets: yes/);
  });

  it("carries the notify messenger's home thread, so a person can answer it", async () => {
    const running = await start();
    await running.put({ id: "s1", rule: { kind: "once", atMs: START_MS + MINUTE }, nextDueMs: START_MS + MINUTE });
    running.clock.advance(MINUTE);
    await running.schedule.sweep();
    assert.deepEqual(running.recorder.received[0]!.threadKeys, [threadKey(NOTIFY_THREAD)]);
    assert.equal(running.recorder.received[0]!.addressed, true);
    assert.equal(running.recorder.received[0]!.author.id, "schedule");
  });
});
