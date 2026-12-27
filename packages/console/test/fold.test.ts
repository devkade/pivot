// The fold, as the page's own `state/model.ts` computes it: what a run counts, what a folded line must still say, and
// which level each role is drawn at.
//
// What this cannot show is pixels; `render.test.ts` asserts the DOM shape the CSS then draws.

import assert from "node:assert/strict";
import { test } from "node:test";
import { sortedEntries } from "../src/state/actions/selectors.ts";
import { buildRows, defaultLevel, entry, groupOf, toggleFold, reportBody, reportState, runOf, workedTurn, type Entry, type Row } from "./kit.ts";

/** The rows Main draws: the one view that folds a Ticket's consecutive Reports into a card of their own. */
const mainRows = (entries: readonly Entry[]): readonly Row[] => buildRows(entries, { role: "main", groups: true }).rows;

test("any heartbeat keeps its full text in Main, not a link standing in for the Report", () => {
  const text = `Inspect then verify.\n\n${"Substantive detail stays readable. ".repeat(18)}\n\nFinal line is not truncated.`;
  const start = entry({ id: "heartbeat", kind: "report", text: "relay metadata", report: { state: "progress", text, heartbeat: true, ticketId: "ticket", seq: 7 } });
  const group = groupOf(mainRows([start]));
  const [item] = group.reports;
  assert.equal(item?.kind, "report");
  assert.equal(item?.text, text, "the whole body, not a one-line summary");
  assert.equal(item?.reportHeartbeat, true, "a heartbeat is marked as one");
  assert.equal(item?.reportNote, undefined, "and is not turned into a note");
  assert.equal(group.reportTicketId, "ticket");
  assert.equal(group.reportState, "progress", "an interim group says where the run last stood");
});

test("every ordinary interim Report keeps full text in Main, marked as a note only when the core said so", () => {
  for (const state of ["progress", "idle", "blocked", "attention", "future-interim"]) {
    const text = `${state} full interim body\nNo truncation.`;
    const group = groupOf(mainRows([entry({ id: state, kind: "report", report: { state, text, ticketId: "ticket", seq: 8 } })]));
    assert.equal(group.reports[0]?.text, text, state);
    assert.equal(group.reports[0]?.reportNote, undefined, state);
  }
  // The core stores `note: true` on the news form. Nothing is inferred from a missing heartbeat: an entry written before
  // the core served the mark stays ordinary progress.
  const note = groupOf(mainRows([entry({ id: "note", kind: "report", report: { state: "progress", text: "news", ticketId: "ticket", seq: 9, note: true } })]));
  assert.equal(note.reports[0]?.reportNote, true);
  const old = groupOf(mainRows([entry({ id: "old", kind: "report", report: { state: "progress", text: "news", ticketId: "ticket", seq: 10 } })]));
  assert.equal(old.reports[0]?.reportNote, undefined);
});

test("progress with an Interview keeps its Report link and structured question payload", () => {
  const interview = { messages: [] };
  const reportEntry = { state: "progress", text: "Please decide while I work", ticketId: "ticket", seq: 8, receivedAt: 100, interview };
  const group = groupOf(mainRows([entry({ id: "question", kind: "report", report: reportEntry })]));
  assert.equal(group.reports[0]?.reportSeq, 8);
  assert.equal(group.reports[0]?.reportReceivedAt, 100);
  assert.equal(group.reports[0]?.reportInterview, interview.messages);
});

/** A Report entry as a Ticket's Executor sends one. */
const reportOf = (id: string, ticketId: string, state: string, seq: number) =>
  entry({ id, kind: "report", at: 1_000 + seq, report: { state, text: `${id} body`, ticketId, seq } });

test("A A A is one group, and A B A is three: only the same Ticket's consecutive Reports meet", () => {
  const one = mainRows([reportOf("r1", "A", "progress", 1), reportOf("r2", "A", "progress", 2), reportOf("r3", "A", "ready", 3)]);
  assert.equal(one.length, 1);
  const only = groupOf(one);
  assert.deepEqual(only.reports.map((item) => item.id), ["r1", "r2", "r3"]);
  assert.equal(only.reportState, "ready", "the head says where the run last stood");
  assert.equal(only.reportContinued, undefined, "the Ticket's first run says nothing about continuing");
  assert.equal(only.key, "r1", "the group is keyed by its first entry, so an expansion is remembered by it");

  const crossed = mainRows([reportOf("a1", "A", "progress", 1), reportOf("b1", "B", "progress", 1), reportOf("a2", "A", "progress", 2)]);
  assert.deepEqual(crossed.map((row) => row.kind), ["report-group", "report-group", "report-group"], "an older group is never reopened");
  assert.deepEqual(crossed.map((row) => row.reportTicketId), ["A", "B", "A"]);
  assert.equal(groupOf(crossed, 0).reportContinued, undefined);
  assert.equal(groupOf(crossed, 2).reportContinued, true, "the second A marks the resumption");
});

