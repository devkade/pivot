import assert from "node:assert/strict";
import { test } from "node:test";
import type { UsageCall, UsageFacts } from "@pivot/core";
import { coldCauseOf, formatUsage, isColdWrite, percentile, queueWaitsOf, ticketRows, waitedOnPerson, warmCallsOf, type QueueWait } from "../src/usage.ts";

const call = (over: Partial<UsageCall>): UsageCall => ({ role: "executor", conversationId: 2, ticketId: "t1", model: "p/m", at: 0, durationMs: 1000, input: 10, output: 100, cacheRead: 0, cacheWrite: 0, cost: 0.1, stop: "stop", ...over });

const facts: UsageFacts = {
  calls: [
    call({ at: 1_000, idleGapMs: undefined, cacheWrite: 150_000, cost: 1, responseId: "r1" }),
    call({ at: 10_000, idleGapMs: 6 * 60_000, cacheWrite: 120_000, cost: 2 }),
    call({ at: 20_000, idleGapMs: 1_000, cacheWrite: 200_000, cost: 3 }),
    call({ role: "main", conversationId: 1, ticketId: undefined, at: 30_000, cost: 0.5 }),
  ],
  tools: [
    { role: "executor", ticketId: "t1", tool: "edit", at: 2_000, durationMs: 10, isError: true },
    { role: "executor", ticketId: "t1", tool: "edit", at: 3_000, durationMs: 10, isError: false },
  ],
  tickets: [
    {
      ticketId: "t1",
      slug: "fix-it",
      startedAt: 0,
      firstEndedAt: 600_000,
      endedAt: 600_000,
      final: "ready",
      runs: 1,
      reports: [
        { at: 5_000, state: "progress", blocked: false },
        { at: 100_000, state: "blocked", blocked: true },
        { at: 590_000, state: "ready", blocked: false },
      ],
      deliveries: [400_000],
      untimedDeliveries: 0,
      skills: ["release-tag"],
    },
  ],
  answers: [{ source: "user", receivedAt: 0, enteredAt: 500, firstResponseAt: 3_000, answeredAt: 4_000 }],
};

test("a Ticket's row: wall time, first report and ready, turns, tools, errors, cost, and the time it waited on a person", () => {
  const [row] = ticketRows(facts);
  assert.deepEqual(
    { wall: row?.wallMs, first: row?.firstReportMs, ready: row?.firstReadyMs, turns: row?.turns, tools: row?.tools, errors: row?.toolErrors, cost: row?.cost, blocked: row?.blockedReports, waited: row?.personWaitMs },
    { wall: 600_000, first: 5_000, ready: 590_000, turns: 3, tools: 2, errors: 1, cost: 6, blocked: 1, waited: 300_000 },
  );
});

test("a large cache write is a cold cache; its cause is the idle gap before it", () => {
  assert.deepEqual(facts.calls.map((item) => (isColdWrite(item) ? coldCauseOf(item) : "-")), ["first", "idle", "warm", "-"]);
  assert.equal(percentile([1, 2, 3, 4], 0.5), 2.5);
  assert.equal(percentile([], 0.5), undefined);
});

test("the report prints each section with the Ticket, spend by role, cold-cache cost, answers and tool errors", () => {
  const text = formatUsage({ facts, timings: [{ responseId: "r1", durationMs: 1000, firstChunkMs: 400 }] }, { timeZone: "UTC", since: 0, asOf: 1_000_000 }).join("\n");
  assert.match(text, /fix-it-t1 +ready +10m/);
  assert.match(text, /release-tag/);
  assert.match(text, /total +\$0\.50 +\$6\.00/);
  assert.match(text, /cold-cache rewrites \(cache write >= 100000 tokens\): 3 calls, \$6\.00 of \$6\.50/);
  assert.match(text, /after a gap over 5 min: 1, \$2\.00/);
  assert.match(text, /ttfc n=1 p50 0\.4s/);
  assert.match(text, /first answer \(text, reply or create_ticket\) n=1 p50 4\.0s/);
  assert.match(text, /executor edit +2 calls +1 errors \(50\.0%\)/);
});

