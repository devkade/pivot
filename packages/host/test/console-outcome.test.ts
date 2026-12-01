// What the top of an ended Ticket's view says (#153), from the core's Ticket view and the entries the page holds.

import assert from "node:assert/strict";
import { test } from "node:test";
import { duration, endedSummary, readKey } from "../src/server/static/state/outcome.js";

const STARTED = Date.UTC(2026, 11, 1, 9, 0);
const MINUTE = 60_000;

function view(status: string, extra: Record<string, unknown> = {}) {
  return { ticketId: "T1", status, startedAt: STARTED, updatedAt: STARTED + 50 * MINUTE, assignments: 2, ...extra };
}

test("a span reads in its two largest units", () => {
  assert.equal(duration(30_000), "1분 미만");
  assert.equal(duration(45 * MINUTE), "45분");
  assert.equal(duration(3 * 60 * MINUTE + 12 * MINUTE), "3시간 12분");
  assert.equal(duration(2 * 60 * MINUTE), "2시간");
  assert.equal(duration(2 * 24 * 60 * MINUTE + 4 * 60 * MINUTE + 5 * MINUTE), "2일 4시간");
  assert.equal(duration(Number.NaN), "1분 미만");
});

test("each ended status has its word, and only Completed and Dropped resume; a Ticket in flight has no summary", () => {
  const ended = (status: string) => endedSummary(view(status), [], true);
  assert.deepEqual([ended("completed")?.word, ended("dropped")?.word, ended("stopped")?.word], ["Completed", "Dropped", "Stopped"]);
  assert.deepEqual([ended("completed")?.resumes, ended("dropped")?.resumes, ended("stopped")?.resumes], [true, true, false]);
  for (const status of ["working", "attention", "blocked", "idle", "faulted"]) assert.equal(ended(status), undefined, status);
  assert.equal(endedSummary(undefined, [], true), undefined, "no Ticket view yet");
});

test("the outcome's end time gives the elapsed time, its text and evidence come along, and Assignments are counted", () => {
  const summary = endedSummary(view("completed", { outcome: { state: "ready", text: "The build passes.", evidence: "npm test: 128 pass", endedAt: STARTED + 192 * MINUTE } }), [], true);
  assert.equal(summary?.endedAt, STARTED + 192 * MINUTE);
  assert.equal(summary?.ranFor, "3시간 12분");
  assert.equal(summary?.text, "The build passes.");
  assert.equal(summary?.evidence, "npm test: 128 pass");
  assert.equal(summary?.assignments, 2);
});

test("a Stopped Ticket has no outcome and no stored end time, so its last activity stands in", () => {
  const summary = endedSummary(view("stopped"), [], true);
  assert.equal(summary?.endedAt, STARTED + 50 * MINUTE);
  assert.equal(summary?.ranFor, "50분");
  assert.equal(summary?.text, undefined);
  assert.equal(endedSummary(view("stopped", { startedAt: 0 }), [], true)?.ranFor, undefined, "no start record, no span");
});

test("the cost sums the answers that carry usage, skips the rest, and is a lower bound while older entries are not loaded", () => {
  const entries = [
    { kind: "user", text: "go" },
    { kind: "assistant", text: "a", usage: { cost: 0.25 } },
    { kind: "assistant", text: "no usage" },
    { kind: "tool_result", usage: { cost: 9 } },
    { kind: "assistant", text: "b", usage: { cost: 0.5 } },
  ];
  const all = endedSummary(view("completed"), entries, true);
  assert.equal(all?.cost, 0.75);
  assert.equal(all?.partial, false);
  assert.equal(endedSummary(view("completed"), entries, false)?.partial, true);
});

test("a read is good for one status and one last activity: a Ticket that resumed and ended again needs a new read", () => {
  const first = view("completed");
  assert.equal(readKey(first), readKey({ ...first, outcome: { state: "ready", text: "x", endedAt: 1 } }), "the rest of the view does not matter");
  assert.notEqual(readKey(first), readKey(view("working")), "a resume");
  assert.notEqual(readKey(first), readKey(view("completed", { updatedAt: STARTED + 90 * MINUTE })), "ended again");
  assert.equal(readKey(undefined), undefined);
});
