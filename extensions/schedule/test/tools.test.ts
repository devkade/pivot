import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { readFileSync } from "node:fs";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { threadKey, type AgentAPI } from "@pivot/extension-api";
import { resolveScheduleConfig } from "../src/config.ts";
import { parseScheduleState, readScheduleState } from "../src/store.ts";
import { createSchedule, type Schedule } from "../src/schedule.ts";
import { scheduleTools, type ScheduleRuntime } from "../src/tools.ts";
import { createManualClock, NOTIFY_THREAD, sourceRecorder, type SourceRecorder } from "../src/testing.ts";

const START_MS = 1_765_000_000_000;
const ZONE = "Asia/Seoul";

interface World {
  readonly runtime: ScheduleRuntime;
  readonly agent: AgentAPI;
  readonly schedule: Schedule;
  readonly recorder: SourceRecorder;
  readonly clock: ReturnType<typeof createManualClock>;
}

// The entry as a deployment runs it: one runtime shared by the Source (which sets the store at start) and the tools.
async function startEntry(): Promise<World> {
  const clock = createManualClock(START_MS);
  const recorder = sourceRecorder();
  const runtime: ScheduleRuntime = {
    entry: "schedule",
    timeZone: ZONE,
    clock,
    notifyThread: threadKey(NOTIFY_THREAD),
    config: resolveScheduleConfig({ entry: "schedule", timeZone: ZONE }),
  };
  const schedule = createSchedule({
    entry: runtime.entry,
    clock,
    timeZone: ZONE,
    config: runtime.config,
    notifyThread: threadKey(NOTIFY_THREAD),
    onStart: (store) => {
      runtime.store = store;
    },
  });
  await schedule.start(recorder.receive, recorder.context);
  return { runtime, agent: scheduleTools(runtime), schedule, recorder, clock };
}

const toolOf = (agent: AgentAPI, name: string) => {
  const tool = (agent.durable.tools ?? []).find((candidate) => candidate.name === name);
  assert.ok(tool, `no tool ${name}`);
  return tool;
};

// A tool's answer as the JSON a model reads: one text part, parsed.
async function call(world: World, name: string, args: Record<string, unknown>): Promise<Record<string, unknown>> {
  const tool = toolOf(world.agent, name);
  const answer = (await tool.execute(args as never, {} as never, BACKGROUND_CONTEXT)) as { output: { type: string; text: string }[] };
  assert.equal(answer.output.length, 1);
  assert.equal(answer.output[0]!.type, "text");
  return JSON.parse(answer.output[0]!.text) as Record<string, unknown>;
}

describe("a newer schedule schema", () => {
  for (const [name, args] of [
    ["schedule_set", { when: "in 30m", brief: "check" }],
    ["schedule_set", { id: "s1", state: "paused" }],
    ["schedule_list", {}],
    ["schedule_cancel", { id: "s1" }],
  ] as const) {
    it(`explains why ${name} ${JSON.stringify(args)} cannot proceed`, async () => {
      const world = await startEntry();
      const newer = { version: 2, seq: 3, items: [], future: true };
      await world.recorder.store.commit("schedules", () => newer);
      const answer = await call(world, name, args);
      assert.deepEqual(answer, { ok: false, reason: "the stored schedule data is newer than this Pivot build" });
      assert.deepEqual(await world.recorder.store.read("schedules"), newer);
    });
  }
});

