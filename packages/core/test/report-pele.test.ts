import assert from "node:assert/strict";
import test from "node:test";
import { checkReportPicture, readReportPicture } from "../src/report-picture.ts";

const graph = { type: "structure", nodes: [{ id: "a", label: "API" }, { id: "b", label: "DB" }], edges: [{ from: "a", to: "b", label: "query" }] } as const;

// The source a Report carried in a dev instance, drawn there as its own text with "다이어그램을 그릴 수 없어 원문을 보여줍니다.": a pipe edge label carries a parenthesis without quotes, which Pele's parser
// refuses, as Mermaid's own grammar does.
const undrawable = `flowchart LR
  main["host/main.ts"] -->|startHotReload| hot["hot-reload.ts"]
  hot -->|watch (new, optional)| observe["observe.ts observeFiles"]
  observe -->|absent: platformWatch| fs["fs.watch on the file's directory (unchanged)"]`;

test("new diagrams carry Pele source, while old graph and Mermaid reports still reopen", () => {
  const picture = { type: "pele", source: "flowchart LR\nA --> B" } as const;
  assert.deepEqual(checkReportPicture(picture), picture);
  assert.deepEqual(readReportPicture(graph), graph);
  assert.deepEqual(readReportPicture({ type: "mermaid", source: picture.source }), { type: "mermaid", source: picture.source });
  assert.deepEqual(readReportPicture({ type: "structure", columns: [["API"], ["DB"]] }), { type: "structure", columns: [["API"], ["DB"]] });
  assert.throws(() => checkReportPicture(graph), /pele/);
  assert.throws(() => checkReportPicture({ type: "structure", columns: [["API"]] }), /pele/);
});

test("stored graph validation still rejects dangling edges and duplicate IDs", () => {
  assert.equal(readReportPicture({ ...graph, edges: [{ from: "a", to: "missing" }] }), undefined);
  assert.equal(readReportPicture({ ...graph, nodes: [graph.nodes[0], graph.nodes[0]] }), undefined);
});

// A diagram the reader's renderer cannot parse used to be accepted here and fail only where a person read it, as the
// source text under a note saying so. The author is told instead, naming the line and the fix.
test("a diagram the reader cannot draw is refused where its author can fix it", () => {
  assert.throws(() => checkReportPicture({ type: "pele", source: undrawable }), /line 3[\s\S]*quote an edge label/);
  const quoted = undrawable.replace("|watch (new, optional)|", '|"watch (new, optional)"|');
  assert.deepEqual(checkReportPicture({ type: "pele", source: quoted }), { type: "pele", source: quoted });
  assert.throws(() => checkReportPicture({ type: "pele", source: "this is not a diagram" }), /names no diagram type/);
});

test("a stored diagram keeps its source even when the renderer cannot draw it", () => {
  assert.deepEqual(readReportPicture({ type: "pele", source: undrawable }), { type: "pele", source: undrawable });
});

// The kinds the console's own renderer draws (report-pele.e2e.test.ts) pass the check a new picture goes through, so
// the refusal only ever catches a source nothing could have drawn.
test("every diagram kind a Report carries passes the check its reader draws with", () => {
  const sources = ["flowchart LR\n  A --> B", "sequenceDiagram\nAlice->>Bob: request", "classDiagram\nClient --> Server", "stateDiagram-v2\n[*] --> Idle", "sankey-beta\nA,B,10\nB,C,8"];
  for (const source of sources) assert.deepEqual(checkReportPicture({ type: "pele", source }), { type: "pele", source }, source.split("\n")[0]);
});
