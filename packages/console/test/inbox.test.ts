// The Inbox's lists, with no DOM: one row per Ticket in the section its strongest reason names, the handled Reports
// kept newest first, and the questions a person set aside. What the pane draws is exactly what these return.

import assert from "node:assert/strict";
import { test } from "node:test";
import { inboxGroups, inboxMainQuestions, inboxRows, inboxSections, isResult, reportEntryOf, reportTitle, sameReport, sameReportEntry } from "../src/state/inbox.ts";
import type { Entry, InboxMark, InboxMarks, Ticket } from "../src/state/types.ts";

const AT = 1_790_000_000_000;

const ticket = (over: Partial<Ticket> & Pick<Ticket, "ticketId">): Ticket => ({ status: "working", updatedAt: AT, ...over });
const report = (state: string, text: string, receivedAt: number, seq?: number) => ({ state, text, receivedAt, ...(seq === undefined ? {} : { seq }) });
const marks = (entries: Readonly<Record<string, Partial<InboxMark>>>): InboxMarks => ({
  marks: Object.fromEntries(Object.entries(entries).map(([id, mark]) => [id, { seen: null, handled: null, aside: [], ...mark }])),
  asOf: AT,
});

test("only final Reports enter Inbox groups and unread counts; interim questions stay actionable", () => {
  for (const state of ["progress", "idle", "blocked", "attention", "future-interim"]) {
    const interim = ticket({ ticketId: state, latestReport: report(state, "interim body", AT, 3) });
    assert.deepEqual(inboxGroups([interim], marks({})).report, [], state);
    for (const blocking of [false, true]) {
      const question = { id: "q1", text: "Which route?", askedAt: AT, reportSeq: 3, blocking };
      const asking = { ...interim, questions: [question] };
      const groups = inboxGroups([asking], marks({}));
      assert.deepEqual(groups.attention[0]?.questions.map((row) => row.question), [question]);
      assert.equal(groups.attention[0]?.report, undefined, `${state} body is not beside the question`);
      assert.equal(groups.attention[0]?.unread, 0);
      const aside = inboxGroups([asking], marks({ [state]: { aside: ["q1"] } }));
      assert.equal(aside.aside[0]?.questions[0]?.question.id, "q1");
      assert.deepEqual(aside.report, [], "setting aside a question does not expose the interim body");
    }
    const oldMark = marks({ [state]: { handled: { seq: 3, receivedAt: AT, state, text: "old interim", at: AT + 1, how: "read" } } });
    assert.deepEqual(inboxGroups([interim], oldMark).handled, [], "legacy interim marks stay out too");
  }
  for (const state of ["ready", "failed", "dropped"]) {
    const final = ticket({ ticketId: state, latestReport: report(state, "final body", AT, 4) });
    assert.equal(inboxGroups([final], marks({})).report[0]?.unread, 1);
  }
});

test("every heartbeat is history only: no Inbox group, unread count or report beside a question", () => {
  const kickoff = { ...report("progress", "starting work", AT, 1), heartbeat: true };
  const start = ticket({ ticketId: "start", latestReport: kickoff });
  assert.deepEqual(inboxSections([start], marks({})).report, []);
  assert.deepEqual(inboxGroups([start], marks({})).report, []);
  const waiting = { ...start, questions: [{ id: "q1", text: "older question", askedAt: AT - 1 }] };
  const group = inboxGroups([waiting], marks({})).attention[0]!;
  assert.equal(group.report, undefined);
  assert.equal(group.unread, 0);
  assert.equal(group.attention, 1);
  const later = { ...start, latestReport: { ...report("progress", "later heartbeat", AT + 1, 2), heartbeat: true } };
  assert.equal(inboxGroups([later], marks({})).report.length, 0);
  const note = { ...start, latestReport: report("progress", "Note: finding and consequence", AT + 2, 3) };
  assert.equal(inboxGroups([note], marks({})).report.length, 0);
  const read = marks({ start: { handled: { seq: 3, receivedAt: AT + 2, state: "progress", text: note.latestReport.text, at: AT + 3, how: "read" } } });
  assert.equal(inboxSections([note], read).handled.length, 0, "old progress marks do not resurrect notes");
  assert.equal(inboxGroups([{ ...start, latestReport: report("progress", "legacy progress", AT, 1) }], marks({})).report.length, 0, "legacy progress is Main-only too");
});

