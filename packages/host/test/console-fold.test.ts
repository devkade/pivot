// The fold, as the page's own `model.js` computes it: what a run counts, what a folded line must still say, and which
// level each role is drawn at. The page has no build step, so these import the served ES modules directly.
//
// What this cannot show is pixels; `console-render.test.ts` asserts the DOM shape the CSS then draws.

import assert from "node:assert/strict";
import { test } from "node:test";
import { buildRows, defaultLevel, entry, toggleFold, reportBody, reportKind, reportState, runOf, visibleReportBody, type Row } from "./console-kit.ts";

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
  // shutting the run; `console-render.test.ts` drives this through the DOM to guard the regression itself.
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

test("report kinds follow Blocked, Attention, then Completion precedence", () => {
  const blocking = "question q1 (blocking): Choose?";
  const nonBlocking = "question q2 (non-blocking): Continue?";
  assert.equal(reportKind("blocked", nonBlocking), "blocked");
  assert.equal(reportKind("progress", `Summary\n${blocking}`), "blocked");
  assert.equal(reportKind("ready", `${nonBlocking}\n${blocking}`), "blocked");
  assert.equal(reportKind("progress", `Summary\n${nonBlocking}`), "attention");
  assert.equal(reportKind("ready", nonBlocking), "attention");
  assert.equal(reportKind("ready", "Summary\nquestion q0 withdrawn: Choose?"), "complete");
  assert.equal(reportKind("progress", `Evidence quotes ${blocking}\nor ${nonBlocking}`), undefined);
});

test("a lead replaces only the first body line, not questions, withdrawals or evidence", () => {
  const details = "question q1 (blocking): Choose?\nquestion q2 withdrawn: Earlier choice?\n\nevidence: build log";
  const body = `Summary\n${details}`;
  assert.equal(visibleReportBody(body, true), details);
  assert.equal(visibleReportBody("Summary", true), "");
  assert.equal(visibleReportBody(body, false), body);
});

test("a lead cannot replace a canonical detail when there is no summary", () => {
  for (const line of ["question q2 (non-blocking): Continue?", "question q0 withdrawn: Choose?", "evidence: npm test: 128 pass, 0 fail"]) {
    assert.equal(visibleReportBody(line, true), line);
  }
});

test("a row that is not a run carries no items, so nothing can be drawn from a fold that has none", () => {
  const { rows } = buildRows([entry({ id: "1", kind: "assistant", text: "hello" })], { role: "main" });
  assert.equal(rows.length, 1);
  const [row] = rows as Row[];
  assert.equal(row?.items, undefined);
  assert.equal(row?.summary, undefined);
});
