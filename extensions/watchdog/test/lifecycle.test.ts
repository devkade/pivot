import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { WatchdogReader } from "@pivot/extension-api";
import { createWatchdog, type WatchdogEvent } from "../src/index.ts";
import { createDedupingReceive, createFakeReader, createManualClock } from "../src/testing.ts";
import { addTicket, readOnlyContext, rig, STALL, ticket, withTimeout } from "./helpers.ts";

describe("lifecycle", () => {
  it("T11 the timer ticks, stop cancels and waits, start once", async () => {
    const clock = createManualClock(Date.now());
    const reader = createFakeReader();
    const rx = createDedupingReceive();
    const order: string[] = [];
    let onTick: ((e: WatchdogEvent) => void) | undefined;
    const wd = createWatchdog({
      reader,
      clock,
      config: { instance: "main", tickMs: 60_000 },
      onEvent: (e) => {
        order.push(e.type);
        onTick?.(e);
      },
    });
    const handle = (await wd.start(rx.receive, readOnlyContext()))!;
    assert.equal(clock.pending(), 1);

    const firstDone = new Promise<void>((resolve) => (onTick = (e) => e.type === "tick-done" && resolve()));
    clock.advance(60_000);
    await withTimeout(firstDone);

    const gate = reader.gate("health");
    const secondDone = new Promise<void>((resolve) => (onTick = (e) => e.type === "tick-done" && resolve()));
    clock.advance(60_000);
    await withTimeout(gate.entered);
    const busy = await wd.tick();
    assert.equal(busy.status, "busy");
    assert.ok(order.includes("tick-skipped-busy"));

    let stopped = false;
    const stopping = handle.stop().then(() => {
      stopped = true;
      order.push("stopped");
    });
    assert.equal(clock.pending(), 0);
    await Promise.resolve();
    assert.equal(stopped, false);
    gate.release();
    await withTimeout(stopping);
    await withTimeout(secondDone);
    assert.deepEqual(order.slice(-2), ["tick-done", "stopped"]);
    await handle.stop();
    await assert.rejects(wd.start(rx.receive, readOnlyContext()));
  });
});

describe("read-only authority", () => {
  it("T12 only the four reads and receive are ever used", async () => {
    const keys: Record<keyof WatchdogReader, true> = { health: true, openTickets: true, thread: true, receipt: true };
    const r = rig();
    const forbidden: string[] = [];
    addTicket(r, ticket("A"));
    r.reader.threads.add("discord:chan");
    r.reader.board = [{ key: "discord/connection", status: "down", updatedAt: r.clock.now() }];
    r.reader.receipts.set("ack:A", { messageId: "ack:A", threadKey: "discord:t-A", status: "pending", attempts: 3, updatedAt: r.clock.now() });
    let calls = 0;
    const wd = createWatchdog({ reader: r.reader, clock: r.clock, config: { instance: "main", tickMs: 1e15, notifyThread: "discord:chan" } });
    await wd.start(async (t) => {
      calls += 1;
      await r.rx.receive(t);
    }, readOnlyContext((what) => forbidden.push(what)));
    await wd.tick();
    r.clock.advance(STALL);
    await wd.tick();
    assert.deepEqual(forbidden, []);
    assert.equal(calls, 3);
    assert.deepEqual(new Set(r.rx.accepted.map((t) => t.raw.kind)), new Set(["connection", "stalled-ticket", "receipt-pending"]));
    assert.deepEqual(new Set(r.reader.calls), new Set(Object.keys(keys)));
  });
});
