import assert from "node:assert/strict";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { describeGraph, graphTool } from "../src/index.ts";
import { readGraph } from "../src/graph.ts";

const run = async (workDir: string, args: unknown) => {
  const tool = graphTool(() => workDir);
  const execute = tool.execute as unknown as (a: unknown) => Promise<{ output: readonly { text?: string }[]; isError?: boolean }>;
  const result = await execute(args);
  return { result, text: result.output[0]?.text ?? "" };
};

const items = [{ id: "1", text: "store it" }, { id: "2", text: "show it" }];
const nodes = [
  { id: "schema", serves: ["1"], scenario: "insert a row", passCondition: "the row reads back", expectedEvidence: "test output" },
  { id: "ui", serves: ["2"], scenario: "open the page", passCondition: "the row is listed", expectedEvidence: "screenshot", dependsOn: ["schema"] },
];

test("plan writes a valid graph and refuses an invalid one without touching the file", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pivot-dag-tool-"));
  const bad = await run(dir, { action: "plan", items, nodes: [{ ...nodes[0], dependsOn: ["missing"] }] });
  assert.equal(bad.result.isError, true);
  assert.match(bad.text, /not in the graph/);
  assert.match(bad.text, /item "2" is served by no node/);
  assert.deepEqual(await readGraph(dir), { kind: "none" });

  const good = await run(dir, { action: "plan", items, nodes });
  assert.equal(good.result.isError, undefined);
  assert.match(good.text, /Plan written/);
  const read = await readGraph(dir);
  assert.equal(read.kind === "graph" && read.graph.nodes.length, 2);
});

test("plan needs both items and nodes", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pivot-dag-need-"));
  assert.equal((await run(dir, { action: "plan", nodes })).result.isError, true);
  assert.equal((await run(dir, { action: "plan", items })).result.isError, true);
});

test("replacing an existing graph without a reason is refused, with one it is recorded", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pivot-dag-reason-"));
  await run(dir, { action: "plan", items, nodes });
  const refused = await run(dir, { action: "plan", items, nodes: nodes.slice(0, 1).map((n) => ({ ...n, serves: ["1", "2"] })) });
  assert.equal(refused.result.isError, true);
  assert.match(refused.text, /needs a `reason`/);
  const blank = await run(dir, { action: "plan", items, nodes, reason: "  " });
  assert.equal(blank.result.isError, true);

  const first = await run(dir, { action: "plan", items, nodes: nodes.slice(0, 1).map((n) => ({ ...n, serves: ["1", "2"] })), reason: "merged the nodes" });
  assert.equal(first.result.isError, undefined);
  const second = await run(dir, { action: "plan", items, nodes, reason: "split them again" });
  assert.equal(second.result.isError, undefined);
  const read = await readGraph(dir);
  assert.deepEqual(read.kind === "graph" && read.graph.changes, [{ reason: "merged the nodes" }, { reason: "split them again" }]);
  assert.match((await run(dir, { action: "status" })).text, /1\. merged the nodes\n2\. split them again/);
});

test("a cycle in the plan is refused with the loop named", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pivot-dag-cycle-"));
  const { result, text } = await run(dir, {
    action: "plan",
    items: [items[0]],
    nodes: [{ ...nodes[0], dependsOn: ["ui"] }, { ...nodes[1], serves: ["1"] }],
  });
  assert.equal(result.isError, true);
  assert.match(text, /cycle/);
});

test("status describes items, nodes, what each serves and recorded changes", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pivot-dag-status-"));
  await run(dir, { action: "plan", items, nodes: [nodes[0], { ...nodes[1], assumption: "the page is plain HTML" }] });
  const { text } = await run(dir, { action: "status" });
  assert.match(text, /2 item\(s\), 2 node\(s\)/);
  assert.match(text, /- 2: show it/);
  assert.match(text, /- ui: serves 2; after schema; assumes: the page is plain HTML/);
  assert.match(text, /pass: the row is listed/);
});

test("an unreadable graph is refused rather than replaced", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pivot-dag-corrupt-"));
  await mkdir(join(dir, ".pivot"), { recursive: true });
  await writeFile(join(dir, ".pivot", "graph.json"), "{not json");
  const result = await run(dir, { action: "plan", items, nodes, reason: "x" });
  assert.equal(result.result.isError, true);
  assert.match(result.text, /not a criteria graph this tool can read/);
});

test("describeGraph on an empty graph tells the coordinator what to do", () => {
  assert.match(describeGraph({ items: [], nodes: [], changes: [] }), /Call `graph` with action "plan"/);
});