test("every entry that is not a Report ends the group: a person, Main, a tool, a thought, a system line", () => {
  for (const between of [
    entry({ id: "person", kind: "trigger", text: "do it" }),
    entry({ id: "answer", kind: "assistant", text: "on it" }),
    entry({ id: "tool", kind: "tool_call", tool: "bash", args: "{}", callId: "c1" }),
    entry({ id: "thought", kind: "thinking", text: "hmm" }),
    entry({ id: "system", kind: "system", text: "note" }),
  ]) {
    const rows = mainRows([reportOf("r1", "A", "progress", 1), between, reportOf("r2", "A", "progress", 2)]);
    assert.equal(rows.filter((row) => row.kind === "report-group").length, 2, `${between.kind} splits the run`);
    assert.equal(groupOf(rows, 1).reportContinued, true, `${between.kind}: the run after it is a resumption`);
  }
});

test("ready, failed and dropped close a run: a Report after one is a new group of the same Ticket", () => {
  for (const ended of ["ready", "failed", "dropped"]) {
    const rows = mainRows([reportOf("r1", "A", "progress", 1), reportOf("r2", "A", ended, 2), reportOf("r3", "A", "progress", 3)]);
    assert.equal(rows.length, 2, ended);
    assert.deepEqual(groupOf(rows, 0).reports.map((item) => item.id), ["r1", "r2"]);
    assert.deepEqual(groupOf(rows, 1).reports.map((item) => item.id), ["r3"], `${ended} ended the run before it`);
    assert.equal(groupOf(rows, 1).reportContinued, true);
  }
});

test("a Report from a core with no structured fields keeps its own row and ends any group", () => {
  const old = entry({ id: "old", kind: "report", at: 1, text: "[report ticket T1] state: ready; reply in thread discord:1\nWrite-up: done" });
  const rows = mainRows([reportOf("r1", "A", "progress", 1), old, reportOf("r2", "A", "progress", 2)]);
  assert.deepEqual(rows.map((row) => row.kind), ["report-group", "report", "report-group"]);
  assert.equal(rows[1]?.reportState, "ready", "its state still comes out of Main's own header line");
  assert.match(rows[1]?.reportBody ?? "", /Write-up: done/);
});

test("a Report the core delivered twice is drawn once, wherever the two reads fall", () => {
  const twice = mainRows([reportOf("r1", "A", "progress", 1), reportOf("r1-again", "A", "progress", 1), reportOf("r2", "A", "progress", 2)]);
  assert.deepEqual(groupOf(twice).reports.map((item) => item.id), ["r1", "r2"], "the same place in the count is one Report");
  // A second read after anything else is still the same Report: its place in the count is the whole of its identity, so
  // it cannot be drawn again in a card of its own with a count of one.
  const afterAnswer = mainRows([reportOf("r1", "A", "progress", 1), entry({ id: "answer", at: 1_500, kind: "assistant", text: "on it" }), reportOf("r1-again", "A", "progress", 1)]);
  assert.deepEqual(afterAnswer.flatMap((row) => row.reports?.map((item) => item.id) ?? []), ["r1"], "a read after Main's own answer is not a second card");
  const afterEnd = mainRows([reportOf("r1", "A", "progress", 1), reportOf("r2", "A", "ready", 2), reportOf("r1-again", "A", "progress", 1)]);
  assert.deepEqual(afterEnd.flatMap((row) => row.reports?.map((item) => item.id) ?? []), ["r1", "r2"], "nor is one after the run it ended");
  // A read that is dropped never happened, so it cannot split the run around it: another Ticket's Report between two reads
  // of A's Report leaves A's card open, and the Report after it joins that card instead of starting a resumption.
  const interrupted = mainRows([reportOf("b1", "B", "progress", 1), reportOf("a1", "A", "progress", 1), reportOf("b1-again", "B", "progress", 1), reportOf("a2", "A", "progress", 2)]);
  assert.deepEqual(interrupted.map((row) => row.reportTicketId), ["B", "A"], "one card per Ticket, not a resumption for nothing");
  assert.deepEqual(groupOf(interrupted, 1).reports.map((item) => item.id), ["a1", "a2"], "A's card holds both of its Reports");
  assert.equal(groupOf(interrupted, 1).reportContinued, undefined, "and says nothing about continuing");
  const unnamed = mainRows([reportOf("r1", "A", "progress", 1), entry({ id: "loose", kind: "report", report: { state: "progress", text: "no ticket", seq: 1 } })]);
  assert.deepEqual(unnamed.map((row) => row.kind), ["report-group", "report"], "a Report that names no Ticket cannot join one");
});

test("a Report's own document is one row of that Report, not a card of its run", () => {
  // `report-page.tsx` draws a single Report through the same builder; folding it would hand the page a group with no body.
  const [row] = buildRows([reportOf("r1", "A", "ready", 1)]).rows;
  assert.equal(row?.kind, "report");
  assert.equal(row?.reports, undefined, "grouping is Main's option, off for everything else");
  assert.equal(row?.reportState, "ready");
});

