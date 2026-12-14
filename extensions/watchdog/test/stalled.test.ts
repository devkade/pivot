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

  it("T6 the silence counts from the Ticket's newest Executor entry, not from its last Report alone (#710)", async () => {
    const r = rig();
    const seen = r.clock.now();
    const a = addTicket(r, ticket("A", { startedAt: seen }));
    const { wd } = await r.start();
    await wd.tick();
    // The Executor recorded entries 25 minutes in and the Ticket has not been running since: a Ticket working without a
    // Report is not stalled (100 of the snapshot's 128 notices had an entry under 30 minutes old).
    const activity = seen + 25 * MIN;
    r.clock.advance(25 * MIN);
    r.reader.tickets[0] = { ...a, lastActivityAt: activity };
    await wd.tick();
    r.clock.advance(29 * MIN);
    await wd.tick();
    assert.equal(r.rx.accepted.length, 0, "the Ticket worked 29 minutes ago");
    r.clock.advance(MIN);
    await wd.tick();
    assert.deepEqual(r.rx.accepted.map((t) => t.triggerId), [`stalled:A:1:a${activity}`]);
    assert.equal(noticeFields(r.rx.accepted[0]!.text).silent_for_minutes, "30");
  });

  it("T7 one silence is one notice even when the Ticket looks busy for a tick in between (#710)", async () => {
    const r = rig();
    const seen = r.clock.now();
    const a = addTicket(r, ticket("A", { startedAt: seen }));
    const { wd } = await r.start();
    await wd.tick();
    r.clock.advance(STALL);
    await wd.tick();
    assert.equal(r.rx.accepted.length, 1);
    // A run starts and ends between two ticks: the finding is absent for a tick while the silence goes on.
    r.reader.tickets[0] = { ...a, executorRunning: true };
    await wd.tick();
    r.clock.advance(MIN);
    r.reader.tickets[0] = { ...a };
    await wd.tick();
    r.clock.advance(MIN);
    await wd.tick();
    assert.equal(r.receiveCalls(), 1, "the same silence is noticed once, however the run state flickers");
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
});
