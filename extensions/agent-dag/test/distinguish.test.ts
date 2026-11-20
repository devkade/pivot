import assert from "node:assert/strict";
import { test } from "node:test";
import { readGraph, writeGraph, type NodeStatus } from "../src/graph.ts";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

type Plan = { nodes: number; verified: number };

export function planOf(statuses: readonly NodeStatus[]): Plan {
  return { nodes: statuses.length, verified: statuses.filter((status) => status === "verified").length };
}

export function condition(plan: Plan, children: number): "baseline" | "delegated" | "graph" | "graph-unverified" {
  if (children === 0 && plan.nodes === 0) return "baseline";
  if (plan.nodes === 0) return "delegated";
  if (plan.verified !== plan.nodes) return "graph-unverified";
  return "graph";
}

test("the four conditions are told apart by signals the code actually leaves", () => {
  assert.equal(condition({ nodes: 0, verified: 0 }, 0), "baseline");
  assert.equal(condition({ nodes: 0, verified: 0 }, 2), "delegated");
  assert.equal(condition({ nodes: 3, verified: 3 }, 5), "graph");
  assert.equal(condition({ nodes: 3, verified: 1 }, 5), "graph-unverified");
});

test("planning without verifying is not `graph`: that is the state the gate exists to refuse", () => {
  assert.notEqual(condition({ nodes: 4, verified: 0 }, 4), "graph");
  assert.equal(condition({ nodes: 4, verified: 4 }, 4), "graph");
});

test("the plan is read from the same file the gate reads", async () => {
  const dir = await mkdtemp(join(tmpdir(), "distinguish-"));
  await writeGraph(dir, {
    nodes: [
      { id: "a", task: "t", dependsOn: [], writes: [], verify: "v", status: "verified", attempts: 0 },
      { id: "b", task: "t", dependsOn: [], writes: [], verify: "v", status: "pending", attempts: 0 },
    ],
  });
  const graph = await readGraph(dir);
  const plan = planOf(graph.nodes.map((node) => node.status));
  assert.deepEqual(plan, { nodes: 2, verified: 1 });
  assert.equal(condition(plan, 2), "graph-unverified");
});