/** One turn: a thought, then three tool calls, the last of which failed. */
const TURN = [
  entry({ id: "1.0", kind: "thinking", text: "Let me check the fold rules again\nand the preview window" }),
  entry({ id: "1.1", kind: "tool_call", tool: "bash", callId: "c1", args: JSON.stringify({ command: "grep -rn fold packages" }) }),
  entry({ id: "2", kind: "tool_result", tool: "bash", callId: "c1", text: "12 matches" }),
  entry({ id: "1.2", kind: "tool_call", tool: "read", callId: "c2", args: JSON.stringify({ path: "/tmp/test-project/x.ts" }) }),
  entry({ id: "3", kind: "tool_result", tool: "read", callId: "c2", text: "const a = 1;" }),
  entry({ id: "1.3", kind: "tool_call", tool: "bash", callId: "c3", args: JSON.stringify({ command: "sqlite3 pivot.sqlite 'select kind'" }) }),
  entry({ id: "4", kind: "tool_result", tool: "bash", callId: "c3", isError: true, text: "Error: no such table: entries\n  at Database.prepare" }),
];

test("one run is one row, and its summary counts every item and names the error", () => {
  const { rows, working } = buildRows(TURN, { role: "main" });
  assert.equal(rows.length, 1);
  const run = runOf(rows);
  assert.equal(run.role, "main");
  assert.deepEqual(
    { steps: run.summary.steps, tools: run.summary.tools, errors: run.summary.errors, thoughts: run.summary.thoughts },
    { steps: 4, tools: 3, errors: 1, thoughts: 1 },
  );
  assert.equal(run.summary.error?.tool, "bash", "the failed tool is named");
  assert.equal(run.summary.error?.line, "Error: no such table: entries", "and its first output line, not a bare count");
  assert.equal(working, false, "every call has its result");
});

test("a run counts the files it edited, the commands it ran and how long it took", () => {
  const run = runOf(buildRows(workedTurn, { role: "main" }).rows);
  assert.equal(run.summary.edits, 2, "two files edited, not two edit calls counted twice over one file");
  assert.equal(run.summary.commands, 2, "bash calls are the commands");
  assert.equal(run.summary.elapsed, 129_000, "from the first step to the last, as the entries are stamped");
});

test("an answer is its own row, never a step the work folds away", () => {
  const rows = buildRows([
    ...workedTurn,
    entry({ id: "answer", at: 131_000, kind: "assistant", text: "The divider no longer takes the rail's presses." }),
  ], { role: "main" }).rows;
  assert.deepEqual(rows.map((row) => row.kind), ["steps", "assistant"], "the work folds; the answer stands beside it");
  assert.equal(rows[1]?.text, "The divider no longer takes the rail's presses.", "with its whole text, not inside a fold");
});

test("a pending edit counts only after its successful result", () => {
  const edit = entry({ id: "pending", kind: "tool_call", tool: "edit", callId: "a", args: '{"path":"a"}' });
  const result = entry({ id: "ok", kind: "tool_result", tool: "edit", callId: "a" });
  assert.equal(runOf(buildRows([edit]).rows).summary.edits, 0);
  assert.equal(runOf(buildRows([edit, result]).rows).summary.edits, 1);
});

test("successful edits count distinct raw paths even when captions coincide, and unknown paths separately", () => {
  const long = "x".repeat(210);
  const args = [{ path: "a b" }, { path: "a  b" }, { filePath: "a b" }, { path: `${long}a` }, { file_path: `${long}b` }];
  const partial = '{"path":"unfinished...';
  const entries = [...args.map((value) => JSON.stringify(value)), "broken", "broken", partial, partial].flatMap((raw, index) => {
    const tool = index === 2 ? "write" : "edit";
    const callId = String(index);
    return [
      entry({ id: `call${index}`, kind: "tool_call", tool, callId, args: raw }),
      entry({ id: `result${index}`, kind: "tool_result", tool, callId }),
    ];
  });
  assert.equal(runOf(buildRows(entries).rows).summary.edits, 8);
});

test("equal-time Reports use Ticket sequence without moving other entries or undated legacy Reports", () => {
  const items = [
    entry({ id: "1", at: 20, kind: "report", report: { ticketId: "A", state: "idle", seq: 2, receivedAt: 20, text: "idle" } }),
    entry({ id: "2", at: 20, kind: "assistant", text: "answer" }),
    entry({ id: "3", at: 20, kind: "report", report: { ticketId: "B", state: "ready", seq: 9, receivedAt: 20, text: "ready" } }),
    entry({ id: "4", at: 20, kind: "report", report: { ticketId: "A", state: "progress", seq: 1, receivedAt: 20, text: "queued" } }),
    entry({ id: "5", at: 10, kind: "report", report: { ticketId: "A", state: "progress", text: "legacy" } }),
  ];
  const entries = new Map(items.map((item) => [item.id, item]));
  const sorted = sortedEntries({ entries, loaded: true, exhausted: true, oldest: undefined, error: undefined });
  assert.deepEqual(sorted.map((item) => item.id), ["5", "4", "2", "3", "1"]);
});