test("a progress question keeps its decision entry without an interim Report body", () => {
  const asking = ticket({ ticketId: "asking", status: "attention", latestReport: report("progress", "Choose while I work", AT, 3), questions: [{ id: "q1", text: "Choose", askedAt: AT, reportSeq: 3 }] });
  const group = inboxGroups([asking], marks({})).attention[0]!;
  assert.equal(group.questions.length, 1);
  assert.equal(group.report, undefined);
  assert.equal(group.unread, 0);
  const later = { ...asking, latestReport: report("progress", "Still working", AT + 1, 4) };
  assert.equal(inboxGroups([later], marks({})).attention[0]?.report, undefined, "an older question does not turn an ordinary note into an arrival");
});

test("Ticket groups keep every question and the latest Report under one short-title/alias header", () => {
  const tickets = [
    ticket({ ticketId: "canonical-a", displayId: "T-11", title: "Main 알림 사이드바 표시", questions: [
      { id: "plain", text: "plain question", askedAt: AT - 4000 },
      { id: "blocking", text: "blocked question", blocking: true, askedAt: AT - 2000 },
      { id: "later", text: "later question", askedAt: AT - 1000 },
    ], latestReport: report("blocked", "long report prose", AT, 3) }),
    ticket({ ticketId: "canonical-b", displayId: "T-12", title: "footer 복원", latestReport: report("ready", "done", AT + 1, 1) }),
  ];
  const grouped = inboxGroups(tickets, marks({ "canonical-a": { aside: ["later"] } }));
  assert.equal(grouped.attention.length, 1);
  const group = grouped.attention[0]!;
  assert.deepEqual([group.ticketId, group.displayId, group.title, group.attention, group.unread], ["canonical-a", "T-11", "Main 알림 사이드바 표시", 2, 0]);
  assert.deepEqual(group.questions.map((row) => row.question.id), ["blocking", "plain"]);
  assert.equal(group.report, undefined, "the interim body is Main-only, the questions stay here");
  assert.deepEqual(grouped.report.map((row) => row.ticketId), ["canonical-b"]);
  assert.deepEqual(grouped.aside[0]?.questions.map((row) => row.question.id), ["later"]);
  assert.equal(inboxGroups(tickets, marks({ "canonical-a": { seen: { seq: 3, receivedAt: AT } } })).attention[0]?.unread, 0);
  const handled = inboxGroups(tickets, marks({ "canonical-a": { handled: { seq: 3, receivedAt: AT, at: AT + 1, state: "blocked", text: "long report prose", how: "read" } } }));
  assert.equal(handled.attention[0]?.report, undefined, "handling removes the report, never the open questions");
  assert.equal(handled.attention[0]?.attention, 3);
  assert.deepEqual(handled.handled, [], "old interim marks do not resurrect a Report");
});

test("sections: a blocking question wins over a plain one and over the Report, so a Ticket is one row", () => {
  const tickets = [
    ticket({
      ticketId: "B",
      status: "blocked",
      questions: [
        { id: "b2", text: "younger blocker", blocking: true, askedAt: AT - 1000 },
        { id: "b1", text: "older blocker", blocking: true, askedAt: AT - 3000 },
        { id: "b3", text: "plain", blocking: false, askedAt: AT - 5000 },
      ],
      latestReport: report("blocked", "stuck", AT),
    }),
    ticket({ ticketId: "A", status: "attention", questions: [{ id: "a1", text: "rebase?", blocking: false, askedAt: AT - 9000 }] }),
    ticket({ ticketId: "R1", latestReport: report("idle", "working", AT - 1000, 4) }),
    ticket({ ticketId: "R2", latestReport: report("ready", "done", AT - 2000) }),
    ticket({ ticketId: "N" }),
  ];
  const sections = inboxSections(tickets, marks({}));
  assert.deepEqual(sections.stop.map((row) => `${row.ticket.ticketId}:${row.question.id}`), ["B:b1"], "the oldest blocking question, once");
  assert.deepEqual(sections.decide.map((row) => `${row.ticket.ticketId}:${row.question.id}`), ["A:a1"]);
  assert.deepEqual(sections.report.map((row) => row.ticket.ticketId), ["R2"], "only the final Report appears; the blocked Ticket keeps its question");
  assert.deepEqual(sections.aside, []);
  assert.deepEqual(sections.handled, []);
  assert.deepEqual(inboxRows(sections).map((row) => row.ticket.ticketId), ["B", "A"], "the rail counts what waits on a person");
});