test("two blocked Reports before one answer count the wait once; a wait with no answer runs to the end", () => {
  const ticket = facts.tickets[0]!;
  const overlapping = { ...ticket, reports: [{ at: 10, state: "blocked", blocked: true }, { at: 20, state: "blocked", blocked: true }], deliveries: [50], endedAt: 100 };
  assert.equal(waitedOnPerson(overlapping), 40);
  assert.equal(waitedOnPerson({ ...overlapping, deliveries: [] }), 90);
  assert.equal(waitedOnPerson({ ...overlapping, reports: [] }), undefined);
  assert.equal(waitedOnPerson({ ...overlapping, untimedDeliveries: 1 }), undefined, "a hand-over with no time leaves the wait unknown");
});

test("a summary of many samples does not overflow the argument limit", () => {
  const many = Array.from({ length: 150_000 }, (_, index) => call({ at: index, durationMs: index }));
  const text = formatUsage({ facts: { ...facts, calls: many }, timings: [] }, { timeZone: "UTC", since: 0, asOf: 0 }).join("\n");
  assert.match(text, /150000 calls/);
});

test("cache warm spans become calls: role, provider/model, cost and stop, and a row that is not JSON is skipped", () => {
  const warms = warmCallsOf([
    { started_us: 12_000_000, attributes: JSON.stringify({ "pivot.role": "executor", "pivot.ticket": "t1", provider: "anthropic", model: "claude", "cost.total": 0.040028, stop: "stop" }) },
    { started_us: 13_000_000, attributes: "not json" },
    { started_us: 14_000_000, attributes: "{}" },
  ]);
  assert.equal(warms.length, 2);
  assert.deepEqual(warms[0], { at: 12_000, role: "executor", provider: "anthropic", model: "claude", ticketId: "t1", cost: 0.040028, stop: "stop" });
  assert.deepEqual(warms[1], { at: 14_000, role: "executor", provider: "?", model: "?", cost: 0, stop: "?" });
});

test("the report lists cache warming apart, inside the spend totals, beside the idle cold rewrites it exists to remove", () => {
  const warms = [
    { at: 12_000, role: "executor" as const, provider: "p", model: "m", ticketId: "t1", cost: 0.04, stop: "stop" },
    { at: 13_000, role: "executor" as const, provider: "p", model: "m", cost: 0.02, stop: "error" },
  ];
  const text = formatUsage({ facts, timings: [], warms }, { timeZone: "UTC", since: 0, asOf: 1_000_000 }).join("\n");
  assert.match(text, /spend by day \(main \/ executors, cache warming included\)/);
  assert.match(text, /total +\$0\.50 +\$6\.06/, "executor spend includes the $0.06 of cache warming");
  assert.match(text, /cache warming \(one-token replays, from telemetry spans kept by telemetry\.retentionDays\): 2 calls, \$0\.06/);
  assert.match(text, / {2}executor p\/m: 2 calls, \$0\.06/);
  assert.match(text, /against cold-cache rewrites after a gap over 5 min: 1 calls, \$2\.00/);
  // Without warms the section still prints, so a keeper that never fired reads the same way.
  const empty = formatUsage({ facts, timings: [] }, { timeZone: "UTC", since: 0, asOf: 1_000_000 }).join("\n");
  assert.match(empty, /cache warming \(one-token replays, from telemetry spans kept by telemetry\.retentionDays\): 0 calls, \$0\.00/);
  assert.match(empty, /total +\$0\.50 +\$6\.00/);
});