test("an edit that failed changed no file, so it is not counted as one", () => {
  const run = runOf(buildRows([
    entry({ id: "f1", at: 1_000, kind: "tool_call", tool: "edit", callId: "e1", args: JSON.stringify({ path: "/tmp/project/a.ts", oldText: "x", newText: "y" }) }),
    entry({ id: "f2", at: 2_000, kind: "tool_result", tool: "edit", callId: "e1", isError: true, text: "Error: oldText not found" }),
  ], { role: "main" }).rows);
  assert.equal(run.summary.edits, 0, "nothing on disk changed");
  assert.equal(run.summary.errors, 1, "though the failure is still named on the line");
});

test("one file edited through write and again through edit is one file", () => {
  const run = runOf(buildRows([
    entry({ id: "g1", at: 1_000, kind: "tool_call", tool: "write", callId: "w1", args: JSON.stringify({ path: "/tmp/project/a.ts", content: "one" }) }),
    entry({ id: "g2", at: 2_000, kind: "tool_result", tool: "write", callId: "w1", text: "wrote a.ts" }),
    entry({ id: "g3", at: 3_000, kind: "tool_call", tool: "edit", callId: "e1", args: JSON.stringify({ path: "/tmp/project/a.ts", oldText: "one", newText: "two" }) }),
    entry({ id: "g4", at: 4_000, kind: "tool_result", tool: "edit", callId: "e1", text: "edited a.ts" }),
  ], { role: "main" }).rows);
  assert.equal(run.summary.edits, 1, "the path is counted once, whatever touched it");
});

test("an edit whose path cannot be read still counts, so the line never hides work", () => {
  const run = runOf(buildRows([
    entry({ id: "h1", at: 1_000, kind: "tool_call", tool: "edit", callId: "e1", args: "not json at all" }),
    entry({ id: "h2", at: 2_000, kind: "tool_result", tool: "edit", callId: "e1", text: "edited" }),
  ], { role: "main" }).rows);
  assert.equal(run.summary.edits, 1);
});

test("a run that read and thought but changed nothing counts no edit and no command", () => {
  const run = runOf(buildRows(TURN, { role: "main" }).rows);
  assert.equal(run.summary.edits, 0, "no edit call, no edit");
  assert.equal(run.summary.commands, 2, "the two bash calls, one of which failed");
  assert.equal(run.summary.elapsed, 0, "the kit's entries share one timestamp");
});

test("Main and an Executor both start folded, and a run holds every step whatever its level", () => {
  const main = runOf(buildRows(TURN, { role: "main" }).rows);
  const executor = runOf(buildRows(TURN, { role: "executor" }).rows);
  assert.equal(defaultLevel("steps", "main"), "folded");
  assert.equal(defaultLevel("steps", "executor"), "folded");
  // Folding decides how it is drawn, never what the row holds: an Executor's view has every step, in order.
  assert.deepEqual(
    executor.items.map((item) => (item.kind === "thinking" ? "thought" : item.tool)),
    ["thought", "bash", "read", "bash"],
  );
  assert.equal(executor.items.length, main.items.length);
});

test("a run's own role wins over the view's, so the All view folds per entry", () => {
  const tagged = TURN.map((item) => ({ ...item, role: "executor" }));
  const { rows } = buildRows([...tagged, entry({ id: "9", kind: "system", text: "note", role: "main" })], { role: "main" });
  assert.equal(rows[0]?.role, "executor");
  assert.equal(rows[1]?.role, "main");
});

test("two conversations in the All view cannot share a row key, even when their entry ids match", () => {
  const rows = [
    ...buildRows([...TURN].map((item) => ({ ...item, tag: "main", role: "main" })), { role: "main" }).rows,
    ...buildRows([...TURN].map((item) => ({ ...item, tag: "T-t1", role: "executor" })), { role: "executor" }).rows,
  ];
  assert.equal(rows.length, 2);
  assert.deepEqual(rows.map((row) => row.key), ["main:1.0", "T-t1:1.0"]);
});

test("a whitespace-only thinking part is not a thought: no row, no count", () => {
  const blank = buildRows([entry({ id: "1.0", kind: "thinking", text: " " })], { role: "main" });
  assert.equal(blank.rows.length, 0);
  const withBlank = buildRows([entry({ id: "1.0", kind: "thinking", text: " " }), ...TURN], { role: "main" });
  assert.equal(runOf(withBlank.rows).summary.thoughts, 1, "the blank part is not counted beside the real one");
});

