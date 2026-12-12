// The shared half of the console's tests: a conversation entry as the core serves it, and the run in a list of rows.

import assert from "node:assert/strict";
import { buildRows, type Row } from "../src/state/rows.ts";
import type { Entry } from "../src/state/types.ts";

export { buildRows, type Row };
export { cacheHitRate, contextUsePercent, formatHitRate, defaultLevel, reportBody, reportState, toggleFold } from "../src/state/model.ts";
export type { Entry, Usage } from "../src/state/types.ts";

/** A conversation entry as the core serves it: `entry({ id: "1.1", kind: "tool_call", tool: "bash" })`. */
export const entry = (over: Partial<Entry> & Pick<Entry, "id" | "kind">): Entry => ({ at: 1_000, ...over });

/** The run at `index` among `rows`, asserting there is one. */
export function runOf(rows: readonly Row[], index = 0): Row & { readonly items: NonNullable<Row["items"]>; readonly summary: NonNullable<Row["summary"]> } {
  const runs = rows.filter((row): row is Row & { items: NonNullable<Row["items"]>; summary: NonNullable<Row["summary"]> } => row.kind === "steps" && row.items !== undefined && row.summary !== undefined);
  const run = runs[index];
  assert.ok(run !== undefined, `expected a steps row at ${index}`);
  return run;
}

/** The Ticket report group at `index` among `rows`, asserting there is one. */
export function groupOf(rows: readonly Row[], index = 0): Row & { readonly reports: NonNullable<Row["reports"]> } {
  const groups = rows.filter((row): row is Row & { reports: NonNullable<Row["reports"]> } => row.kind === "report-group" && row.reports !== undefined);
  const group = groups[index];
  assert.ok(group !== undefined, `expected a report-group row at ${index}`);
  return group;
}

/**
 * A turn that reads one file, edits two and runs two commands, over a span of 129 s: what a folded run line has to keep
 * saying. The entries are stamped a second apart, then two minutes apart, so the span is the run's own and not the test's
 * wall clock.
 */
export const workedTurn: readonly Entry[] = [
  entry({ id: "w1", at: 1_000, kind: "tool_call", tool: "read", callId: "r1", args: JSON.stringify({ path: "/tmp/project/a.ts" }) }),
  entry({ id: "w2", at: 2_000, kind: "tool_result", tool: "read", callId: "r1", text: "export const a = 1;" }),
  entry({ id: "w3", at: 3_000, kind: "tool_call", tool: "edit", callId: "e1", args: JSON.stringify({ path: "/tmp/project/a.ts", oldText: "a", newText: "b" }) }),
  entry({ id: "w4", at: 4_000, kind: "tool_result", tool: "edit", callId: "e1", text: "edited a.ts" }),
  entry({ id: "w5", at: 5_000, kind: "tool_call", tool: "edit", callId: "e2", args: JSON.stringify({ path: "/tmp/project/b.ts", oldText: "c", newText: "d" }) }),
  entry({ id: "w6", at: 6_000, kind: "tool_result", tool: "edit", callId: "e2", text: "edited b.ts" }),
  entry({ id: "w7", at: 7_000, kind: "tool_call", tool: "bash", callId: "b1", args: JSON.stringify({ command: "pnpm run typecheck" }) }),
  entry({ id: "w8", at: 8_000, kind: "tool_result", tool: "bash", callId: "b1", text: "ok" }),
  entry({ id: "w9", at: 9_000, kind: "tool_call", tool: "bash", callId: "b2", args: JSON.stringify({ command: "pnpm test" }) }),
  entry({ id: "w10", at: 130_000, kind: "tool_result", tool: "bash", callId: "b2", text: "ok" }),
];
