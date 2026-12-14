import assert from "node:assert/strict";
import { test } from "node:test";
import { SURFACE_CATALOGS, type SemanticView, type ViewCatalog } from "@pivot/extension-api";
import { checkInterviewInput, lowerInterviewSurface, readInterviewSurface } from "../src/interview-surface.ts";
import { reportOf } from "../src/report-entry.ts";
import { lowerReportSurface } from "../src/report-surface.ts";
import { checkSurface, SURFACE_LIMITS, viewReader } from "../src/surface-schema.ts";

const readView = viewReader({ id: 200, text: 100_000, body: 104_096 });
const board = {
  id: "example.board.v1",
  terms: [
    { key: "board", role: "group" },
    { key: "column", role: "list" },
    { key: "count", role: "metric", level: "attention" },
  ],
} satisfies ViewCatalog;
const original = "2 pending, 1 overdue";
const tree = {
  version: "view/1", catalogId: board.id, root: "root", fallbackText: original,
  nodes: [
    { id: "root", term: "board", children: ["tasks"] },
    { id: "tasks", term: "column", children: ["pending", "late"] },
    { id: "late", term: "count", text: "1 overdue" },
    { id: "pending", term: "count", text: "2 pending" },
  ],
} satisfies SemanticView;

test("a board keeps ordered references and meaning in one snapshot independent of the provider", () => {
  const catalog = structuredClone(board);
  const view = structuredClone(tree);
  const result = readView(view, [catalog], original);
  catalog.terms.pop();
  view.nodes.reverse();
  assert.deepEqual(result, { view: tree, catalog: board });
});

test("reserved, ambiguous or presentation-specific vocabulary replaces the entire board", () => {
  for (const id of Object.values(SURFACE_CATALOGS)) {
    assert.deepEqual(readView({ ...tree, catalogId: id }, [{ ...board, id }], original), { fallbackText: original });
  }
  assert.deepEqual(readView(tree, [], original), { fallbackText: original });
  assert.deepEqual(readView(tree, [board, board], original), { fallbackText: original });
  for (const term of [
    { key: "count", role: "metric" },
    { key: "extra", role: "badge" },
    { key: "extra", role: "metric", level: "red" },
    { key: "extra", role: "metric", style: "bold" },
  ]) {
    const invalid = { ...board, terms: [...board.terms, term] };
    assert.deepEqual(readView(tree, [invalid], original), { fallbackText: original });
  }
});

test("an unreadable branch or version returns only the trusted original", () => {
  const leaf = { id: "pending", term: "count" };
  const prefix = tree.nodes.slice(0, -1);
  const cyclic: unknown[] = [];
  cyclic.push(cyclic);
  for (const patch of [
    { version: "view/2" }, { catalogId: "unknown" }, { root: "tasks" }, { nodes: prefix },
    { nodes: [...tree.nodes, { ...leaf, text: "2" }] }, { nodes: [...prefix, { ...leaf, text: "2", term: "unknown" }] },
    { nodes: [...prefix, { ...leaf, children: ["root"] }] }, { nodes: [...prefix, { ...leaf, children: ["late"] }] },
    { nodes: [...prefix, { ...leaf, text: "2", children: [] }] }, { html: "<b>2</b>" },
    { nodes: cyclic }, { nodes: [Array(SURFACE_LIMITS.dataNodes).fill(null)] },
  ]) {
    assert.deepEqual(readView({ ...tree, fallbackText: "untrusted", ...patch }, [board], original), { fallbackText: original });
  }
});

test("the last allowed component, depth and UTF-8 byte survive, one more drops the whole tree", () => {
  function boundary(valid: unknown, invalid: unknown) {
    assert.deepEqual(readView(valid, [board], original), { view: valid, catalog: board });
    assert.deepEqual(readView(invalid, [board], original), { fallbackText: original });
  }
  function wide(size: number) {
    const leaves = Array.from({ length: size - 1 }, (_, i) => ({ id: String(i), term: "count", text: "1" }));
    return { ...tree, nodes: [{ id: "root", term: "board", children: leaves.map(n => n.id) }, ...leaves] };
  }
  function deep(size: number) {
    return { ...tree, root: "0", nodes: Array.from({ length: size }, (_, i) => i === size - 1
      ? { id: String(i), term: "count", text: "1" }
      : { id: String(i), term: "board", children: [String(i + 1)] }) };
  }
  const { components, depth, bytes } = SURFACE_LIMITS;
  boundary(wide(components), wide(components + 1));
  boundary(deep(depth), deep(depth + 1));
  const remaining = bytes - Buffer.byteLength(JSON.stringify(tree));
  const fallbackText = original + "한".repeat(Math.floor(remaining / 3)) + "x".repeat(remaining % 3);
  boundary({ ...tree, fallbackText }, { ...tree, fallbackText: `${fallbackText}x` });
});

test("stored 1.0 reports and interviews remain readable without a live catalog", () => {
  const entry = { ticketId: "T1", seq: 1, state: "ready", text: original, evidence: "Build log" };
  const report = lowerReportSurface({ ...entry, parts: undefined, picture: undefined });
  assert.deepEqual(reportOf(entry).report?.surface, report);
  assert.deepEqual(reportOf(JSON.parse(JSON.stringify({ ...entry, surface: report }))).report?.surface, report);
  const interview = lowerInterviewSurface({
    ticketId: "T1", seq: 2, interview: checkInterviewInput({ questions: [{ text: "Why?", kind: "text" }] }),
    questions: [{ id: "q2", blocking: true }],
  });
  for (const surface of [report, interview]) assert.deepEqual(surface.messages.map(m => m.version), ["1.0", "1.0", "1.0"]);
  assert.deepEqual(checkSurface(JSON.parse(JSON.stringify(report)), "report"), report);
  assert.deepEqual(readInterviewSurface(JSON.parse(JSON.stringify(interview))), interview);
});
