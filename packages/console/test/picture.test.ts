// What a Report's picture draws, without a browser: `tree.ts` expands the real component into plain nodes, so this pins
// the diagram shapes, the text fallback, and that a file the page cannot read says so instead of drawing nothing.
import assert from "node:assert/strict";
import { createElement } from "react";
import { after, test } from "node:test";
import type { Picture } from "../src/state/types.ts";
import type * as PictureModule from "../src/parts/picture.tsx";
import { classes, closeLoader, draw, load, only, tagged, walk } from "./tree.ts";

const part = await load<typeof PictureModule>("parts/picture.tsx");
after(closeLoader);

const render = (picture: Picture) => draw(createElement(part.ReportPicture, { picture }));

test("a sequence draws actors and arrows as a diagram, with the text behind a toggle", () => {
  const root = render({
    type: "sequence",
    actors: ["person", "executor"],
    messages: [
      { from: "person", to: "executor", label: "fix the build" },
      { from: "executor", to: "person", label: "ready" },
    ],
  });
  assert.equal(tagged(root, "picture-sequence").length, 1);
  assert.equal(tagged(root, "picture-svg").length, 1);
  assert.match(root.textContent, /person/);
  assert.match(root.textContent, /fix the build/);
  assert.match(only(root, "picture-toggle").textContent, /텍스트로 보기/);
});

test("a structure is a graph: every node, an arrow per edge, and the edges named in the drawing", () => {
  const root = render({
    type: "structure",
    nodes: [
      { id: "person", label: "person" },
      { id: "core", label: "core", group: "server" },
      { id: "db", label: "db", group: "server" },
    ],
    edges: [
      { from: "person", to: "core", label: "asks" },
      { from: "core", to: "db", label: "writes" },
    ],
  });
  assert.equal(tagged(root, "picture-structure").length, 1);
  const svg = only(root, "picture-svg");
  for (const label of ["person", "core", "db"]) assert.match(svg.textContent, new RegExp(label));
  assert.match(svg.textContent, /asks/, "an edge keeps its label in the drawing");
  const arrows = walk(svg).filter((node) => node.tagName === "path" && String(node.getAttribute("markerEnd") ?? "").includes("url(#"));
  assert.equal(arrows.length, 2, "one arrow per edge, and no unconnected boxes");
  assert.equal(only(root, "picture-toggle").textContent, "텍스트로 보기");
});

test("a graph draws a loop for an edge that returns to its own node", () => {
  const root = render({ type: "structure", nodes: [{ id: "worker", label: "worker" }], edges: [{ from: "worker", to: "worker", label: "retries" }] });
  const svg = only(root, "picture-svg");
  const arrows = walk(svg).filter((node) => node.tagName === "path" && node.getAttribute("markerEnd") !== undefined);
  assert.equal(arrows.length, 1, "the loop is drawn as one arrow back to its own node");
  assert.match(svg.textContent, /retries/);
});

test("a cyclic graph leaves no empty layer, so every node still draws", () => {
  // The level pass pushes every node off level 0: `a` sits below `c`, and `b` and `c` below each other. The layout must
  // skip the levels no node landed on instead of reading the hole as a layer (#480).
  const root = render({
    type: "structure",
    nodes: [
      { id: "a", label: "a" },
      { id: "b", label: "b" },
      { id: "c", label: "c" },
    ],
    edges: [
      { from: "b", to: "c" },
      { from: "c", to: "b" },
      { from: "c", to: "a" },
    ],
  });
  const svg = only(root, "picture-svg");
  const arrows = walk(svg).filter((node) => node.tagName === "path" && node.getAttribute("markerEnd") !== undefined);
  assert.equal(arrows.length, 3, "every edge of a cyclic graph is still drawn");
  for (const label of ["a", "b", "c"]) assert.match(svg.textContent, new RegExp(label), `the graph still draws ${label}`);
});

test("a stored structure still draws its columns, so an old Report keeps its picture", () => {
  const root = render({ type: "structure", columns: [["web"], ["api", "worker"], ["postgres"]] });
  assert.equal(tagged(root, "structure-box").length, 4);
  assert.match(root.textContent, /worker/);
});

test("a table keeps every row and cell inside a sideways scroller", () => {
  const root = render({ type: "table", columns: ["one", "two"], rows: [["a", "b"], ["c", "d"]] });
  assert.equal(tagged(root, "tablewrap").length, 1);
  assert.equal(tagged(root, "tableblock").length, 1);
  assert.equal(root.textContent.match(/[abcd]/g)?.length, 4);
});

