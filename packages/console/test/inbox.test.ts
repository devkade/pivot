// The Inbox's lists, with no DOM: each blocking question a person must decide, and each Ticket's newest Report split
// into fresh and read. What the pane draws is exactly what these return.

import assert from "node:assert/strict";
import { test } from "node:test";
import { decisionRows, inboxGroups, reportRows, reportTitle } from "../src/state/inbox.ts";
import type { Ticket } from "../src/state/types.ts";

const AT = 1_790_000_000_000;

const ticket = (over: Partial<Ticket> & Pick<Ticket, "ticketId">): Ticket => ({ status: "working", updatedAt: AT, ...over });
const report = (state: string, text: string, receivedAt: number) => ({ state, text, receivedAt });

test("decisions: only blocking questions of blocked and attention Tickets, blocked first and the longest wait first", () => {
  const tickets = [
    ticket({ ticketId: "W", status: "working", questions: [{ id: "q", text: "ignored: working", blocking: true, askedAt: AT - 5000 }] }),
    ticket({ ticketId: "A-young", status: "attention", questions: [{ id: "a2", text: "young", blocking: true, askedAt: AT - 1000 }] }),
    ticket({ ticketId: "B", status: "blocked", questions: [{ id: "b1", text: "old", blocking: true, askedAt: AT - 4000 }] }),
    ticket({ ticketId: "A-old", status: "attention", questions: [{ id: "a1", text: "older", blocking: true, askedAt: AT - 3000 }] }),
    ticket({ ticketId: "C", status: "blocked", questions: [{ id: "c1", text: "not blocking", blocking: false, askedAt: AT - 9000 }] }),
  ];
  assert.deepEqual(
    decisionRows(tickets).map((row) => `${row.ticket.ticketId}:${row.question.id}`),
    ["B:b1", "A-old:a1", "A-young:a2"],
    "a non-blocking question and a working Ticket are not decisions",
  );
});

test("reports: one row per Ticket that reported, newest first; newer than its read mark is fresh", () => {
  const tickets = [
    ticket({ ticketId: "T1", latestReport: { ...report("progress", "halfway", AT), seq: 4 } }),
    ticket({ ticketId: "T2", latestReport: report("ready", "done", AT - 1000) }),
    ticket({ ticketId: "T3", latestReport: report("blocked", "which?", AT + 1000) }),
    ticket({ ticketId: "T4" }),
  ];
  const read = new Map([
    ["T1", AT],
    ["T2", AT - 1000],
    ["T3", AT],
  ]);
  const rows = reportRows(tickets, read);
  assert.deepEqual(
    rows.map((row) => [row.ticket.ticketId, row.unread]),
    [
      ["T3", true],
      ["T1", false],
      ["T2", false],
    ],
    "a Ticket without a report is not a row; a report at or under its mark is read",
  );

  const untouched = reportRows(tickets, new Map());
  assert.deepEqual(untouched.map((row) => row.unread), [true, true, true], "no mark at all leaves every report fresh");
  assert.equal(reportRows([ticket({ ticketId: "T5", latestReport: report("ready", "", 0) })], new Map())[0]?.unread, false, "a report with no time is not claimed fresh");
  assert.equal(rows.find((row) => row.ticket.ticketId === "T1")?.seq, 4, "the row carries the accepted Report's count");
  assert.equal(rows.find((row) => row.ticket.ticketId === "T2")?.seq, undefined, "a record from before the count carries none");
});

test("groups: decisions beside fresh and read reports, each keeping its order", () => {
  const tickets = [
    ticket({ ticketId: "B", status: "blocked", latestReport: report("blocked", "stuck", AT), questions: [{ id: "q1", text: "which?", blocking: true, askedAt: AT - 2000 }] }),
    ticket({ ticketId: "R1", latestReport: report("progress", "working", AT - 1000) }),
    ticket({ ticketId: "R2", latestReport: report("ready", "done", AT - 2000) }),
  ];
  const groups = inboxGroups(tickets, new Map([["R2", AT - 2000]]));
  assert.deepEqual(groups.decisions.map((row) => row.ticket.ticketId), ["B"], "the decision and the report for one Ticket coexist");
  assert.deepEqual(groups.fresh.map((row) => row.ticket.ticketId), ["B", "R1"], "newest first");
  assert.deepEqual(groups.seen.map((row) => row.ticket.ticketId), ["R2"]);
  assert.deepEqual(inboxGroups([], new Map()), { decisions: [], fresh: [], seen: [] });
});

test("a report title is the first line of prose, one row long", () => {
  assert.equal(reportTitle("\n\n  벤치 B 62% ·   08:45 종료 예상\nmore"), "벤치 B 62% · 08:45 종료 예상");
  assert.equal(reportTitle(""), "보고서");
  assert.equal(reportTitle("가".repeat(200)).length, 100, "cut to one row, ellipsis included");
  assert.ok(reportTitle("가".repeat(200)).endsWith("\u2026"));
});
