import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { graphPath, parseGraph, readGraph, writeGraph, type CriterionNode, type GraphValue, type Item } from "@pivot/extension-api";
import { audit, type AuditProblem } from "../src/graph.ts";

const item = (id: string): Item => ({ id, text: `ask ${id}` });
const node = (id: string, extra: Partial<CriterionNode> = {}): CriterionNode => ({
  id,
  serves: ["1"],
  scenario: `scenario ${id}`,
  passCondition: `pass ${id}`,
  expectedEvidence: `evidence ${id}`,
  ...extra,
});
const graph = (nodes: CriterionNode[], items: Item[] = [item("1")]): GraphValue => ({ items, nodes, changes: [] });
const kinds = (problems: readonly AuditProblem[]) => problems.map((problem) => problem.kind);

test("a well-formed graph audits clean", () => {
  const nodes = [node("schema"), node("api", { dependsOn: ["schema"], writes: ["src/api.ts"] }), node("ui", { dependsOn: ["api"] })];
  assert.deepEqual(audit(graph(nodes)), []);
});

test("an empty items list is refused", () => {
  assert.ok(kinds(audit(graph([], []))).includes("empty"));
});

test("a duplicate item id and a duplicate node id are refused", () => {
  assert.ok(audit(graph([node("a")], [item("1"), item("1")])).some((problem) => problem.kind === "duplicate" && /item id "1" appears 2 times/.test(problem.detail)));
  assert.ok(audit(graph([node("a"), node("a")])).some((problem) => problem.kind === "duplicate" && /node id "a"/.test(problem.detail)));
});

test("an empty item id and an empty node id are refused", () => {
  assert.ok(kinds(audit(graph([node("a", { serves: [""] })], [item("")]))).includes("empty-id"));
  assert.ok(kinds(audit(graph([node(" ")]))).includes("empty-id"));
});

test("a dependency on a missing node is refused", () => {
  const problems = audit(graph([node("api", { dependsOn: ["schema"] })]));
  assert.ok(problems.some((problem) => problem.kind === "missing" && /depends on "schema"/.test(problem.detail)));
});

test("a cycle is refused and the loop is named", () => {
  const problems = audit(graph([node("a", { dependsOn: ["b"] }), node("b", { dependsOn: ["a"] })]));
  const cycle = problems.find((problem) => problem.kind === "cycle");
  assert.ok(cycle !== undefined);
  assert.match(cycle.detail, /a depends on|b depends on/);
});

test("two nodes writing one path need an ordering edge", () => {
  const clash = audit(graph([node("a", { writes: ["shared.ts"] }), node("b", { writes: ["shared.ts"] })]));
  assert.ok(clash.some((problem) => problem.kind === "write-conflict" && /shared\.ts/.test(problem.detail)));
  assert.deepEqual(audit(graph([node("a", { writes: ["shared.ts"] }), node("b", { writes: ["shared.ts"], dependsOn: ["a"] })])), []);
});

test("an empty scenario, pass condition or expected evidence is refused", () => {
  for (const field of ["scenario", "passCondition", "expectedEvidence"] as const) {
    const problems = audit(graph([node("a", { [field]: "  " })]));
    assert.ok(problems.some((problem) => problem.kind === "blank" && problem.detail.includes(field)), field);
  }
});

test("a node that serves nothing, or an unknown item, is refused", () => {
  assert.ok(kinds(audit(graph([node("a", { serves: [] }), node("b")]))).includes("no-serves"));
  assert.ok(audit(graph([node("a", { serves: ["1", "9"] })])).some((problem) => problem.kind === "unknown-item" && /"9"/.test(problem.detail)));
});

test("an item no node serves is refused by name", () => {
  const problems = audit(graph([node("a")], [item("1"), item("2")]));
  assert.ok(problems.some((problem) => problem.kind === "uncovered" && /item "2"/.test(problem.detail)));
});

test("the graph round-trips through its file under .pivot", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pivot-graph-"));
  assert.equal(graphPath(dir), join(dir, ".pivot", "graph.json"));
  assert.deepEqual(await readGraph(dir), { kind: "none" });
  const written: GraphValue = { ...graph([node("a", { dependsOn: [], writes: [], assumption: "guess" })]), changes: [{ reason: "first" }] };
  await writeGraph(dir, written);
  assert.deepEqual(await readGraph(dir), { kind: "graph", graph: written });
  assert.match(await readFile(graphPath(dir), "utf8"), /"items"/);
});

test("a file that is not a criteria graph reads as unreadable", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pivot-graph-bad-"));
  await mkdir(join(dir, ".pivot"), { recursive: true });
  await writeFile(join(dir, ".pivot", "graph.json"), '{"nodes": [{"id": ');
  assert.deepEqual(await readGraph(dir), { kind: "unreadable" });
  assert.equal(parseGraph('{"nodes":[]}'), undefined);
  assert.equal(parseGraph('{"items":[{"id":"1"}],"nodes":[],"changes":[]}'), undefined);
});
