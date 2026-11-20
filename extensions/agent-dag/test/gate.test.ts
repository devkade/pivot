import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { graphRefusal, graphState } from "../src/gate.ts";
import { readGraph, writeGraph, type GraphValue, type NodeStatus } from "../src/graph.ts";

const node = (id: string, status: NodeStatus, dependsOn: readonly string[] = []) => ({
  id,
  task: `build ${id}`,
  dependsOn,
  writes: [],
  verify: `test ${id}`,
  status,
  attempts: 0,
});

const graph = (...nodes: ReturnType<typeof node>[]): GraphValue => ({ nodes });

test("no graph at all is not a refusal: a ticket that never planned is not gated", () => {
  assert.deepEqual(graphState({ nodes: [] }), { kind: "none" });
  assert.equal(graphRefusal("ready", { nodes: [] }), undefined);
});

test("a fully verified graph lets a claim through", () => {
  assert.equal(graphRefusal("ready", graph(node("a", "verified"), node("b", "verified", ["a"]))), undefined);
});

test("an unfinished graph refuses a claim and names the nodes", () => {
  const refusal = graphRefusal("ready", graph(node("a", "verified"), node("b", "pending", ["a"])));
  assert.ok(refusal !== undefined);
  assert.match(refusal, /not verified: b/);
  assert.match(refusal, /Run each node's verify command/);
});

test("a running node counts as unfinished, so a crash mid-dispatch cannot pass", () => {
  const refusal = graphRefusal("ready", graph(node("a", "running")));
  assert.match(String(refusal), /not verified: a/);
});

test("a blocked node refuses a claim and points at re-planning", () => {
  const refusal = graphRefusal("ready", graph(node("a", "blocked")));
  assert.match(String(refusal), /blocked: a/);
  assert.match(String(refusal), /Re-plan/);
});

test("reporting blocked is allowed while a node is blocked, because that is the honest report", () => {
  assert.equal(graphRefusal("blocked", graph(node("a", "blocked"))), undefined);
});

test("a blocked node still refuses `blocked` when other nodes are merely unfinished", () => {
  const refusal = graphRefusal("blocked", graph(node("a", "blocked"), node("b", "pending")));
  assert.equal(refusal, undefined, "a blocked report is the escape the gate documents");
});

test("progress, idle and dropped never wait on the graph", () => {
  const unfinished = graph(node("a", "pending"));
  for (const state of ["progress", "idle", "dropped"]) {
    assert.equal(graphRefusal(state, unfinished), undefined, `${state} is not a claim`);
  }
});

test("the gate reads the graph from the conversation's own directory", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pivot-dag-gate-"));
  await writeGraph(dir, graph(node("a", "pending")));
  const read = await readGraph(dir);
  assert.match(String(graphRefusal("ready", read)), /not verified: a/);
});