test("a turn that only thought is one row carrying all of it", () => {
  const { rows } = buildRows([entry({ id: "5.0", kind: "thinking", text: "first line\nsecond line" }), entry({ id: "5.1", kind: "thinking", text: "third line" })], { role: "main" });
  assert.equal(rows.length, 1);
  const row = rows[0]!;
  assert.equal(row.kind, "thought");
  assert.match(row.text ?? "", /first line/);
  assert.match(row.text ?? "", /third line/, "the whole thought is in the row, not just its first part");
  assert.equal(row.chars, (row.text ?? "").length);
});

test("an error deep inside a long run stays in the summary, which a preview window used to hide", () => {
  const items = [];
  for (let index = 0; index < 40; index += 1) {
    items.push(entry({ id: `${100 + index}.1`, kind: "tool_call", tool: "bash", callId: `c${index}`, args: JSON.stringify({ command: `step ${index}` }) }));
    items.push(entry({ id: `${200 + index}`, kind: "tool_result", tool: "bash", callId: `c${index}`, text: index === 3 ? "boom: the third one failed" : "ok", ...(index === 3 ? { isError: true } : {}) }));
  }
  const run = runOf(buildRows(items, { role: "executor" }).rows);
  assert.equal(run.summary.steps, 40, "one item per call, its result closing it");
  assert.equal(run.summary.errors, 1);
  assert.equal(run.summary.error?.tool, "bash");
  assert.equal(run.summary.error?.line, "boom: the third one failed");
});

test("work in progress is claimed only by the newest unanswered call", () => {
  const running = buildRows(TURN.slice(0, -1), { role: "executor" });
  assert.equal(running.working, true);
  assert.equal(running.runningRowId, running.rows[0]?.id, "the one run that may be labelled working");

  // The run ended between two page loads and left its call open: a later row is newer, so nothing is running.
  const ended = buildRows([...TURN.slice(0, -1), entry({ id: "5", kind: "assistant", text: "done" })], { role: "executor" });
  assert.equal(ended.working, false);
  assert.equal(ended.runningRowId, undefined);
});

test("a run's default level is its role's, a thought row's default is always shut", () => {
  assert.equal(defaultLevel("steps", "main"), "folded");
  assert.equal(defaultLevel("steps", "executor"), "folded", "an Executor's run starts shut too, and opens with a click");
  assert.equal(defaultLevel("steps", "unknown"), "folded", "an unknown role starts shut");
  assert.equal(defaultLevel("thought", "executor"), "folded", "a thought row always starts shut, whatever its role");
  assert.equal(defaultLevel("thinking", "executor"), "folded", "the legacy kind too");
});

test("toggleFold flips between the two states, one click each way: a run and a thought row both use it", () => {
  // Before, a second click on an open run went on to a third level and unfolded the thought inside the run instead of
  // shutting the run; `render.test.ts` drives this through the drawn rows to guard the regression itself.
  assert.equal(toggleFold("folded"), "lines");
  assert.equal(toggleFold("lines"), "folded");
});

test("a report's state comes from its header, and what was written is the body", () => {
  const text = "[report ticket console-0000000000000001] state: ready; reply in thread discord:fixture-thread\nWrite-up: done";
  assert.equal(reportState(text), "ready");
  assert.equal(reportBody(text), "Write-up: done");
  assert.equal(reportState("just a note"), undefined);
  assert.equal(reportBody("just a note"), "just a note");
});

test("a Report row carries its surface once, not the plain copy it binds", () => {
  const messages = [
    { version: "1.0", createSurface: { surfaceId: "report:T1:1", catalogId: "https://example.org/pivot/catalogs/report/v1" } },
    {
      version: "1.0",
      updateComponents: {
        surfaceId: "report:T1:1",
        components: [
          { id: "root", component: "Report", children: ["lead"] },
          { id: "lead", component: "Lead", text: { "@path": "/content/lead" } },
        ],
      },
    },
    { version: "1.0", updateDataModel: { surfaceId: "report:T1:1", path: "/", value: { content: { lead: "Write-up: done", evidence: "ran it" } } } },
  ] as const;
  const withSurface = buildRows(
    [entry({ id: "9", kind: "report", text: "[report ticket T1] state: ready", report: { state: "ready", text: "Write-up: done", evidence: "ran it", picture: { type: "tree", lines: ["x"] }, surface: { messages } } })],
    { role: "main" },
  ).rows[0];
  assert.equal(withSurface?.reportSurface?.length, 3, "the surface is the row's one copy");
  assert.equal(withSurface?.reportBody, undefined, "the bound lead is not copied beside it");
  assert.equal(withSurface?.reportEvidence, undefined);
  assert.equal(withSurface?.reportPicture, undefined);

  const unreadable = buildRows(
    [entry({ id: "10", kind: "report", text: "[report ticket T1] state: ready", report: { state: "ready", text: "Write-up: done", evidence: "ran it", surfaceUnreadable: { surfaceId: "report:T1:1", reason: "invalid" } } })],
    { role: "main" },
  ).rows[0];
  assert.equal(unreadable?.reportBody, "Write-up: done", "a row the surface cannot draw keeps its fallback copy");
  assert.equal(unreadable?.reportEvidence, "ran it");
});

