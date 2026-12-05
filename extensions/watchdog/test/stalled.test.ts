import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { addTicket, HOUR, MIN, noticeFields, rig, STALL, ticket } from "./helpers.ts";

describe("stalled-ticket", () => {
  it("T1 raises exactly at the threshold", async () => {
    const r = rig();
    const a = addTicket(r, ticket("A"));
    const { wd } = await r.start();
    await wd.tick();
    r.clock.advance(STALL - 1);
    await wd.tick();
    assert.equal(r.rx.accepted.length, 0);
    r.clock.advance(1);
    await wd.tick();
    assert.equal(r.rx.accepted.length, 1);
    const t = r.rx.accepted[0]!;
    assert.deepEqual(t.source, { entry: "main" });
    assert.deepEqual(t.threadKeys, [a.startThread]);
    assert.equal(t.addressed, true);
    assert.equal(t.triggerId, "stalled:A:1:none");
    assert.equal(t.raw.kind, "stalled-ticket");
    const f = noticeFields(t.text);
    assert.equal(f.kind, "stalled-ticket");
    assert.equal(f.ticket, "A");
    assert.equal(f.silent_for_minutes, "30");
  });

  it("T2 one stall gives one notice, also across a new instance", async () => {
    const r = rig();
    addTicket(r, ticket("A"));
    const { wd, handle } = await r.start();
    await wd.tick();
    r.clock.advance(STALL);
    await wd.tick();
    for (let i = 0; i < 10; i++) {
      r.clock.advance(MIN);
      await wd.tick();
    }
    assert.equal(r.receiveCalls(), 1);
    assert.equal(r.events.filter((e) => e.type === "raised").length, 1);
    await handle.stop();
    const second = await r.start();
    await second.wd.tick();
    r.clock.advance(STALL);
    await second.wd.tick();
    assert.equal(r.receiveCalls(), 2);
    assert.equal(r.rx.duplicates.length, 1);
    assert.equal(r.rx.accepted.length, 1);
  });

  it("T3 a new Report or a new Assignment is a new episode", async () => {
    const r = rig();
    const a = addTicket(r, ticket("A"));
    const { wd } = await r.start();
    await wd.tick();
    r.clock.advance(STALL);
    await wd.tick();
    const t1 = r.clock.now();
    r.reader.tickets[0] = { ...a, latestReport: { state: "progress", text: "working", receivedAt: t1 } };
    await wd.tick();
    r.clock.advance(STALL);
    await wd.tick();
    r.reader.tickets[0] = { ...a, assignments: 2 };
    await wd.tick();
    r.clock.advance(STALL);
    await wd.tick();
    const ids = r.rx.accepted.map((t) => t.triggerId);
    assert.deepEqual(ids, ["stalled:A:1:none", `stalled:A:1:r${t1}`, "stalled:A:2:none"]);
    assert.equal(new Set(ids).size, 3);
    assert.equal(noticeFields(r.rx.accepted[1]!.text).last_report, "progress: working");
  });

  it("T4 quiet Reports and unwatched stages never raise; idle and progress restart the clock", async () => {
    const r = rig();
    const old = r.clock.now() - 3 * HOUR;
    addTicket(r, ticket("B", { latestReport: { state: "blocked", text: "x", receivedAt: old } }));
    addTicket(r, ticket("F", { latestReport: { state: "failed", text: "x", receivedAt: old } }));
    for (const stage of ["completed", "dropped", "stopped", "attention"]) addTicket(r, ticket(stage, { stage }));
    const { wd } = await r.start();
    for (let i = 0; i < 3; i++) {
      await wd.tick();
      r.clock.advance(STALL);
    }
    await wd.tick();
    assert.equal(r.rx.accepted.length, 0);

    for (const state of ["idle", "progress"]) {
      const s = rig();
      const x = addTicket(s, ticket("X"));
      const run = await s.start();
      await run.wd.tick();
      s.clock.advance(STALL - 10 * MIN);
      const at = s.clock.now();
      s.reader.tickets[0] = { ...x, latestReport: { state, text: state, receivedAt: at } };
      s.clock.advance(10 * MIN);
      await run.wd.tick();
      assert.equal(s.rx.accepted.length, 0, state);
      s.clock.advance(STALL - 10 * MIN);
      await run.wd.tick();
      assert.deepEqual(s.rx.accepted.map((t) => t.triggerId), [`stalled:X:1:r${at}`], state);
    }
  });

  it("T5 nothing is older than the Watchdog's start; first sighting is the base", async () => {
    const r = rig();
    addTicket(r, ticket("A", { latestReport: { state: "progress", text: "p", receivedAt: r.clock.now() - 3 * HOUR } }));
    const { wd } = await r.start();
    await wd.tick();
    assert.equal(r.rx.accepted.length, 0);
    for (let i = 1; i <= 5; i++) {
      r.clock.advance(MIN);
      await wd.tick();
    }
    addTicket(r, ticket("Z"));
    await wd.tick(); // tick 5's time: first sighting of Z
    const seenAt = r.clock.now();
    r.clock.advance(STALL - 5 * MIN - 1);
    await wd.tick();
    assert.equal(r.rx.accepted.length, 0);
    r.clock.advance(1);
    await wd.tick();
    assert.deepEqual(r.rx.accepted.map((t) => t.triggerId), [`stalled:A:1:r${r.reader.tickets[0]!.latestReport!.receivedAt}`]);
    r.clock.advance(seenAt + STALL - r.clock.now() - 1);
    await wd.tick();
    assert.equal(r.rx.accepted.length, 1);
    r.clock.advance(1);
    await wd.tick();
    assert.equal(r.rx.accepted.at(-1)!.triggerId, "stalled:Z:1:none");
  });

  it("T6 a Ticket whose own job runs is waiting, not stalled; its job's end is when the clock starts again", async () => {
    const r = rig();
    const a = addTicket(r, ticket("A"));
    const { wd } = await r.start();
    await wd.tick();
    r.reader.tickets[0] = { ...a, runningJob: { id: "j1", startedAtMs: r.clock.now() } };
    for (let i = 0; i < 3; i++) {
      r.clock.advance(STALL);
      await wd.tick();
    }
    assert.deepEqual(r.rx.accepted.map((t) => t.triggerId), [], "the core posts the heartbeat for a running job; the Watchdog stays quiet");

    // The job ended with no Report since: the silence is the Executor's again, and the epilogue is a fresh clock.
    r.reader.tickets[0] = { ...a };
    await wd.tick();
    r.clock.advance(STALL - 1);
    await wd.tick();
    assert.equal(r.rx.accepted.length, 0);
    r.clock.advance(1);
    await wd.tick();
    assert.deepEqual(r.rx.accepted.map((t) => t.triggerId), ["stalled:A:1:none"]);
  });

  it("T8 a command longer than the threshold is not a stall the moment it ends", async () => {
    const r = rig();
    const a = addTicket(r, ticket("A"));
    const { wd } = await r.start();
    // A progress Report arrived, and then the Executor started a command of its own that outlasts the stall threshold.
    const reportedAt = r.clock.now();
    const reported = { ...a, latestReport: { state: "progress", text: "running the suite", receivedAt: reportedAt } };
    r.reader.tickets[0] = reported;
    await wd.tick();
    r.reader.tickets[0] = { ...reported, runningJob: { id: "j1", startedAtMs: r.clock.now() } };
    r.clock.advance(STALL * 2);
    await wd.tick();
    assert.equal(r.rx.accepted.length, 0, "a Ticket waiting on its own job is alive");

    // The command ended and the next run is working, with the old progress Report still the newest one on record. Its
    // silence starts at the job's end, so an hour of command is not an hour of silence.
    const endedAt = r.clock.now();
    r.reader.tickets[0] = { ...reported, lastJobEndedAtMs: endedAt };
    await wd.tick();
    assert.equal(r.rx.accepted.length, 0, "the job's end is the newest thing the Watchdog knows, so nothing has gone quiet yet");
    r.clock.advance(STALL - 1);
    await wd.tick();
    assert.equal(r.rx.accepted.length, 0);
    r.clock.advance(1);
    await wd.tick();
    assert.deepEqual(r.rx.accepted.map((t) => t.triggerId), [`stalled:A:1:r${reportedAt}:j${endedAt}`], "a real silence after the job still fires, with the interval's own identity");
  });

  it("T7 a stall after a wait is a new notice, not a repeat of the one already received", async () => {
    const r = rig();
    const a = addTicket(r, ticket("A"));
    const { wd } = await r.start();
    await wd.tick();
    r.clock.advance(STALL);
    await wd.tick();
    assert.deepEqual(r.rx.accepted.map((t) => t.triggerId), ["stalled:A:1:none"], "the first stall is noticed");

    // The Ticket waits on its own command, then the command ends: the silence starts over, and Main owes a second word
    // on the second stall. An identity built only from the Assignment and the Report would repeat the first notice's, and
    // the core drops a repeated Trigger id as a duplicate, so the second stall would go unannounced.
    r.reader.tickets[0] = { ...a, runningJob: { id: "j1", startedAtMs: r.clock.now() } };
    r.clock.advance(MIN);
    await wd.tick();
    const endedAt = r.clock.now();
    r.reader.tickets[0] = { ...a, lastJobEndedAtMs: endedAt };
    for (let i = 0; i < 3; i++) {
      r.clock.advance(STALL);
      await wd.tick();
    }
    const ids = r.rx.accepted.map((t) => t.triggerId);
    assert.equal(r.rx.accepted.length, 2, `one notice per silence interval, got ${JSON.stringify(ids)}`);
    assert.notEqual(ids[1], ids[0], "the second stall carries an identity of its own");
    assert.equal(r.rx.duplicates.length, 0, "nothing the Watchdog raised was dropped as a duplicate");
  });
});
