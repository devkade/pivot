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
  assert.deepEqual(accepts({ type: "table", columns: ["a", "b"], rows: [["1", "2"]] }), { type: "table", columns: ["a", "b"], rows: [["1", "2"]] });
  assert.deepEqual(accepts({ type: "structure", columns: [["api"], ["db", "cache"]] }), { type: "structure", columns: [["api"], ["db", "cache"]] });
  assert.deepEqual(accepts({ type: "mermaid", source: "flowchart LR\nA-->B" }), { type: "mermaid", source: "flowchart LR\nA-->B" });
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

test("a table row has one cell per column", () => {
  assert.match(refuses({ type: "table", columns: ["a", "b"], rows: [["1"]] }), /row 0/);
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
  assert.match(refuses({ type: "mermaid", source: "" }), /at least 1/);
  assert.match(refuses({ type: "mermaid", source: "x".repeat(20_001) }), /at most 20000/);
  assert.match(refuses(null), /object/);
  assert.equal(readReportPicture({ type: "gantt", lines: ["x"] }), undefined, "a stored picture this core cannot read is dropped, not thrown");
  assert.deepEqual(readReportPicture({ type: "mermaid", source: "A-->B" }), { type: "mermaid", source: "A-->B" });
});
