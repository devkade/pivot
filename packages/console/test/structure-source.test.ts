import assert from "node:assert/strict";
import test from "node:test";
import { render } from "pele";
import { structureSource, structureText } from "../src/parts/structure-source.ts";

test("stored graphs preserve groups, isolated nodes, parallel edges and self-loops in Pele", () => {
  const source = structureSource({ nodes: [{ id: "end", label: "API", group: "Server" }, { id: "bad id", label: "DB" }, { id: "alone", label: "Alone" }], edges: [{ from: "end", to: "bad id", label: "query" }, { from: "end", to: "bad id", label: "write" }, { from: "end", to: "end", label: "retry" }] });
  const { svg } = render(source);
  for (const label of ["API", "Server", "DB", "Alone", "query", "write", "retry"]) assert.ok(svg.includes(label));
  assert.match(source, /n0 -->\|"retry"\| n0/);
});

test("stored labels cannot inject Mermaid declarations", () => {
  const source = structureSource({ nodes: [{ id: "x", label: 'a"]\nclick x "javascript:alert(1)"\n%%{init: {}}%%<img>&#34;|', group: 'a"\nend' }], edges: [{ from: "x", to: "x", label: 'x"|\nB --> C' }] });
  assert.equal(source.split("\n").length, 5);
  const { svg } = render(source);
  assert.equal((svg.match(/class="pele-node(?:[" ])/g) ?? []).length, 1, "the label cannot add nodes");
  assert.equal((svg.match(/class="pele-edge(?:[" ])/g) ?? []).length, 1, "the label cannot add edges");
  assert.ok(!source.includes("<img>"));
});

test("stored labels preserve literal Markdown and directive syntax", () => {
  const literal = "`**bold**` %%{init: {'theme':'dark'}}%%";
  const { svg } = render(structureSource({ nodes: [{ id: "x", label: literal }], edges: [] }));
  assert.ok(svg.includes("`**bold**`"), "backticks do not enable Markdown labels");
  assert.ok(svg.includes("%%{init:"), "percent signs do not become directives");
});

test("stored text remains a readable label edge list, including punctuation", () => {
  const graph = { nodes: [{ id: "x", label: 'person "A"' }, { id: "y", label: "core" }], edges: [{ from: "x", to: "y", label: "asks" }] };
  assert.equal(structureText(graph), 'person "A" → core: asks');
  assert.equal(structureText({ ...graph, edges: [] }), 'person "A"\ncore');
});
