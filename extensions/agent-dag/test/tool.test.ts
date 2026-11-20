import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { describeGraph, graphTool } from "../src/index.ts";
import { readGraph } from "../src/graph.ts";

const run = async (workDir: string, args: unknown) => {
  const tool = graphTool(() => workDir);
  const execute = tool.execute as unknown as (a: unknown) => Promise<{ output: readonly { text?: string }[]; isError?: boolean }>;
  return { result: await execute(args), text: (await execute(args)).output[0]?.text ?? "" };
};

test("plan writes a valid graph and refuses an invalid one without touching the file", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pivot-dag-tool-"));
  const bad = await run(dir, { action: "plan", nodes: [{ id: "a", task: "t", verify: "v", dependsOn: ["missing"] }] });
  assert.equal(bad.result.isError, true);
  assert.match(bad.text, /not in the graph/);
  assert.deepEqual(await readGraph(dir), { nodes: [] }, "a refused plan writes nothing");

  const good = await run(dir, {
    action: "plan",
    nodes: [
      { id: "schema", task: "make the tables", verify: "prisma validate", writes: ["prisma/"] },
      { id: "api", task: "make the endpoint", verify: "npm test -- api", dependsOn: ["schema"], writes: ["src/api.ts"] },
    ],
  });
  assert.equal(good.result.isError, undefined);
  assert.match(good.text, /Plan written/);
  assert.equal((await readGraph(dir)).nodes.length, 2);
});

test("a cycle in the plan is refused with the loop named", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pivot-dag-cycle-"));
  const { result, text } = await run(dir, {
    action: "plan",
    nodes: [
      { id: "a", task: "t", verify: "v", dependsOn: ["b"] },
      { id: "b", task: "t", verify: "v", dependsOn: ["a"] },
    ],
  });
  assert.equal(result.isError, true);
  assert.match(text, /cycle/);
});

test("status says what is ready, and a node's verify result is what makes its dependants ready", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pivot-dag-status-"));
  await run(dir, {
    action: "plan",
    nodes: [
      { id: "schema", task: "t", verify: "v" },
      { id: "api", task: "t", verify: "v", dependsOn: ["schema"] },
    ],
  });
  const before = await run(dir, { action: "status" });
  assert.match(before.text, /ready now: schema/);

  await run(dir, { action: "record", node: "schema", status: "verified" });
  const after = await run(dir, { action: "status" });
  assert.match(after.text, /ready now: api/);
});

test("a node gets one replacement, then it is blocked and names what it holds", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pivot-dag-replace-"));
  await run(dir, {
    action: "plan",
    nodes: [
      { id: "schema", task: "t", verify: "v" },
      { id: "api", task: "t", verify: "v", dependsOn: ["schema"] },
      { id: "docs", task: "t", verify: "v" },
    ],
  });
  const first = await run(dir, { action: "record", node: "schema", status: "failed", failure: "validate: 2 errors" });
  assert.match(first.text, /one replacement is left/, "the first failure still has its replacement");
  // The replacement attempt: `replace` spends it, and failing again is the end of the budget.
  const second = await run(dir, { action: "record", node: "schema", status: "failed", replace: true, failure: "validate: still 2 errors" });
  assert.match(second.text, /is blocked after its replacement/);
  assert.match(second.text, /only its descendants wait: api/, "the descendant is named");
  assert.doesNotMatch(second.text, /only its descendants wait:[^.]*docs/, "the unrelated branch is not held");
});

test("a node cannot be verified while a dependency is not, so descendants cannot run out of order", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pivot-dag-order-"));
  await run(dir, {
    action: "plan",
    nodes: [
      { id: "schema", task: "t", verify: "v" },
      { id: "api", task: "t", verify: "v", dependsOn: ["schema"] },
    ],
  });
  const early = await run(dir, { action: "record", node: "api", status: "verified" });
  assert.equal(early.result.isError, true);
  assert.match(early.text, /cannot be verified while schema is not/);
});

test("a verified node drops its old failure, so it does not read as currently broken", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pivot-dag-clear-"));
  await run(dir, { action: "plan", nodes: [{ id: "a", task: "t", verify: "v" }] });
  await run(dir, { action: "record", node: "a", status: "failed", failure: "boom" });
  const passed = await run(dir, { action: "record", node: "a", status: "verified", replace: true });
  assert.doesNotMatch(passed.text, /last failure: boom/);
});

test("an unreadable graph is refused rather than replaced, so verified state is never silently lost", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pivot-dag-corrupt-"));
  const { mkdir, writeFile } = await import("node:fs/promises");
  await mkdir(join(dir, ".pivot"), { recursive: true });
  await writeFile(join(dir, ".pivot", "graph.json"), "{not json");
  const result = await run(dir, { action: "plan", nodes: [{ id: "a", task: "t", verify: "v" }] });
  assert.equal(result.result.isError, true);
  assert.match(result.text, /not a plan this tool can read/);
});

test("describeGraph on an empty graph tells the coordinator what to do instead of showing nothing", () => {
  assert.match(describeGraph({ nodes: [] }), /Call `graph` with action "plan"/);
});
