// The fold, as the page's own `state/model.ts` computes it: what a run counts, what a folded line must still say, and
// which level each role is drawn at.
//
// What this cannot show is pixels; `render.test.ts` asserts the DOM shape the CSS then draws.

import assert from "node:assert/strict";
import { test } from "node:test";
import { buildRows, defaultLevel, entry, toggleFold, reportBody, reportState, runOf, type Row } from "./kit.ts";

test("any heartbeat keeps its full text in Main, not an arrival link to a Report tab", () => {
  const text = `Inspect then verify.\n\n${"Substantive detail stays readable. ".repeat(18)}\n\nFinal line is not truncated.`;
  const start = entry({ id: "heartbeat", kind: "report", text: "relay metadata", report: { state: "progress", text, heartbeat: true, ticketId: "ticket", seq: 7 } });
  const row = buildRows([start], { role: "main" }).rows[0]!;
  assert.equal(row.kind, "progress");
  assert.equal(row.text, text);
  assert.equal(row.reportTicketId, "ticket");
  assert.equal(row.reportSeq, undefined);
  assert.equal(buildRows([{ ...start, report: { ...start.report!, heartbeat: false } }], { role: "main" }).rows[0]?.kind, "progress", "notes, explicit and unmarked legacy progress remain Main-only");
});

test("every ordinary interim Report keeps full text in Main without a Report-tab arrival", () => {
  for (const state of ["progress", "idle", "blocked", "attention", "future-interim"]) {
    const text = `${state} full interim body\nNo truncation.`;
    const row = buildRows([entry({ id: state, kind: "report", report: { state, text, ticketId: "ticket", seq: 8 } })]).rows[0]!;
    assert.equal(row.kind, "progress", state);
    assert.equal(row.text, text);
    assert.equal(row.reportSeq, undefined, "there is no Report-tab arrival link");
  }
});

test("progress with an Interview keeps its Report link and structured question payload", () => {
  const interview = { messages: [] };
  const report = { state: "progress", text: "Please decide while I work", ticketId: "ticket", seq: 8, receivedAt: 100, interview };
  const row = buildRows([entry({ id: "question", kind: "report", report })]).rows[0]!;
  assert.equal(row.kind, "report");
  assert.equal(row.reportSeq, 8);
  assert.equal(row.reportReceivedAt, 100);
  assert.equal(row.reportInterview, interview.messages);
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