describe("schedule_set", () => {
  it("leaves the store empty after an elapsed time explicitly marked today", async () => {
    const world = await startEntry();
    for (const when of ["today 00:00", "오늘 0시"]) {
      const answer = await call(world, "schedule_set", { when, brief: "check" });
      assert.equal(answer.ok, false);
      assert.deepEqual((await readScheduleState(world.recorder.store)).items, []);
    }
  });

  it("creates a schedule from the person's words and answers with what it read", async () => {
    const world = await startEntry();
    const answer = await call(world, "schedule_set", { when: "평일 8시", brief: "check the deployment", ticketId: "ticket-1" });
    assert.equal(answer.ok, undefined);
    assert.equal(answer.id, "s1");
    assert.deepEqual(answer.rule, { kind: "wall", text: "every weekday 08:00", zone: ZONE });
    assert.deepEqual(answer.target, { kind: "ticket", ticketId: "ticket-1" });
    assert.equal(answer.state, "active");
    assert.equal(answer.existing, false);
    assert.equal((answer.next as string[]).length, 3, "a person gets the next three slots");
    for (const slot of answer.next as string[]) assert.match(slot, /^\d{4}-\d{2}-\d{2} 08:00$/, `a next slot reads as the person's wall clock: ${slot}`);
    const stored = await readScheduleState(world.runtime.store!);
    assert.equal(stored.items.length, 1);
    assert.equal(stored.items[0]!.request, "평일 8시", "the person's own words are kept");
  });

  it("uses one zone for every slot of an edited schedule", async () => {
    const world = await startEntry();
    const { id } = await call(world, "schedule_set", { when: "평일 8시", zone: "UTC", brief: "check" });
    for (const zone of [undefined, ZONE]) {
      const edit = await call(world, "schedule_set", { id, when: "평일 10시", ...(zone && { zone }) });
      const stored = (await readScheduleState(world.runtime.store!)).items[0]!;
      assert.equal(stored.zone, zone ?? "UTC");
      assert.equal(new Date(stored.nextDueMs).getUTCHours(), zone ? 1 : 10);
      for (const slot of edit.next as string[]) assert.match(slot, /10:00/);
    }
  });

  it("refuses a time it cannot read, with the shapes it takes and nothing stored", async () => {
    const world = await startEntry();
    const answer = await call(world, "schedule_set", { when: "매 5분", brief: "look" });
    assert.equal(answer.ok, false);
    assert.match(String(answer.reason), /shortest repeat is every 10m/);
    assert.ok(Array.isArray(answer.shapes) && (answer.shapes as string[]).length > 0);
    assert.equal((await readScheduleState(world.runtime.store!)).items.length, 0, "a refusal stored something");
  });

  it("returns the existing schedule instead of making a second one", async () => {
    const world = await startEntry();
    const first = await call(world, "schedule_set", { when: "in 30m", brief: "look again" });
    const again = await call(world, "schedule_set", { when: "in 30m", brief: "look again" });
    assert.equal(again.id, first.id);
    assert.equal(again.existing, true);
    assert.equal((await readScheduleState(world.runtime.store!)).items.length, 1);
  });

  it("pauses, resumes and refuses what it cannot do", async () => {
    const world = await startEntry();
    await call(world, "schedule_set", { when: "in 2h", brief: "look" });
    const paused = await call(world, "schedule_set", { id: "s1", state: "paused" });
    assert.equal(paused.state, "paused");
    assert.deepEqual(paused.next, [], "a paused schedule has no next slot");
    const stored = await readScheduleState(world.runtime.store!);
    assert.equal(stored.items[0]!.pauseReason, "person");
    const resumed = await call(world, "schedule_set", { id: "s1", state: "active" });
    assert.equal(resumed.state, "active");
    const unknown = await call(world, "schedule_set", { id: "s9", state: "paused" });
    assert.equal(unknown.ok, false);
    const nothing = await call(world, "schedule_set", { id: "s1" });
    assert.equal(nothing.ok, false);
    assert.match(String(nothing.reason), /set state/);
  });

  it("refuses past the entry's limit, and names the limit and the count", async () => {
    const world = await startEntry();
    const runtime = world.runtime as ScheduleRuntime;
    runtime.store = world.runtime.store;
    // A config with a small limit is the only way to reach this cheaply: the entry's own settings decide it.
    const small = { ...runtime, config: { ...runtime.config, maxSchedules: 1 } } as ScheduleRuntime;
    const agent = scheduleTools(small);
    const set = (args: Record<string, unknown>) => toolOf(agent, "schedule_set").execute(args as never, {} as never, BACKGROUND_CONTEXT) as Promise<{ output: { text: string }[] }>;
    await set({ when: "in 30m", brief: "one" });
    const refused = JSON.parse((await set({ when: "in 45m", brief: "two" })).output[0]!.text) as Record<string, unknown>;
    assert.equal(refused.ok, false);
    assert.equal(refused.limit, 1);
    assert.equal(refused.current, 1);
  });

  it("keeps the standing permission to start Tickets only when the person's brief was given it", async () => {
    const world = await startEntry();
    const plain = await call(world, "schedule_set", { when: "in 30m", brief: "check the deployment" });
    assert.equal(plain.mayStart, false, "a schedule nobody gave the permission to says so");
    const starts = await call(world, "schedule_set", { when: "in 45m", brief: "run the bug batch and start a Ticket", mayStart: true });
    assert.equal(starts.mayStart, true);
    const stored = await readScheduleState(world.runtime.store!);
    assert.equal(stored.items.find((item) => item.id === plain.id)!.mayStart, undefined, "no permission, no field");
    assert.equal(stored.items.find((item) => item.id === starts.id)!.mayStart, true);
    const listed = (await call(world, "schedule_list", {})).schedules as Record<string, unknown>[];
    assert.deepEqual(listed.map((item) => [item.id, item.mayStart]), [[plain.id, false], [starts.id, true]]);
    // An edit sets it and clears it, and the same rule again states the permission this call names.
    assert.equal((await call(world, "schedule_set", { id: plain.id, mayStart: true })).mayStart, true);
    assert.equal((await readScheduleState(world.runtime.store!)).items.find((item) => item.id === plain.id)!.mayStart, true);
    assert.equal((await call(world, "schedule_set", { id: plain.id, mayStart: false })).mayStart, false);
    assert.equal((await readScheduleState(world.runtime.store!)).items.find((item) => item.id === plain.id)!.mayStart, undefined);
    assert.equal((await call(world, "schedule_set", { when: "in 45m", brief: "run the bug batch and start a Ticket", mayStart: false })).mayStart, false);
  });

  it("keeps a different brief at the same time as a schedule of its own, permission and all (#692)", async () => {
    const world = await startEntry();
    const first = await call(world, "schedule_set", { when: "in 30m", brief: "check the deployment" });
    const second = await call(world, "schedule_set", { when: "in 30m", brief: "run the bug batch and start a Ticket", mayStart: true });
    assert.notEqual(second.id, first.id, "a different brief is not the same schedule");
    assert.equal(second.existing, false);
    const stored = await readScheduleState(world.runtime.store!);
    const old = stored.items.find((item) => item.id === first.id)!;
    const fresh = stored.items.find((item) => item.id === second.id)!;
    assert.equal(old.brief, "check the deployment", "the old brief is unchanged");
    assert.equal(old.mayStart, undefined, "and it did not receive the new brief's permission");
    assert.equal(fresh.brief, "run the bug batch and start a Ticket");
    assert.equal(fresh.mayStart, true);
  });

  it("refuses before the entry has started, rather than keeping schedules somewhere else", async () => {
    const runtime: ScheduleRuntime = {
      entry: "schedule",
      timeZone: ZONE,
      clock: createManualClock(START_MS),
      config: resolveScheduleConfig({ entry: "schedule", timeZone: ZONE }),
    };
    const agent = scheduleTools(runtime);
    await assert.rejects(toolOf(agent, "schedule_set").execute({ when: "in 30m", brief: "x" } as never, {} as never, BACKGROUND_CONTEXT), /not running yet/);
  });
});