test("a row that is not a run carries no items, so nothing can be drawn from a fold that has none", () => {
  const { rows } = buildRows([entry({ id: "1", kind: "assistant", text: "hello" })], { role: "main" });
  assert.equal(rows.length, 1);
  const [row] = rows as Row[];
  assert.equal(row?.items, undefined);
  assert.equal(row?.summary, undefined);
});

test("Main's question records draw as Question Report cards: asked opens one and closed updates its state", () => {
  const asked = (id: string, at: number, question: Record<string, unknown> = {}) =>
    entry({ id: `a-${id}`, at, kind: "question", text: "", question: { event: "asked", id, text: `question ${id}`, kind: "choice", blocking: false, askedAt: at, options: [{ key: "a", number: 1, label: "A", result: "x", recommended: true, pros: "fast", cons: "risky" }], ...question } });
  const closed = (id: string, at: number, by: "answer" | "withdrawn" = "answer") =>
    entry({ id: `c-${id}`, at, kind: "question", text: "", question: { event: "closed", id, at, by } });
  const rows = buildRows([asked("m2", 2_000), asked("m1", 1_000, { kind: "text", options: undefined }), asked("m3", 1_500), closed("m1", 3_000), closed("m3", 4_000, "withdrawn")], { role: "main", groups: true }).rows;
  const cards = rows.filter((row) => row.kind === "question");
  assert.deepEqual(cards.map((row) => [row.mainQuestion?.id, row.mainQuestion?.state]), [["m2", "open"], ["m1", "answered"], ["m3", "withdrawn"]], "one card per record, in transcript order, closed in place");
  assert.equal(cards[0]?.key, "a-m2", "each card keeps its own row key");
  assert.equal(cards[1]?.mainQuestion?.closedAt, 3_000);
  assert.equal(cards[1]?.mainQuestion?.closedBy, "answer");
  assert.equal(cards[2]?.mainQuestion?.closedBy, "withdrawn");
  assert.deepEqual(cards[0]?.mainQuestion?.options, [{ key: "a", number: 1, label: "A", result: "x", recommended: true, pros: "fast", cons: "risky" }], "choices keep their canonical number, predicted result, recommendation and trade-offs");
  assert.equal(cards[1]?.mainQuestion?.options, undefined, "a text question keeps no options");
  // Main's own questions are Question Report cards, never duplicated in a separate waiting list or a raw row.
  assert.equal(rows.some((row) => row.kind === "waiting"), false);
  assert.equal(rows.some((row) => row.kind === "decisions"), false);
  assert.equal(buildRows([entry({ id: "1", kind: "assistant", text: "hi" })], { role: "main", groups: true }).rows.some((row) => row.kind === "question"), false);
  // A close whose ask is older than the page's history takes nothing out of another record and invents no card.
  const late = buildRows([closed("m9", 4_000)], { role: "main", groups: true }).rows;
  assert.equal(late.some((row) => row.kind === "question"), false);
});

test("Main's decision ledger snapshots fold to the latest state per record and stay off raw prose rows", () => {
  const pending = (state: string, at: number, over: Record<string, unknown> = {}) =>
    entry({
      id: `d1-${state}`,
      at,
      kind: "decision",
      text: "",
      decision: {
        record: "pending",
        id: "d1",
        source: { kind: "question", questionId: "m1" },
        scope: { kind: "merge", target: "PR #742", into: "dev" },
        resultingAction: "merge PR #742 into dev",
        state,
        questionId: "m1",
        askedAt: 1_000,
        updatedAt: at,
        at,
        ...over,
      },
    });
  const approval = entry({
    id: "a1",
    at: 4_000,
    kind: "decision",
    text: "",
    decision: {
      record: "approval",
      id: "a1",
      source: { kind: "message", triggerRef: "chat:1" },
      scope: { kind: "merge", target: "PR #742", into: "dev" },
      resultingAction: "merge PR #742 into dev",
      state: "active",
      questionId: "m1",
      decisionId: "d1",
      quote: "yes, merge it",
      grantedAt: 4_000,
      updatedAt: 4_000,
      at: 4_000,
    },
  });
  const used = entry({
    id: "a1-used",
    at: 5_000,
    kind: "decision",
    text: "",
    decision: {
      record: "approval",
      id: "a1",
      source: { kind: "message", triggerRef: "chat:1" },
      scope: { kind: "merge", target: "PR #742", into: "dev" },
      resultingAction: "merge PR #742 into dev",
      state: "used",
      questionId: "m1",
      decisionId: "d1",
      quote: "yes, merge it",
      grantedAt: 4_000,
      updatedAt: 5_000,
      at: 5_000,
    },
  });
  const rows = buildRows([pending("pending", 1_000), pending("answered", 2_000), pending("approved", 3_000), approval, used], { role: "main", groups: true }).rows;
  assert.equal(rows.some((row) => row.kind === "decision"), false, "a ledger snapshot is never a row of its own");
  const ledger = rows.at(-1);
  assert.equal(ledger?.kind, "decisions", "records without a question card in the transcript stay in one folded ledger row");
  assert.deepEqual(ledger?.decisions?.map((item) => [item.record, item.id, item.state]), [["pending", "d1", "approved"], ["approval", "a1", "used"]]);
  assert.equal(ledger?.decisions?.[0]?.source, "question m1");
  assert.equal(ledger?.decisions?.[0]?.scope, "merge PR #742 into dev");
  assert.equal(ledger?.decisions?.[0]?.resultingAction, "merge PR #742 into dev");
  assert.equal(ledger?.decisions?.[1]?.source, "message chat:1");
  assert.equal(ledger?.decisions?.[1]?.quote, "yes, merge it");
  assert.equal(ledger?.decisions?.[1]?.decisionId, "d1");
  assert.equal(ledger?.text, undefined, "the ledger row carries no raw prose line");
  assert.match(ledger?.decisions?.map((item) => item.questionId).join(",") ?? "", /m1/);
  assert.equal(buildRows([entry({ id: "1", kind: "assistant", text: "hi" })], { role: "main", groups: true }).rows.some((row) => row.kind === "decisions"), false);
});

