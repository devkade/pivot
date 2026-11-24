import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { readGraph, writeGraph, type GraphValue } from "@pivot/extension-api";
import { audit } from "../src/graph.ts";

type Run = { reviewCalls: number; builderChildren: number; graph: GraphValue | undefined };

export function conditionOf(run: Run): "baseline" | "reviewed" | "graph" {
  if (run.reviewCalls === 0) return "baseline";
  const { graph } = run;
  const covered = graph !== undefined && graph.nodes.length > 0 && audit(graph).every((problem) => problem.kind !== "uncovered" && problem.kind !== "empty");
  return covered && run.builderChildren > 0 ? "graph" : "reviewed";
}

const node = (id: string, serves: string[]) => ({ id, serves, scenario: "s", passCondition: "p", expectedEvidence: "e" });
const graph = (serving: string[][]): GraphValue => ({
  items: [{ id: "1", text: "a" }, { id: "2", text: "b" }],
  nodes: serving.map((serves, index) => node(`n${index}`, serves)),
  changes: [],
});

test("a run with no review and no builder is baseline", () => {
  assert.equal(conditionOf({ reviewCalls: 0, builderChildren: 0, graph: undefined }), "baseline");
});

test("a reviewer without builders or a graph is reviewed", () => {
  assert.equal(conditionOf({ reviewCalls: 1, builderChildren: 0, graph: undefined }), "reviewed");
});

test("a configured graph arm whose session never wrote a graph counts as reviewed", () => {
  assert.equal(conditionOf({ reviewCalls: 2, builderChildren: 3, graph: undefined }), "reviewed");
  assert.equal(conditionOf({ reviewCalls: 2, builderChildren: 3, graph: { items: [], nodes: [], changes: [] } }), "reviewed");
});

test("a graph that leaves an item out is reviewed, not graph", () => {
  assert.equal(conditionOf({ reviewCalls: 1, builderChildren: 2, graph: graph([["1"]]) }), "reviewed");
});

test("reviewer, builders and a graph covering every item is graph", () => {
  assert.equal(conditionOf({ reviewCalls: 1, builderChildren: 2, graph: graph([["1"], ["2"]]) }), "graph");
});

test("the condition is read from the file the gate reads", async () => {
  const dir = await mkdtemp(join(tmpdir(), "distinguish-"));
  await writeGraph(dir, graph([["1"], ["2"]]));
  const read = await readGraph(dir);
  assert.equal(read.kind, "graph");
  assert.equal(conditionOf({ reviewCalls: 1, builderChildren: 1, graph: read.kind === "graph" ? read.graph : undefined }), "graph");
});
