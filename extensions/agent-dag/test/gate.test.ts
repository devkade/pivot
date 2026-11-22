import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { graphRefusal } from "../src/gate.ts";
import { readGraph, writeGraph, type GraphRead, type GraphValue } from "../src/graph.ts";

const covered: GraphValue = {
  items: [{ id: "1", text: "a" }],
  nodes: [{ id: "n", serves: ["1"], scenario: "s", passCondition: "p", expectedEvidence: "e" }],
  changes: [],
};
const uncovered: GraphValue = { ...covered, items: [...covered.items, { id: "2", text: "b" }] };
const of = (graph: GraphValue): GraphRead => ({ kind: "graph", graph });

test("no graph file passes through unchanged", () => {
  assert.equal(graphRefusal("ready", { kind: "none" }), undefined);
});

test("a covered graph lets ready through", () => {
  assert.equal(graphRefusal("ready", of(covered)), undefined);
});

test("an item no node serves refuses ready and names it", () => {
  const refusal = graphRefusal("ready", of(uncovered));
  assert.match(String(refusal), /item "2" is served by no node/);
});

test("a file that cannot be parsed refuses ready", () => {
  assert.match(String(graphRefusal("ready", { kind: "unreadable" })), /cannot be read/);
});

test("a graph failing the audit refuses ready and names the problems", () => {
  const broken = { ...covered, nodes: [{ ...covered.nodes[0]!, passCondition: "" }] };
  assert.match(String(graphRefusal("ready", of(broken))), /empty passCondition/);
});

test("every state other than ready passes through, whatever the graph", () => {
  for (const state of ["progress", "idle", "blocked", "failed", "dropped"]) {
    assert.equal(graphRefusal(state, of(uncovered)), undefined, state);
    assert.equal(graphRefusal(state, { kind: "unreadable" }), undefined, state);
  }
});

test("the gate reads the graph from the conversation's own directory", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pivot-dag-gate-"));
  await writeGraph(dir, uncovered);
  assert.match(String(graphRefusal("ready", await readGraph(dir))), /item "2"/);
});
