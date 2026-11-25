import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { describeGraph, graphTool } from "../src/tool.ts";
import { readGraph } from "@pivot/extension-api";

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

const scoped = [{ ...nodes[0], scope: "only db/ ; not the UI" }, nodes[1]];

test("scope is stored, shown in status, and an empty one is refused", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pivot-dag-scope-"));
  assert.equal((await run(dir, { action: "plan", items, nodes: [{ ...nodes[0], scope: " " }, nodes[1]] })).result.isError, true);
  await run(dir, { action: "plan", items, nodes: scoped });
  const read = await readGraph(dir);
  assert.equal(read.kind === "graph" && read.graph.nodes[0]?.scope, "only db/ ; not the UI");
  assert.match((await run(dir, { action: "status" })).text, /scope: only db\/ ; not the UI/);
});

test("update refuses an unknown node and a missing graph", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pivot-dag-update-refuse-"));
  const none = await run(dir, { action: "update", node: "schema", status: "claimed" });
  assert.equal(none.result.isError, true);
  assert.match(none.text, /no graph/);
  await run(dir, { action: "plan", items, nodes });
  const unknown = await run(dir, { action: "update", node: "nope", status: "claimed" });
  assert.equal(unknown.result.isError, true);
  assert.match(unknown.text, /no node "nope"/);
  assert.equal((await run(dir, { action: "update", node: "schema" })).result.isError, true);
  assert.equal(existsSync(join(dir, ".pivot", "progress.json")), false);
});

test("update accepts each status, shows it in status, and writes outside graph.json", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pivot-dag-update-"));
  await run(dir, { action: "plan", items, nodes });
  const graphBefore = await readFile(join(dir, ".pivot", "graph.json"), "utf8");
  for (const status of ["pending", "in_progress", "claimed", "failed"]) {
    const done = await run(dir, { action: "update", node: "schema", status });
    assert.equal(done.result.isError, undefined, status);
  }
  await run(dir, { action: "update", node: "schema", status: "claimed", artifact: "db/schema.sql", note: "ran it" });
  assert.equal(await readFile(join(dir, ".pivot", "graph.json"), "utf8"), graphBefore);
  assert.match(await readFile(join(dir, ".pivot", "progress.json"), "utf8"), /"artifact": "db\/schema.sql"/);
  const { text } = await run(dir, { action: "status" });
  assert.match(text, /progress \(a claim, not a verdict\): claimed, artifact: db\/schema.sql, note: ran it/);
  assert.match(text, /progress \(a claim, not a verdict\): pending/);
});

test("update keeps the artifact and note it is not given, so a later status change does not erase what delegate recorded", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pivot-dag-update-keep-"));
  await run(dir, { action: "plan", items, nodes });
  await run(dir, { action: "update", node: "schema", status: "claimed", artifact: "db/schema.sql", note: "builder: all tests pass" });
  await run(dir, { action: "update", node: "schema", status: "claimed" });
  const kept = JSON.parse(await readFile(join(dir, ".pivot", "progress.json"), "utf8")).schema;
  assert.deepEqual(kept, { status: "claimed", artifact: "db/schema.sql", note: "builder: all tests pass" });
  await run(dir, { action: "update", node: "schema", status: "in_progress", note: "fixing review note" });
  const changed = JSON.parse(await readFile(join(dir, ".pivot", "progress.json"), "utf8")).schema;
  assert.deepEqual(changed, { status: "in_progress", artifact: "db/schema.sql", note: "fixing review note" });
});

test("a re-plan keeps progress of unchanged nodes and resets a changed node and its dependents", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pivot-dag-replan-"));
  const three = [...nodes, { id: "docs", serves: ["2"], scenario: "read it", passCondition: "it is there", expectedEvidence: "file" }];
  await run(dir, { action: "plan", items, nodes: three });
  for (const node of ["schema", "ui", "docs"]) await run(dir, { action: "update", node, status: "claimed", artifact: `${node}.out` });
  const changed = three.map((node) => (node.id === "schema" ? { ...node, passCondition: "the row reads back with its id" } : node));
  const replanned = await run(dir, { action: "plan", items, nodes: changed, reason: "tighter pass condition" });
  assert.equal(replanned.result.isError, undefined);
  const progress = JSON.parse(await readFile(join(dir, ".pivot", "progress.json"), "utf8"));
  assert.deepEqual(Object.keys(progress), ["docs"]);
  assert.equal(progress.docs.artifact, "docs.out");
  assert.match(replanned.text, /- schema:[^]*progress \(a claim, not a verdict\): pending\n- ui:[^]*pending\n- docs:[^]*claimed, artifact: docs.out/);
});

test("an unreadable progress file is refused rather than replaced", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pivot-dag-progress-corrupt-"));
  await run(dir, { action: "plan", items, nodes });
  await writeFile(join(dir, ".pivot", "progress.json"), "{not json");
  const result = await run(dir, { action: "update", node: "schema", status: "claimed" });
  assert.equal(result.result.isError, true);
  assert.match(result.text, /progress file/);
});

test("parallel updates on different nodes all land and the progress file stays valid", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pivot-dag-parallel-"));
  const many = Array.from({ length: 12 }, (_, index) => ({ id: `n${index}`, serves: ["1"], scenario: "s", passCondition: "p", expectedEvidence: "e" }));
  await run(dir, { action: "plan", items: [{ id: "1", text: "all" }], nodes: many });
  const results = await Promise.all(many.map((node) => run(dir, { action: "update", node: node.id, status: "claimed", note: node.id })));
  assert.deepEqual(results.filter(({ result }) => result.isError === true).map(({ text }) => text), []);
  const stored = JSON.parse(await readFile(join(dir, ".pivot", "progress.json"), "utf8")) as Record<string, { status: string }>;
  assert.deepEqual(Object.keys(stored).sort(), many.map((node) => node.id).sort());
  assert.ok(Object.values(stored).every((entry) => entry.status === "claimed"));
});

test("parallel plans do not race on graph.json: each is applied whole, in order", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pivot-dag-parallel-plan-"));
  await run(dir, { action: "plan", items, nodes });
  const results = await Promise.all([1, 2, 3, 4].map((round) => run(dir, { action: "plan", items, nodes, reason: `round ${round}` })));
  assert.deepEqual(results.filter(({ result }) => result.isError === true).map(({ text }) => text), []);
  const read = await readGraph(dir);
  assert.equal(read.kind === "graph" && read.graph.changes.length, 4);
});