test("reports: read marks, a handled Report leaving, and a newer one bringing the Ticket back", () => {
  const tickets = [ticket({ ticketId: "T1", latestReport: report("ready", "done", AT, 2) })];
  assert.equal(inboxSections(tickets, marks({})).report[0]?.read, false, "no mark is unread");
  const seen = marks({ T1: { seen: { seq: 2, receivedAt: AT } } });
  assert.equal(inboxSections(tickets, seen).report[0]?.read, true, "the same Report opened is read, and a result one stays listed");
  const handled = marks({ T1: { handled: { seq: 2, receivedAt: AT, state: "ready", text: "done", at: AT + 1, how: "explicit" } } });
  assert.deepEqual(inboxSections(tickets, handled).report, [], "a handled Report leaves the list");
  assert.equal(inboxSections(tickets, handled).handled.length, 1);

  const newer = [ticket({ ticketId: "T1", latestReport: report("ready", "again", AT + 5000, 3) })];
  assert.deepEqual(inboxSections(newer, handled).report.map((row) => row.seq), [3], "a newer Report starts fresh");
  assert.equal(inboxSections(newer, handled).handled[0]?.superseded, true, "and the handled one is history in the other view");
  assert.equal(sameReport({ receivedAt: AT }, { receivedAt: AT }), true, "a record from before the count matches by its time");
  assert.equal(sameReport({ seq: 2, receivedAt: AT }, { seq: 2, receivedAt: AT + 1 }), true, "the count names the Report");
});

test("set aside: the question leaves its section but stays open under 나중에", () => {
  const tickets = [
    ticket({ ticketId: "B", status: "blocked", questions: [{ id: "b1", text: "which?", blocking: true, askedAt: AT - 2000 }] }),
    ticket({ ticketId: "A", status: "attention", questions: [{ id: "a1", text: "later", blocking: false, askedAt: AT - 1000 }] }),
  ];
  const sections = inboxSections(tickets, marks({ B: { aside: ["b1"] }, A: { aside: ["a1"] } }));
  assert.deepEqual(sections.stop, []);
  assert.deepEqual(sections.decide, []);
  assert.deepEqual(sections.aside.map((row) => `${row.ticket.ticketId}:${row.question.id}`), ["B:b1", "A:a1"], "oldest wait first");
  assert.deepEqual(sections.aside[0]?.question, { id: "b1", text: "which?", blocking: true, askedAt: AT - 2000 }, "the question itself is untouched");
});

test("handled: one row per handled Report, newest first, named after its Ticket has moved on", () => {
  const tickets = [ticket({ ticketId: "T1", title: "bench", latestReport: report("idle", "again", AT + 5000, 3) })];
  const sections = inboxSections(
    tickets,
    marks({
      T1: { handled: { seq: 2, receivedAt: AT, state: "ready", text: "done", at: AT + 100, how: "reply" } },
      GONE: { handled: { receivedAt: AT - 10, state: "failed", text: "lost", at: AT - 5, how: "bulk" } },
    }),
  );
  assert.deepEqual(
    sections.handled.map((row) => [row.ticketId, row.title, row.how, row.superseded]),
    [
      ["T1", "bench", "reply", true],
      ["GONE", "Ticket work report", "bulk", false],
    ],
    "newest handling first; a Ticket outside the list still names itself",
  );
  assert.equal(sections.handled[0]?.seq, 2, "a handled Report keeps its place for the click-through");
  assert.equal(sections.handled[1]?.seq, undefined, "a record from before the count has none");
});

test("handled: one sweep time orders by the Report's arrival, newest first (#401)", () => {
  // The deploy sweep handles the backlog in one batch, so every row carries the same `at`; its Report's received time is
  // the only order left.
  const tickets = ["old", "newest", "middle"].map((ticketId) =>
    ticket({ ticketId, latestReport: report("ready", `${ticketId} done`, ticketId === "old" ? AT - 3000 : ticketId === "newest" ? AT - 1000 : AT - 2000) }),
  );
  const sweep = AT + 500;
  const sections = inboxSections(
    tickets,
    marks({
      old: { handled: { receivedAt: AT - 3000, state: "ready", text: "old done", at: sweep, how: "bulk" } },
      newest: { handled: { receivedAt: AT - 1000, state: "ready", text: "newest done", at: sweep, how: "bulk" } },
      middle: { handled: { receivedAt: AT - 2000, state: "ready", text: "middle done", at: sweep, how: "bulk" } },
    }),
  );
  assert.deepEqual(sections.handled.map((row) => row.ticketId), ["newest", "middle", "old"], "the newest Report first, not the id's order");
});

