import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { HealthEntry, ReceiptSnapshot, TicketSnapshot } from "@pivot/extension-api";
import {
  ACK_MESSAGE_PREFIX,
  DEFAULT_WATCHDOG_CONFIG,
  detectConnection,
  detectPendingReceipts,
  detectStalled,
  resolveConfig,
  triggerOf,
} from "../src/index.ts";
import { HOUR, ticket } from "./helpers.ts";

const NOW = 1_800_000_000_000;
const tickets: TicketSnapshot[] = [
  ticket("A"),
  ticket("B", { latestReport: { state: "progress", text: "p", receivedAt: NOW - HOUR } }),
];
const firstSeen = new Map([["A:1", NOW - HOUR]]);
const board: HealthEntry[] = [{ key: "discord/connection", status: "down", detail: "x", updatedAt: NOW - HOUR }];
const receipts: ReceiptSnapshot[] = [{ messageId: "ack:A", threadKey: "discord:t-A", status: "pending", attempts: 8, updatedAt: NOW - HOUR }];
const timing = { now: NOW, startedAt: NOW - 2 * HOUR };

function all() {
  return [
    ...detectConnection(board, { ...timing, ...DEFAULT_WATCHDOG_CONFIG, notifyThread: "discord:chan" }),
    ...detectStalled(tickets, { ...timing, ...DEFAULT_WATCHDOG_CONFIG, firstSeen }),
    ...detectPendingReceipts(receipts, { ...timing, ...DEFAULT_WATCHDOG_CONFIG, ackPrefix: ACK_MESSAGE_PREFIX }),
  ];
}

describe("detectors and notices", () => {
  it("T13 detectors are pure", () => {
    const before = structuredClone({ tickets, board, receipts, firstSeen: [...firstSeen] });
    const one = all();
    const two = all();
    assert.deepEqual(one, two);
    assert.equal(one.length, 4);
    assert.deepEqual(structuredClone({ tickets, board, receipts, firstSeen: [...firstSeen] }), before);
  });

  it("T14 config validation and defaults", () => {
    assert.deepEqual(resolveConfig({ instance: "x" }), { ...DEFAULT_WATCHDOG_CONFIG, timeZone: "UTC", instance: "x" });
    assert.equal(resolveConfig({ instance: "x", timeZone: "Asia/Seoul" }).timeZone, "Asia/Seoul");
    assert.equal("instance" in DEFAULT_WATCHDOG_CONFIG, false, "instance is a deployment value with no default");
    assert.throws(() => resolveConfig(), TypeError);
    assert.equal(DEFAULT_WATCHDOG_CONFIG.tickMs, 60_000);
    assert.equal(DEFAULT_WATCHDOG_CONFIG.maxNoticesPerTick, 5);
    assert.equal(DEFAULT_WATCHDOG_CONFIG.stalledAfterMs, 1_800_000);
    assert.equal(DEFAULT_WATCHDOG_CONFIG.connectionDownMs, 120_000);
    assert.equal(DEFAULT_WATCHDOG_CONFIG.receiptPendingMs, 900_000);
    assert.deepEqual(DEFAULT_WATCHDOG_CONFIG.watchStages, ["open"]);
    assert.deepEqual(DEFAULT_WATCHDOG_CONFIG.quietReportStates, ["blocked", "failed"]);
    assert.deepEqual(DEFAULT_WATCHDOG_CONFIG.healthKeySuffixes, ["/connection"]);
    assert.equal(DEFAULT_WATCHDOG_CONFIG.notifyThread, undefined);
    for (const field of ["tickMs", "maxNoticesPerTick", "stalledAfterMs", "connectionDownMs", "receiptPendingMs"]) {
      for (const bad of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
        assert.throws(() => resolveConfig({ instance: "x", [field]: bad }), TypeError, `${field}=${bad}`);
      }
    }
    assert.throws(() => resolveConfig({ instance: "" }), TypeError);
    assert.throws(() => resolveConfig({ instance: "a:b" }), TypeError);
  });

  it("T15 every Trigger passes the core's validation rules", () => {
    const findings = all();
    assert.deepEqual(new Set(findings.map((f) => f.kind)), new Set(["connection", "stalled-ticket", "receipt-pending"]));
    for (const f of findings) {
      const t = triggerOf(f, { instance: "main", now: NOW });
      for (const s of [t.source.extension, t.source.instance, t.triggerId, t.author.id, t.text]) {
        assert.equal(typeof s, "string");
        assert.ok(s.length > 0);
      }
      assert.ok(!t.source.extension.includes(":") && !t.source.instance.includes(":"));
      assert.ok(t.threadKeys.length > 0 && t.threadKeys.every((k) => typeof k === "string" && k.length > 0));
      assert.equal(typeof t.addressed, "boolean");
      assert.ok(Number.isFinite(t.receivedAt));
      assert.deepEqual(JSON.parse(JSON.stringify(t.raw)), t.raw);
    }
  });
});
