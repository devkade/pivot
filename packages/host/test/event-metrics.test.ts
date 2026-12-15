import assert from "node:assert/strict";
import { test } from "node:test";
import { InMemoryTelemetryContext } from "@earendil-works/pi-telemetry";
import type { PivotEvent } from "@pivot/core";
import { entryId, threadKey } from "@pivot/extension-api";
import { EVENTS_COUNTER, eventCounter } from "../src/event-metrics.ts";

const source = { entry: entryId("discord") };
const thread = threadKey("discord:c/1");

test("each lifecycle event adds one to pivot.events, by kind and outcome, with no ids or text", () => {
  const telemetry = new InMemoryTelemetryContext();
  const count = eventCounter(telemetry.metrics);
  const events: PivotEvent[] = [
    { kind: "trigger-received", source, triggerId: "t1", addressed: true, duplicate: false },
    { kind: "trigger-received", source, triggerId: "t1", addressed: true, duplicate: true },
    { kind: "disposition", source, triggerId: "t1", outcome: "main-session", ticketIds: [] },
    { kind: "ticket-opened", ticketId: "k1", number: 1, startThread: thread },
    { kind: "receipt", messageId: "m1", threadKey: thread, result: "failed", attempts: 8, error: "boom", final: true },
    { kind: "receipt", messageId: "m2", threadKey: thread, result: "sent", attempts: 1 },
    { kind: "ticket-unanswered", ticketId: "k1", threadKey: thread },
    { kind: "ticket-finished", ticketId: "k1", outcome: "completed" },
    { kind: "main-loop-steered", tools: ["read_tickets"], rounds: 3 },
    { kind: "main-loop-stopped", tools: ["read_tickets"], rounds: 6 },
    { kind: "reply-nudged", threadKeys: ["discord:c/1"] },
    { kind: "answer-not-sent", threadKeys: ["discord:c/1"] },
    { kind: "compaction", conversation: "k1", requestId: "r1", state: "compacted", tokensBefore: 900, tokensAfter: 40 },
    { kind: "trigger-received", source, triggerId: "t2", addressed: false, duplicate: false },
    { kind: "receipt", messageId: "m3", threadKey: thread, result: "failed", attempts: 2, error: "boom" },
    { kind: "compaction", conversation: "main", requestId: "r2", state: "failed", tokensBefore: 900 },
    { kind: "compaction-started", conversation: "executor", conversationId: 41, reason: "threshold", entries: 120 },
    { kind: "provider-limited", provider: "anthropic", reason: "rate-limited", nextTryAt: 1_000 },
    { kind: "provider-failed", provider: "anthropic", reason: "organization" },
    { kind: "provider-recovered", provider: "anthropic" },
  ];
  for (const event of events) count(event);
  const rows = telemetry.getMetrics().filter((row) => row.name === EVENTS_COUNTER);
  assert.deepEqual(
    rows.map((row) => [row.value, row.attributes]),
    [
      [1, { kind: "trigger-received", outcome: "addressed", source: "discord" }],
      [1, { kind: "trigger-received", outcome: "duplicate", source: "discord" }],
      [1, { kind: "disposition", outcome: "main-session", source: "discord" }],
      [1, { kind: "ticket-opened", outcome: "opened" }],
      [1, { kind: "receipt", outcome: "failed-final" }],
      [1, { kind: "receipt", outcome: "sent" }],
      [1, { kind: "ticket-unanswered", outcome: "unanswered" }],
      [1, { kind: "ticket-finished", outcome: "completed" }],
      [1, { kind: "main-loop-steered", outcome: "steered" }],
      [1, { kind: "main-loop-stopped", outcome: "stopped" }],
      [1, { kind: "reply-nudged", outcome: "nudged" }],
      [1, { kind: "answer-not-sent", outcome: "not-sent" }],
      [1, { kind: "compaction", outcome: "compacted", conversation: "executor" }],
      [1, { kind: "trigger-received", outcome: "unaddressed", source: "discord" }],
      [1, { kind: "receipt", outcome: "failed" }],
      [1, { kind: "compaction", outcome: "failed", conversation: "main" }],
      [1, { kind: "compaction-started", outcome: "threshold", conversation: "executor" }],
      [1, { kind: "provider-limited", outcome: "rate-limited" }],
      [1, { kind: "provider-failed", outcome: "organization" }],
      [1, { kind: "provider-recovered", outcome: "recovered" }],
    ],
  );
  const leaked = JSON.stringify(rows.map((row) => row.attributes));
  for (const id of ["t1", "k1", "m1", "m2", "m3", "t2", "r1", "r2", "boom", "c/1", "read_tickets", "anthropic"]) assert.ok(!leaked.includes(id), `no ${id} in a counter label`);
});