describe("schedule_list", () => {
  it("shows what a person can act on, and the last fire", async () => {
    const world = await startEntry();
    await call(world, "schedule_set", { when: "매일 8시", brief: "check the deployment" });
    const listed = await call(world, "schedule_list", {});
    const schedules = listed.schedules as Record<string, unknown>[];
    assert.equal(schedules.length, 1);
    assert.equal(schedules[0]!.ruleText, `every day 08:00 ${ZONE}`);
    assert.equal(schedules[0]!.state, "active");
    assert.ok(String(schedules[0]!.next).length > 0);
    assert.equal(schedules[0]!.consecutiveFailures, 0);
    assert.equal(typeof listed.now, "string");
  });

  it("counts skipped rounds by reason, and says why the last one did not fire", async () => {
    const world = await startEntry();
    await call(world, "schedule_set", { when: "every 10m", brief: "look", ticketId: "ticket-1" });
    world.recorder.answer({ kind: "refused", why: "attention" });
    world.clock.advance(10 * 60_000);
    await world.schedule.sweep();
    const schedules = (await call(world, "schedule_list", {})).schedules as Record<string, unknown>[];
    assert.deepEqual(schedules[0]!.skipped, { stale: 0, busy: 1, capped: 0 });
    const last = schedules[0]!.last as Record<string, unknown>;
    assert.equal(last.result, "refused");
    assert.equal(last.why, "attention");
    assert.match(String(last.at), /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/, "the last fire reads as the person's wall clock");
  });

  it("hides paused and ended schedules unless asked for all of them", async () => {
    const world = await startEntry();
    await call(world, "schedule_set", { when: "in 30m", brief: "one" });
    await call(world, "schedule_set", { id: "s1", state: "paused" });
    assert.equal(((await call(world, "schedule_list", {})) as { schedules: unknown[] }).schedules.length, 0);
    const all = await call(world, "schedule_list", { include: "all" });
    const shown = (all.schedules as Record<string, unknown>[])[0]!;
    assert.equal(shown.state, "paused");
    assert.equal(shown.pauseReason, "person");
  });
});