test("table cells render safe Markdown links, bare URLs, code and emphasis without injecting HTML", () => {
  const root = render({ type: "table", columns: ["Source"], rows: [
    ["[PR](https://example.org/pr/1) and https://example.org/bare"],
    ["`path.ts` and **fixed**"],
    ['<img src=x onerror="alert(1)"><script>alert(1)</script> [unsafe](javascript:alert%281%29)'],
  ] });
  const nodes = walk(root);
  const links = nodes.filter((node) => node.tagName === "a");
  assert.deepEqual(links.map((node) => node.getAttribute("href")), ["https://example.org/pr/1", "https://example.org/bare"]);
  for (const link of links) assert.equal(link.getAttribute("rel"), "noopener noreferrer");
  assert.ok(nodes.some((node) => node.tagName === "code" && node.textContent === "path.ts"));
  assert.ok(nodes.some((node) => node.tagName === "strong" && node.textContent === "fixed"));
  assert.equal(nodes.filter((node) => node.tagName === "img" || node.tagName === "script").length, 0);
  assert.match(root.textContent, /<img src=x/);
});

test("table cell formatting never embeds images or block diagrams", () => {
  const root = render({ type: "table", columns: ["Notes"], rows: [["![remote](https://example.org/shot.png) **![local](/private/shot.png)** [![nested](data:image/png;base64,AAAA)](https://example.org/source)"], ["```mermaid\nflowchart LR\nA-->B\n```"]] });
  assert.equal(walk(root).filter((node) => node.tagName === "img" || node.tagName === "svg").length, 0);
  assert.match(root.textContent, /remote.*local.*nested/s);
  assert.equal(tagged(root, "code-block").length, 0);
});

test("table rows carry the column labels for their compact card view", () => {
  const root = render({ type: "table", columns: ["Step", "Result"], rows: [["build", "pass"], ["test", "pass"]] });
  assert.deepEqual(tagged(root, "table-cell-label").map((node) => node.textContent), ["Step", "Result", "Step", "Result"]);
  assert.deepEqual(tagged(root, "table-cell-value").map((node) => node.textContent), ["build", "pass", "test", "pass"]);
});

test("a chart draws an SVG with its series and offers the values as a table", () => {
  const root = render({
    type: "chart",
    variant: "bar",
    title: "Runs per day",
    yLabel: "runs",
    categories: ["Mon", "Tue"],
    series: [
      { name: "pass", values: [3, 5] },
      { name: "fail", values: [1, 0] },
    ],
  });
  assert.equal(tagged(root, "picture-chart").length, 1);
  assert.equal(tagged(root, "picture-svg").length, 1);
  assert.match(root.textContent, /pass/);
  assert.match(root.textContent, /fail/);
  assert.match(root.textContent, /Mon/);
  assert.match(only(root, "picture-toggle").textContent, /표로 보기/);
});

test("a tree and a diff carry their line tones", () => {
  const root = render({ type: "tree", lines: ["  src", "+ added.ts", "- removed.ts", "~ changed.ts"] });
  const tones = tagged(root, "picture-line").map((node) => classes(node.className).sort().join(" "));
  assert.ok(tones.some((name) => name.includes("add")));
  assert.ok(tones.some((name) => name.includes("del")));
  assert.ok(tones.some((name) => name.includes("mod")));
});

test("a mermaid picture shows its source until the renderer has an SVG", () => {
  const root = render({ type: "mermaid", source: "flowchart LR\nA-->B" });
  assert.match(root.textContent, /flowchart LR/);
  assert.equal(tagged(root, "picture-mermaid").length, 1);
});

test("a picture type outside the nine is named instead of vanishing", () => {
  const root = render({ type: "holo", lines: [] } as unknown as Picture);
  assert.match(root.textContent, /holo/);
  assert.match(root.textContent, /표시할 수 없는 그림입니다/);
});

test("a refused picture marker names its kind instead of choosing that kind's renderer", () => {
  // A known kind in an old representation has no data for its renderer; the marker must route to the note.
  const root = render({ type: "unreadable", kind: "tree" } as unknown as Picture);
  assert.match(root.textContent, /표시할 수 없는 그림입니다 \(tree\)/);
  assert.equal(tagged(root, "picture-line").length, 0, "the tree renderer did not run on a payload without lines");
});

test("a Markdown file picture is a compact link to a separate console document, not an embedded reader", () => {
  const root = draw(createElement(part.ReportPicture, { picture: { type: "file", kind: "markdown", path: "docs/rig #1.md" }, ticketId: "T1" }));
  const link = walk(root).find((node) => node.tagName === "a");
  assert.equal(link?.getAttribute("href"), "#/document/T1/docs%2Frig%20%231.md");
  assert.match(root.textContent, /docs\/rig #1.md/);
  assert.equal(tagged(root, "file-markdown").length, 0);
  assert.doesNotMatch(root.textContent, /파일을 열 수 없습니다|파일을 읽는 중/);
});

test("a file picture says it cannot read one when the page has no reader", () => {
  const root = render({ type: "file", path: "out/report.html", kind: "html" });
  assert.match(root.textContent, /out\/report\.html/);
  assert.match(root.textContent, /파일을 열 수 없습니다/);
});