test("a ledger record linked to a question rides that question card instead of a decisions row", () => {
  const asked = (id: string, at: number) =>
    entry({ id: `a-${id}`, at, kind: "question", text: "", question: { event: "asked", id, text: `질문 ${id}`, kind: "text", blocking: false, askedAt: at } });
  const closed = (id: string, at: number, by: "answer" | "withdrawn") =>
    entry({ id: `c-${id}`, at, kind: "question", text: "", question: { event: "closed", id, at, by } });
  const decision = (id: string, state: string, at: number, over: Record<string, unknown> = {}) =>
    entry({
      id: `${id}-${state}`,
      at,
      kind: "decision",
      text: "",
      decision: {
        record: "pending",
        id,
        source: { kind: "question", questionId: id === "d1" ? "m1" : "m2" },
        scope: { kind: "merge", target: "PR #742", into: "dev" },
        resultingAction: "merge PR #742 into dev",
        state,
        questionId: id === "d1" ? "m1" : "m2",
        updatedAt: at,
        at,
        ...over,
      },
    });
  const approval = entry({
    id: "a1-used",
    at: 9_000,
    kind: "decision",
    text: "",
    decision: {
      record: "approval",
      id: "a1",
      source: { kind: "message", triggerRef: "chat:1" },
      scope: { kind: "merge", target: "PR #742", into: "dev" },
      resultingAction: "merge PR #742 into dev",
      state: "used",
      decisionId: "d2",
      quote: "yes, merge it",
      updatedAt: 9_000,
      at: 9_000,
    },
  });
  const rows = buildRows([
    asked("m1", 1_000), asked("m2", 2_000), closed("m1", 3_000, "withdrawn"), closed("m2", 4_000, "answer"),
    decision("d1", "pending", 1_100), decision("d1", "withdrawn", 3_000), decision("d2", "pending", 2_100), decision("d2", "approved", 4_100), approval,
  ], { role: "main", groups: true }).rows;
  assert.equal(rows.some((row) => row.kind === "decisions"), false, "every record found its question card");
  const cards = rows.filter((row) => row.kind === "question");
  assert.deepEqual(cards.map((row) => [row.mainQuestion?.id, row.mainQuestion?.state]), [["m1", "withdrawn"], ["m2", "answered"]]);
  assert.deepEqual(cards[0]?.decisions?.map((item) => [item.record, item.id, item.state]), [["pending", "d1", "withdrawn"]]);
  assert.deepEqual(cards[1]?.decisions?.map((item) => [item.record, item.id, item.state]), [["pending", "d2", "approved"], ["approval", "a1", "used"]], "the approval follows its decision to the linked question");
  assert.equal(cards[1]?.decisions?.[1]?.questionId, "m2", "and carries the resolved question link into audit");
});