describe("schedule_cancel", () => {
  it("ends the schedule, keeps the record and says why", async () => {
    const world = await startEntry();
    await call(world, "schedule_set", { when: "in 30m", brief: "one" });
    const cancelled = await call(world, "schedule_cancel", { id: "s1" });
    assert.equal(cancelled.state, "ended");
    assert.equal(cancelled.endReason, "cancelled");
    const stored = parseScheduleState(await world.runtime.store!.read("schedules"));
    assert.equal(stored.items[0]!.state, "ended");
    const unknown = await call(world, "schedule_cancel", { id: "s9" });
    assert.equal(unknown.ok, false);
  });
});

describe("what the model reads", () => {
  it("carries the prose asset for each tool, word for word", async () => {
    const world = await startEntry();
    const asset = (name: string): string => readFileSync(new URL(`../prompts/tools/${name}.md`, import.meta.url), "utf8").replace(/\n$/, "");
    for (const name of ["schedule_set", "schedule_list", "schedule_cancel"]) {
      const description = toolOf(world.agent, name).description ?? "";
      assert.ok(description.includes(asset(name)), `${name}'s description does not carry its asset`);
    }
  });

  it("keeps every tool in Main's bundle and out of an Executor's", async () => {
    const world = await startEntry();
    assert.equal(world.agent.scope, "main");
    assert.deepEqual(
      (world.agent.durable.tools ?? []).map((tool) => tool.name).sort(),
      ["schedule_cancel", "schedule_list", "schedule_set"],
    );
  });

  it("names the tools after the entry, so two entries of this package do not collide", async () => {
    const world = await startEntry();
    const second = scheduleTools({ ...world.runtime, entry: "schedule-two" });
    const names = (second.durable.tools ?? []).map((tool) => tool.name);
    assert.deepEqual(names, ["schedule_set_schedule-two", "schedule_list_schedule-two", "schedule_cancel_schedule-two"]);
  });
});
