import assert from "node:assert/strict";
import { test } from "node:test";
import type { ReportPicture } from "@pivot/extension-api";
import { CoreError } from "../src/index.ts";
import { checkReportPicture, readReportPicture } from "../src/report-picture.ts";

const accepts = (value: unknown): ReportPicture => checkReportPicture(value);
const refuses = (value: unknown): string => {
  try {
    checkReportPicture(value);
  } catch (error) {
    assert.ok(error instanceof CoreError, "a refused picture is invalid_input");
    assert.equal(error.code, "invalid_input");
    return error.message;
  }
  throw new Error(`accepted a picture it should refuse: ${JSON.stringify(value)}`);
};

test("every kind a Report may draw round-trips", () => {
  const sequence = { type: "sequence", actors: ["a", "b"], messages: [{ from: "a", to: "b", label: "ask" }, { from: "b", to: "b", label: "think" }] } as const;
  assert.deepEqual(accepts(sequence), sequence);
  const graph = { type: "structure", nodes: [{ id: "web", label: "web" }, { id: "api", label: "api", group: "server" }], edges: [{ from: "web", to: "api", label: "calls" }] } as const;
  assert.deepEqual(readReportPicture(graph), graph);
  assert.deepEqual(accepts({ type: "pele", source: "flowchart LR\nA-->B" }), { type: "pele", source: "flowchart LR\nA-->B" });
  assert.deepEqual(accepts({ type: "tree", lines: ["+ a.ts"] }), { type: "tree", lines: ["+ a.ts"] });
  assert.deepEqual(accepts({ type: "code", lines: ["$ pnpm test", "", "pass 821"] }), { type: "code", lines: ["$ pnpm test", "", "pass 821"] }, "a blank output line is kept");
  assert.deepEqual(accepts({ type: "file", path: "out/report.html", kind: "html" }), { type: "file", path: "out/report.html", kind: "html" });
  assert.deepEqual(
    accepts({ type: "chart", variant: "bar", categories: ["a", "b"], series: [{ name: "runs", values: [1, 2] }] }),
    { type: "chart", variant: "bar", categories: ["a", "b"], series: [{ name: "runs", values: [1, 2] }] },
  );
  assert.deepEqual(
    accepts({ type: "chart", variant: "scatter", xLabel: "t", series: [{ name: "p", points: [{ x: 1, y: 2 }] }] }),
    { type: "chart", variant: "scatter", xLabel: "t", series: [{ name: "p", points: [{ x: 1, y: 2 }] }] },
  );
});

test("video evidence is a relative file reference, including when a stored Report reopens", () => {
  for (const path of [".scratch/clip.mp4", "evidence/clip.webm"]) {
    const picture = { type: "file", path, kind: "video" };
    assert.deepEqual(accepts(picture), picture);
    assert.deepEqual(readReportPicture(picture), picture);
  }
  assert.match(refuses({ type: "file", path: "../clip.mp4", kind: "video" }), /inside/);
  assert.match(refuses({ type: "file", path: "/clip.mp4", kind: "video" }), /relative/);
});

test("stored graph bounds and references are validated independently of authoring", () => {
  const nodes = [{ id: "a", label: "A" }, { id: "b", label: "B" }];
  assert.equal(readReportPicture({ type: "structure", nodes, edges: [{ from: "a", to: "c" }] }), undefined);
  assert.equal(readReportPicture({ type: "structure", nodes: [nodes[0], nodes[0]], edges: [{ from: "a", to: "a" }] }), undefined);
  assert.equal(readReportPicture({ type: "structure", nodes, edges: [] }), undefined);
  assert.equal(readReportPicture({ type: "structure", nodes: Array.from({ length: 33 }, (_, index) => ({ id: `n${index}`, label: "n" })), edges: [{ from: "n0", to: "n1" }] }), undefined);
  const loop = { type: "structure", nodes, edges: [{ from: "a", to: "a", label: "retries" }] };
  assert.deepEqual(readReportPicture(loop), loop);
  assert.match(refuses(loop), /pele/);
  assert.match(refuses({ type: "structure", columns: [["api"]] }), /pele/);
});

test("a stored columns structure keeps rendering, and stays out of a new Report", () => {
  assert.deepEqual(readReportPicture({ type: "structure", columns: [["api"], ["db"]] }), { type: "structure", columns: [["api"], ["db"]] });
  assert.equal(readReportPicture({ type: "structure", columns: [] }), undefined, "an empty stored columns structure is dropped, not thrown");
});

test("a sequence message must name an actor the picture lists", () => {
  const error = refuses({ type: "sequence", actors: ["a"], messages: [{ from: "a", to: "b", label: "x" }] });
  assert.match(error, /not in actors/);
});

test("a chart needs one value per category, and a scatter series carries points instead", () => {
  assert.match(refuses({ type: "chart", variant: "line", categories: ["a", "b"], series: [{ name: "s", values: [1] }] }), /one value per category/);
  assert.match(refuses({ type: "chart", variant: "scatter", series: [{ name: "s", values: [1, 2] }] }), /points/);
  assert.match(refuses({ type: "chart", variant: "bar", series: [{ name: "s", values: [1] }] }), /categories/);
  assert.match(refuses({ type: "chart", variant: "bar", categories: ["a"], series: [{ name: "s", values: [Number.NaN] }] }), /number/);
});

test("a stored table row has one cell per column", () => {
  assert.equal(readReportPicture({ type: "table", columns: ["a", "b"], rows: [["1"]] }), undefined);
});

test("a file path stays inside the Ticket's folder", () => {
  assert.match(refuses({ type: "file", path: "/etc/passwd", kind: "html" }), /relative/);
  assert.match(refuses({ type: "file", path: "out/../../secret", kind: "markdown" }), /inside/);
  assert.match(refuses({ type: "file", path: "C:\\Windows\\x", kind: "html" }), /relative/);
  assert.match(refuses({ type: "file", path: "a.txt", kind: "text" }), /kind/);
});

test("an unknown kind, an empty picture and an oversized value are refused at report time", () => {
  assert.match(refuses({ type: "gantt", lines: ["x"] }), /expected one of/);
  assert.match(refuses({ type: "tree", lines: [] }), /at least/);
  assert.match(refuses({ type: "pele", source: "" }), /at least 1/);
  assert.match(refuses({ type: "pele", source: "x".repeat(20_001) }), /at most 20000/);
  assert.match(refuses(null), /object/);
  assert.equal(readReportPicture({ type: "gantt", lines: ["x"] }), undefined, "a stored picture this core cannot read is dropped, not thrown");
  assert.deepEqual(readReportPicture({ type: "mermaid", source: "A-->B" }), { type: "mermaid", source: "A-->B" });
});