// #701: the queue wait a submission spent between its admission and the entry it was placed as, read from the
// `pivot.submission` records (#724) and printed by kind: the measurement a budget for Main's queue is read from.
test("the queue-wait section prints each kind's placements, how many waited, and the tail of those waits", () => {
  const waits: QueueWait[] = [
    { role: "main", kind: "report", waitMs: 3_400 },
    { role: "main", kind: "report", waitMs: 19_100 },
    { role: "main", kind: "report" },
    { role: "main", kind: "person" },
    { role: "executor", kind: "job", waitMs: 2_100 },
  ];
  const text = formatUsage({ facts, timings: [], waits }, { timeZone: "UTC", since: 0, asOf: 1_000_000 }).join("\n");
  assert.match(text, /queue wait \(admission to placement by kind, from pivot\.submission placed records\):/);
  assert.match(text, / {2}main report +placed +3 queued +2 +p50 \d+\.\ds p90 \d+\.\ds p99 \d+\.\ds max 19\.1s; over 5s 1/);
  assert.match(text, / {2}executor job +placed +1 queued +1 +p50 2\.1s/);
  assert.match(text, / {2}main person +placed +1 queued +0 +none waited/, "a submission placed as it was admitted waited nothing");
  // No records: the section is left out rather than printed empty.
  assert.doesNotMatch(formatUsage({ facts, timings: [] }, { timeZone: "UTC", since: 0, asOf: 1_000_000 }).join("\n"), /queue wait/);
});

test("#758: pair recovered placements with admission times and distinguish missing history", () => {
  const row = (submission: number, stage: string, started_us: number, extra = {}) => ({
    started_us, attributes: JSON.stringify({ stage, conversation: 1, submission, request: `job:j${submission}`, ...extra }),
  });
  const waits = queueWaitsOf([
    row(1, "placed", 9_000_000, { "wait.recovered": true }),
    row(2, "placed", 10_000_000, { "wait.recovered": true }),
    row(1, "queued", 1_000_000),
  ], 1);
  assert.deepEqual(waits, [
    { role: "main", kind: "job", waitMs: 8000 },
    { role: "main", kind: "job", unknown: true },
  ]);
  const render = (rows: QueueWait[]) => formatUsage({ facts, timings: [], waits: rows }, { timeZone: "UTC", since: 0, asOf: 20_000 }).join("\n");
  assert.match(render(waits), /main job +placed +2 queued +2 +p50 8\.0s .*over 5s 1.*unknown 1/);
  assert.match(render(waits.slice(1)), /main job +placed +1 queued +1 +unknown 1/);
  assert.deepEqual(queueWaitsOf([
    row(3, "queued", 1_000_000, { request: "relay:a", trigger: "watchdog:home" }),
    row(3, "placed", 7_000_000, { request: "relay:a" }),
    row(3, "placed", 8_000_000, { request: "relay:b" }),
    row(4, "queued", 1_000_000),
    row(4, "placed", 9_000_000, { "wait.ms": 42 }),
  ], 1), [
    { role: "main", kind: "watchdog", waitMs: 6000 },
    { role: "main", kind: "person" },
    { role: "main", kind: "job", waitMs: 42 },
  ]);
});

test("a queue wait is read from a placement record only, and its kind from the request key and the trigger", () => {
  const rows = [
    { attributes: JSON.stringify({ stage: "placed", conversation: 1, request: "report:t1:2", "wait.ms": 12_000, joined: false }) },
    { attributes: JSON.stringify({ stage: "done", conversation: 1, request: "report:t1:2", answer: 30 }) },
    { attributes: JSON.stringify({ stage: "queued", conversation: 1, request: "report:t1:2" }) },
    { attributes: JSON.stringify({ stage: "placed", conversation: 1, request: "relay:abc", trigger: "watchdog:home", "wait.ms": 30 }) },
    { attributes: JSON.stringify({ stage: "placed", conversation: 1, request: "relay:def", trigger: "user:u1" }) },
    { attributes: JSON.stringify({ stage: "placed", conversation: 7, request: "exec:t1:deliver:job:j1", "wait.ms": 400 }) },
    { attributes: JSON.stringify({ stage: "placed", conversation: 1, request: "job:j9", "wait.ms": 900 }) },
    { attributes: "not json" },
  ];
  assert.deepEqual(queueWaitsOf(rows, 1), [
    { role: "main", kind: "report", waitMs: 12_000 },
    { role: "main", kind: "watchdog", waitMs: 30 },
    { role: "main", kind: "person" },
    { role: "executor", kind: "job", waitMs: 400 },
    { role: "main", kind: "job", waitMs: 900 },
  ]);
});