test("only ready, failed and dropped Reports wait for 처리", () => {
  assert.deepEqual(["ready", "failed", "dropped"].map(isResult), [true, true, true]);
  assert.deepEqual(["progress", "idle", "blocked", "faulted"].map(isResult), [false, false, false, false]);
});

test("a report title is the first line of prose, one row long", () => {
  assert.equal(reportTitle("\n\n  벤치 B 62% ·   08:45 종료 예상\nmore"), "벤치 B 62% · 08:45 종료 예상");
  assert.equal(reportTitle(""), "보고서");
  assert.equal(reportTitle("가".repeat(200)).length, 100, "cut to one row, ellipsis included");
  assert.ok(reportTitle("가".repeat(200)).endsWith("\u2026"));
});

test("Main's open questions enter 새 도착 as Question Report arrivals, newest first; closed ones leave and seen ones are read", () => {
  const asked = (id: string, at: number, text: string): Entry => ({ id: `q-${id}`, at, kind: "question", text, question: { event: "asked", id, text, kind: "text", blocking: true, askedAt: at } });
  const closed = (id: string, at: number): Entry => ({ id: `c-${id}`, at, kind: "question", text: "", question: { event: "closed", id, at, by: "answer" } });
  const entries = [asked("m1", AT, "first?"), asked("m2", AT + 1_000, "second?"), closed("m1", AT + 2_000), asked("m3", AT + 3_000, "third?")];
  const rows = inboxMainQuestions(entries, new Set(["m3"]));
  assert.deepEqual(rows.map((row) => [row.id, row.question.id, row.receivedAt, row.read]), [
    ["question:main:m3", "m3", AT + 3_000, true],
    ["question:main:m2", "m2", AT + 1_000, false],
  ], "newest first; the answered question left; the opened id reads");
  assert.equal(rows[0]?.kind, "main-question");
  assert.equal(rows[0]?.question.blocking, true, "the question record keeps what the card draws");
  assert.deepEqual(inboxSections([], marks({}), rows).main.map((row) => row.question.id), ["m3", "m2"]);
  assert.deepEqual(inboxGroups([], marks({}), rows).main.map((row) => row.question.id), ["m3", "m2"]);
  assert.deepEqual(inboxSections([], marks({})).main, [], "no Main entries, no Main arrivals");
  // A closed question stays out even if a caller hands in a stale row.
  const stale = { ...rows[0]!, question: { ...rows[0]!.question, state: "answered" as const } };
  assert.deepEqual(inboxSections([], marks({}), [stale]).main, []);
});

test("report identity: only the place in the Ticket's count names the card", () => {
  const card = (over: Partial<Pick<NonNullable<Entry["report"]>, "ticketId" | "seq">> = {}) => ({ ticketId: "T1", ...over });

  // The place names one report for good: no time or text stands in for it.
  const placed = { ticketId: "T1", receivedAt: AT, seq: 2 };
  assert.equal(sameReportEntry(card({ seq: 2 }), placed), true, "the place names its own card");
  assert.equal(sameReportEntry(card({ seq: 1 }), placed), false, "another place is another report");
  assert.equal(sameReportEntry(card({}), placed), false, "a card without a place waits for the named one");
  assert.equal(sameReportEntry(card({ ticketId: "T2", seq: 2 }), placed), false, "another Ticket's report is not it");

  // A row from before the count names no card: Main opens without focusing one.
  const legacy = { ticketId: "T1", receivedAt: AT };
  assert.equal(sameReportEntry(card({ seq: 2 }), legacy), false, "a later card with a place is not a record from before the count");
  assert.equal(sameReportEntry(card({}), legacy), false, "a card of the same era is not named either");

  const entry = (id: string, seq?: number): Entry => ({ id, at: AT, kind: "report", report: { ticketId: "T1", state: "ready", text: "same", ...(seq === undefined ? {} : { seq }) } });
  assert.equal(reportEntryOf([entry("old", 1), entry("older", 2), entry("other", 1)], placed)?.id, "older", "the card with that place is the one the row names");
  assert.equal(reportEntryOf([entry("old", 1), entry("other")], placed), undefined, "no card with that place leaves the focus waiting");
  assert.equal(reportEntryOf([entry("old", 1), entry("newer", 2)], legacy), undefined, "a row from before the count names no card");
});
