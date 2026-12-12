import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { HealthEntry, TicketSnapshot } from "@pivot/extension-api";
import { DEFAULT_WATCHDOG_CONFIG, detectConnection, detectSilentTickets, detectStalled, resolveConfig, triggerOf } from "../src/index.ts";
import { HOUR, ticket } from "./helpers.ts";

const NOW = 1_800_000_000_000;
const tickets: TicketSnapshot[] = [
  ticket("A"),
  ticket("B", { latestReport: { state: "progress", text: "p", receivedAt: NOW - HOUR } }),
];
const firstSeen = new Map([["A:1", NOW - HOUR]]);
const board: HealthEntry[] = [{ key: "discord/connection", status: "down", detail: "x", updatedAt: NOW - HOUR }];
// Ticket A opened an hour ago and its Thread heard nothing; B is the same, but its Start Thread got a message.
const silent: TicketSnapshot[] = [ticket("A", { startedAt: NOW - HOUR }), ticket("B2", { startedAt: NOW - HOUR })];
const timing = { now: NOW, startedAt: NOW - 2 * HOUR };
const threadHeard = (t: TicketSnapshot): boolean => t.ticketId !== "A";

function all() {
  return [
    ...detectConnection(board, { ...timing, ...DEFAULT_WATCHDOG_CONFIG, notifyThread: "discord:chan" }),
    ...detectStalled(tickets, { ...timing, ...DEFAULT_WATCHDOG_CONFIG, firstSeen }),
    ...detectSilentTickets(silent, { ...timing, ...DEFAULT_WATCHDOG_CONFIG, threadHeard }),
  ];
}

describe("detectors and notices", () => {
  it("an old interim report is not a stall while the Executor has a model or tool call in flight", () => {
    const active = { ...tickets[1]!, executorRunning: true };
    const ctx = { ...timing, ...DEFAULT_WATCHDOG_CONFIG, firstSeen };
    assert.deepEqual(detectStalled([active], ctx), []);
    assert.equal(detectStalled([{ ...active, executorRunning: false }], ctx).length, 1, "the inactive run is still detected without a new report");
  });
  it("T13 detectors are pure", () => {
    const before = structuredClone({ tickets, silent, board, firstSeen: [...firstSeen] });
    const one = all();
    const two = all();
    assert.deepEqual(one, two);
    assert.equal(one.length, 4);
    assert.deepEqual(structuredClone({ tickets, silent, board, firstSeen: [...firstSeen] }), before);
  });

  it("T14 config validation and defaults", () => {
    assert.deepEqual(resolveConfig({ entry: "x" }), { ...DEFAULT_WATCHDOG_CONFIG, timeZone: "UTC", entry: "x" });
    assert.equal(resolveConfig({ entry: "x", timeZone: "Asia/Seoul" }).timeZone, "Asia/Seoul");
    assert.equal("entry" in DEFAULT_WATCHDOG_CONFIG, false, "entry is a host value with no default");
    assert.throws(() => resolveConfig(), TypeError);
    assert.equal(DEFAULT_WATCHDOG_CONFIG.tickMs, 60_000);
    assert.equal(DEFAULT_WATCHDOG_CONFIG.maxNoticesPerTick, 5);
    assert.equal(DEFAULT_WATCHDOG_CONFIG.stalledAfterMs, 1_800_000);
    assert.equal(DEFAULT_WATCHDOG_CONFIG.connectionDownMs, 120_000);
    assert.equal(DEFAULT_WATCHDOG_CONFIG.silentThreadMs, 900_000);
    assert.deepEqual(DEFAULT_WATCHDOG_CONFIG.watchStages, ["open"]);
    assert.deepEqual(DEFAULT_WATCHDOG_CONFIG.quietReportStates, ["blocked", "failed"]);
    assert.deepEqual(DEFAULT_WATCHDOG_CONFIG.healthKeySuffixes, ["/connection"]);
    assert.equal(DEFAULT_WATCHDOG_CONFIG.notifyThread, undefined);
    for (const field of ["tickMs", "maxNoticesPerTick", "stalledAfterMs", "connectionDownMs", "silentThreadMs"]) {
      for (const bad of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
        assert.throws(() => resolveConfig({ entry: "x", [field]: bad }), TypeError, `${field}=${bad}`);
      }
    }
    assert.throws(() => resolveConfig({ entry: "" }), TypeError);
  });

  it("T15 every Trigger passes the core's validation rules", () => {
    const findings = all();
    assert.deepEqual(new Set(findings.map((f) => f.kind)), new Set(["connection", "stalled-ticket", "ticket-silent"]));
    for (const f of findings) {
      const t = triggerOf(f, { entry: "main", now: NOW });
      for (const s of [t.source.entry, t.triggerId, t.author.id, t.text]) {
        assert.equal(typeof s, "string");
        assert.ok(s.length > 0);
      }
      assert.ok(!t.source.entry.includes(":"));
      assert.ok(t.threadKeys.length > 0 && t.threadKeys.every((k) => typeof k === "string" && k.length > 0));
      assert.equal(typeof t.addressed, "boolean");
      assert.ok(Number.isFinite(t.receivedAt));
      assert.deepEqual(JSON.parse(JSON.stringify(t.raw)), t.raw);
    }
  });
});