test("a folded ledger row sits at its own time, and a linked update arriving later never pins below Main's reply", () => {
  const orphan = (at: number) => entry({
    id: "d9-down", at, kind: "decision", text: "",
    decision: {
      record: "pending", id: "d9", source: { kind: "main" },
      scope: { kind: "merge", target: "PR #777", into: "dev" }, resultingAction: "merge PR #777 into dev",
      state: "pending", questionId: undefined, updatedAt: at, at,
    },
  });
  const reply = entry({ id: "reply", at: 3_000, kind: "assistant", text: "나중 답변" });
  const rows = buildRows([orphan(2_000), reply], { role: "main", groups: true }).rows;
  assert.deepEqual(rows.map((row) => row.kind), ["decisions", "assistant"], "the ledger sits at 2 s, before the 3 s reply");
  assert.equal(rows.at(-1)?.id, "reply", "the Main reply stays last");

  const asked = entry({ id: "a-m4", at: 1_000, kind: "question", text: "", question: { event: "asked", id: "m4", text: "merge?", kind: "text", blocking: false, askedAt: 1_000 } });
  const closed = entry({ id: "c-m4", at: 1_500, kind: "question", text: "", question: { event: "closed", id: "m4", at: 1_500, by: "answer" } });
  const approved = entry({
    id: "a2-used", at: 4_000, kind: "decision", text: "",
    decision: {
      record: "approval", id: "a2", source: { kind: "message", triggerRef: "chat:1" },
      scope: { kind: "merge", target: "PR #777", into: "dev" }, resultingAction: "merge PR #777 into dev",
      state: "used", questionId: "m4", quote: "병합", updatedAt: 4_000, at: 4_000,
    },
  });
  const linked = buildRows([asked, closed, reply, approved], { role: "main", groups: true }).rows;
  assert.deepEqual(linked.map((row) => row.kind), ["question", "assistant"], "the approval updates its m4 card, never a bottom row");
  assert.deepEqual(linked[0]?.decisions?.map((item) => [item.id, item.state]), [["a2", "used"]]);
  assert.equal(linked.at(-1)?.id, "reply", "a linked ledger update arriving after the reply leaves the reply last");
});

test("a folded ledger row after a live tool call does not hide the running row", () => {
  const rows = buildRows([
    entry({ id: "1.1", at: 1_000, kind: "tool_call", tool: "bash", callId: "c1", args: JSON.stringify({ command: "sleep 5" }) }),
    entry({
      id: "d9-down", at: 2_000, kind: "decision", text: "",
      decision: {
        record: "pending", id: "d9", source: { kind: "main" },
        scope: { kind: "merge", target: "PR #777", into: "dev" }, resultingAction: "merge PR #777 into dev",
        state: "pending", questionId: undefined, updatedAt: 2_000, at: 2_000,
      },
    }),
  ], { role: "main", groups: true });
  assert.equal(rows.rows.at(-1)?.kind, "decisions", "the history ledger still sits at its own time after the run");
  assert.equal(rows.working, true, "the live tool call still counts as working");
  assert.equal(rows.runningRowId, "1.1", "and its run line keeps saying so");
});

test("a tool error arriving across another Ticket's reply still updates the folded run summary", () => {
  const call = entry({ id: "1.1", at: 1_000, kind: "tool_call", tool: "bash", callId: "a1", args: JSON.stringify({ command: "false" }), tag: "A" });
  const reply = entry({ id: "b1", at: 2_000, kind: "assistant", text: "another ticket replied", tag: "B" });
  const result = entry({ id: "2", at: 3_000, kind: "tool_result", tool: "bash", callId: "a1", isError: true, text: "command failed\nmore detail", tag: "A" });
  const { rows } = buildRows([call, reply, result], { role: "executor" });
  assert.deepEqual(rows.map((row) => row.kind), ["steps", "assistant"]);
  const run = runOf(rows);
  assert.equal(run.summary.errors, 1, "the folded row reports the error from the later result");
  assert.deepEqual(run.summary.error, { tool: "bash", line: "command failed" }, "and names the first error line");
  const item = run.items.find((entry) => entry.kind === "tool");
  assert.equal(item?.status, "error", "the opened tool card agrees with the summary");
  assert.equal(item?.result?.text, "command failed\nmore detail");
});

test("a successful edit whose result arrives across a fold boundary is counted only after success", () => {
  const call = entry({ id: "1.1", at: 1_000, kind: "tool_call", tool: "edit", callId: "e1", args: JSON.stringify({ path: "a.ts" }), tag: "A" });
  const reply = entry({ id: "b1", at: 2_000, kind: "assistant", text: "interleaved reply", tag: "B" });
  const ok = entry({ id: "2", at: 3_000, kind: "tool_result", tool: "edit", callId: "e1", text: "edited a.ts", tag: "A" });
  const failed = entry({ id: "2", at: 3_000, kind: "tool_result", tool: "edit", callId: "e1", isError: true, text: "oldText not found", tag: "A" });

  assert.equal(runOf(buildRows([call, reply], { role: "executor" }).rows).summary.edits, 0, "still pending across the boundary");
  assert.equal(runOf(buildRows([call, reply, failed], { role: "executor" }).rows).summary.edits, 0, "a failed edit across the boundary still counts zero");
  assert.equal(runOf(buildRows([call, reply, ok], { role: "executor" }).rows).summary.edits, 1, "a successful edit across the boundary counts once");
});
