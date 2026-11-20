import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { audit, blockedBy, EMPTY_GRAPH, graphPath, mergeDefinitions, readGraph, readyNodes, reaches, writeGraph, type GraphNode } from "../src/graph.ts";

const node = (id: string, extra: Partial<GraphNode> = {}): GraphNode => ({
  id,
  task: `build ${id}`,
  dependsOn: [],
  writes: [],
  verify: `test ${id}`,
  ...extra,
});

test("a well-formed graph audits clean", () => {
  const nodes = [node("schema"), node("api", { dependsOn: ["schema"], writes: ["src/api.ts"] }), node("ui", { dependsOn: ["api"] })];
  assert.deepEqual(audit(nodes), []);
});

test("an empty graph is refused: there is nothing to dispatch", () => {
  assert.deepEqual(
    audit([]).map((problem) => problem.kind),
    ["empty"],
  );
});

test("a duplicate id is refused, and the count is named", () => {
  const problems = audit([node("a"), node("a")]);
  assert.ok(problems.some((problem) => problem.kind === "duplicate" && /appears 2 times/.test(problem.detail)));
});

test("a dependency on a node that is not in the graph is refused", () => {
  const problems = audit([node("api", { dependsOn: ["schema"] })]);
  assert.ok(problems.some((problem) => problem.kind === "missing" && /depends on "schema"/.test(problem.detail)));
});

test("a cycle is refused and the loop is named as a path", () => {
  const problems = audit([node("a", { dependsOn: ["b"] }), node("b", { dependsOn: ["a"] })]);
  const cycle = problems.find((problem) => problem.kind === "cycle");
  assert.ok(cycle !== undefined);
  assert.match(cycle.detail, /a depends on|b depends on/);
});

test("two nodes writing one path with no ordering edge is refused, and an edge settles it", () => {
  const clash = audit([node("a", { writes: ["shared.ts"] }), node("b", { writes: ["shared.ts"] })]);
  assert.ok(clash.some((problem) => problem.kind === "write-conflict" && /shared\.ts/.test(problem.detail)));
  // Give b a dependency on a: now they cannot run at once, so the plan is legal.
  const ordered = audit([node("a", { writes: ["shared.ts"] }), node("b", { writes: ["shared.ts"], dependsOn: ["a"] })]);
  assert.deepEqual(ordered, []);
});

test("a node with no verify command is refused: nothing would decide it is done", () => {
  const problems = audit([node("a", { verify: "  " })]);
  assert.ok(problems.some((problem) => problem.kind === "no-verify"));
});

test("only nodes whose dependencies are all verified are ready", () => {
  const graph = {
    nodes: [
      { ...node("schema"), status: "verified" as const, attempts: 0 },
      { ...node("api", { dependsOn: ["schema"] }), status: "pending" as const, attempts: 0 },
      { ...node("ui", { dependsOn: ["api"] }), status: "pending" as const, attempts: 0 },
    ],
  };
  assert.deepEqual(
    readyNodes(graph).map((entry) => entry.id),
    ["api"],
    "ui waits for api",
  );
});

test("reaches follows dependsOn transitively, which is what makes a conflict orderable", () => {
  const nodes = [node("a"), node("b", { dependsOn: ["a"] }), node("c", { dependsOn: ["b"] })];
  assert.equal(reaches(nodes, "c", "a"), true);
  assert.equal(reaches(nodes, "a", "c"), false);
});

test("a failed node holds only its descendants", () => {
  const graph = {
    nodes: [
      { ...node("schema"), status: "failed" as const, attempts: 2 },
      { ...node("api", { dependsOn: ["schema"] }), status: "pending" as const, attempts: 0 },
      { ...node("docs"), status: "pending" as const, attempts: 0 },
    ],
  };
  assert.deepEqual(blockedBy(graph, "schema"), ["api"], "only the descendant waits; the unrelated branch does not");
});

test("the graph round-trips through its file, in .pivot so it cannot pollute the ticket's own output", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pivot-graph-"));
  assert.equal(graphPath(dir), join(dir, ".pivot", "graph.json"));
  assert.deepEqual(await readGraph(dir), { nodes: [] }, "no file is an empty graph");
  const written = { nodes: [{ ...node("a"), status: "pending" as const, attempts: 0 }] };
  await writeGraph(dir, written);
  assert.deepEqual(await readGraph(dir), written);
  const raw = await readFile(graphPath(dir), "utf8");
  assert.match(raw, /"nodes"/);
});

test("a corrupt graph reads as empty, so nothing is resumed from state no one can read", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pivot-graph-bad-"));
  await mkdir(join(dir, ".pivot"), { recursive: true });
  await writeFile(join(dir, ".pivot", "graph.json"), '{"nodes": [{"id": ');
  assert.deepEqual(await readGraph(dir), EMPTY_GRAPH);
});

test("re-planning keeps a node whose definition did not change and resets one that did", () => {
  const current = { nodes: [{ ...node("a"), status: "verified" as const, attempts: 0 }] };
  const same = mergeDefinitions(current, [node("a")]);
  assert.equal(same.nodes[0]!.status, "verified", "an unchanged definition keeps its state");

  const changed = mergeDefinitions(current, [node("a", { verify: "test a --strict" })]);
  assert.equal(changed.nodes[0]!.status, "pending", "a changed definition starts over");
  assert.equal(changed.nodes[0]!.attempts, 0);
});

test("re-planning a changed node also resets its descendants, because their input is not what it was", () => {
  const current = {
    nodes: [
      { ...node("a"), status: "verified" as const, attempts: 0 },
      { ...node("b", { dependsOn: ["a"] }), status: "verified" as const, attempts: 0 },
      { ...node("c"), status: "verified" as const, attempts: 0 },
    ],
  };
  const next = mergeDefinitions(current, [node("a", { task: "build a differently" }), node("b", { dependsOn: ["a"] }), node("c")]);
  assert.equal(next.nodes.find((entry) => entry.id === "a")!.status, "pending");
  assert.equal(next.nodes.find((entry) => entry.id === "b")!.status, "pending", "the descendant starts over too");
  assert.equal(next.nodes.find((entry) => entry.id === "c")!.status, "verified", "an unrelated node keeps its state");
});
