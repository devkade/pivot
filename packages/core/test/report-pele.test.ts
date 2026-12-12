import assert from "node:assert/strict";
import test from "node:test";
import { checkReportPicture, readReportPicture } from "../src/report-picture.ts";

const graph = { type: "structure", nodes: [{ id: "a", label: "API" }, { id: "b", label: "DB" }], edges: [{ from: "a", to: "b", label: "query" }] } as const;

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
