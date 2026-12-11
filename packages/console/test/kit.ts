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
