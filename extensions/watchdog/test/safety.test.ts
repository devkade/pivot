import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { addTicket, MIN, rig, STALL, ticket } from "./helpers.ts";

describe("raising rules", () => {
  it("T8 never raises on an unknown Thread, retries once it is known", async () => {
    const r = rig();
    // Pushed directly: this Ticket's Thread is not known at all, which is what the case is about.
    r.reader.tickets.push(ticket("A"));
    const { wd } = await r.start();
    await wd.tick();
    r.clock.advance(STALL);
    await wd.tick();
    assert.equal(r.receiveCalls(), 0);
    assert.ok(r.events.some((e) => e.type === "skipped-unknown-thread" && e.id === "stalled:A:1:none"));
    assert.ok(!r.events.some((e) => e.type === "raised"));
    // Known now, and it has a message in it: an empty Thread would also raise the silent-Ticket finding, which this case
    // is not about.
    r.reader.threads.add("discord:t-A");
    r.reader.lastPost.set("discord:t-A", { order: "1", postedAt: r.clock.now() });
    await wd.tick();
    assert.deepEqual(r.rx.accepted.map((t) => t.triggerId), ["stalled:A:1:none"]);
  });

  it("T9 a rejected receive or a failed read marks nothing", async () => {
    const r = rig();
    addTicket(r, ticket("A"));
    const { wd } = await r.start();
    await wd.tick();
    r.clock.advance(STALL);
    r.rx.failNext(Object.assign(new Error("unavailable"), { code: "unavailable" }));
    await wd.tick();
    assert.equal(r.rx.accepted.length, 0);
    assert.ok(r.events.some((e) => e.type === "receive-failed" && e.phase === "before-accept"));
    await wd.tick();
    assert.equal(r.rx.accepted.length, 1);

    addTicket(r, ticket("B"));
    await wd.tick();
    r.clock.advance(STALL);
    r.reader.failNext("health");
    const calls = r.receiveCalls();
    const summary = await wd.tick();
    assert.equal(summary.status, "read-failed");
    assert.equal(r.receiveCalls(), calls);
    assert.ok(r.events.some((e) => e.type === "read-failed"));
    assert.equal((await wd.tick()).status, "done");
    assert.deepEqual(r.rx.accepted.map((t) => t.triggerId), ["stalled:A:1:none", "stalled:B:1:none"]);
  });

  it("T10 at most maxNoticesPerTick per tick, in id order", async () => {
    const r = rig();
    for (let i = 7; i >= 0; i--) addTicket(r, ticket(`T${i}`));
    const { wd } = await r.start({ maxNoticesPerTick: 5 });
    await wd.tick();
    r.clock.advance(STALL);
    await wd.tick();
    assert.deepEqual(r.rx.accepted.map((t) => t.triggerId), [0, 1, 2, 3, 4].map((i) => `stalled:T${i}:1:none`));
    r.clock.advance(MIN);
    await wd.tick();
    await wd.tick();
    assert.deepEqual(r.rx.accepted.map((t) => t.triggerId), [0, 1, 2, 3, 4, 5, 6, 7].map((i) => `stalled:T${i}:1:none`));
    assert.equal(r.rx.duplicates.length, 0);
  });

  it("floors a fractional notice budget passed to the constructor", async () => {
    const r = rig();
    addTicket(r, ticket("A"));
    addTicket(r, ticket("B"));
    const { wd } = await r.start({ maxNoticesPerTick: 1.5 });
    await wd.tick();
    r.clock.advance(STALL);
    assert.deepEqual((await wd.tick()).raised, ["stalled:A:1:none"]);
    assert.deepEqual((await wd.tick()).raised, ["stalled:B:1:none"]);
  });

  it("T17 unknown-Thread candidates do not take the notice budget and show in health", async () => {
    const r = rig();
    for (let i = 0; i < 5; i++) r.reader.tickets.push(ticket(`A${i}`));
    addTicket(r, ticket("Z"));
    const { wd } = await r.start({ maxNoticesPerTick: 5 });
    await wd.tick();
    assert.deepEqual(wd.health().map((e) => e.status), ["ok"]);
    r.clock.advance(STALL);
    await wd.tick();
    assert.deepEqual(r.rx.accepted.map((t) => t.triggerId), ["stalled:Z:1:none"]);
    assert.equal(r.events.filter((e) => e.type === "skipped-unknown-thread").length, 5);
    assert.deepEqual(wd.health().map((e) => e.status), ["degraded"]);
    for (let i = 0; i < 5; i++) {
      const key = `discord:t-A${i}`;
      r.reader.threads.add(key);
      r.reader.lastPost.set(key, { order: "1", postedAt: r.clock.now() });
    }
    await wd.tick();
    assert.equal(r.rx.accepted.length, 6);
    assert.deepEqual(wd.health().map((e) => e.status), ["ok"]);
  });

  it("T16 hooks run around receive; a throwing hook marks by whether receive accepted", async () => {
    const r = rig();
    addTicket(r, ticket("A"));
    addTicket(r, ticket("B"));
    const log: string[] = [];
    let failBefore = "A";
    let failAfter = "B";
    const { wd } = await r.start({}, {
      beforeRaise(f) {
        log.push(`before ${f.ticketId} accepted=${r.rx.accepted.length}`);
        if (f.ticketId === failBefore) {
          failBefore = "";
          throw new Error("before hook");
        }
      },
      afterRaise(f) {
        log.push(`after ${f.ticketId} accepted=${r.rx.accepted.length}`);
        if (f.ticketId === failAfter) {
          failAfter = "";
          throw new Error("after hook");
        }
      },
    });
    await wd.tick();
    r.clock.advance(STALL);
    await wd.tick();
    assert.deepEqual(log, ["before A accepted=0", "before B accepted=0", "after B accepted=1"]);
    assert.deepEqual(r.rx.accepted.map((t) => t.triggerId), ["stalled:B:1:none"]);
    assert.ok(r.events.some((e) => e.type === "receive-failed" && e.phase === "after-accept" && e.id === "stalled:B:1:none"));
    const calls = r.receiveCalls();
    await wd.tick();
    // A was left unmarked and is raised now; B was marked and is not re-sent.
    assert.equal(r.receiveCalls(), calls + 1);
    assert.deepEqual(r.rx.accepted.map((t) => t.triggerId), ["stalled:B:1:none", "stalled:A:1:none"]);
    assert.equal(r.rx.duplicates.length, 0);
  });
});
