import assert from "node:assert/strict";
import { after, test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type * as Surface from "../src/parts/surface.tsx";
import type * as MarkdownModule from "../src/parts/markdown.tsx";
import { closeLoader, load } from "./tree.ts";

const { LiveViews, reactViews } = await load<typeof Surface>("parts/surface.tsx");
const { Markdown } = await load<typeof MarkdownModule>("parts/markdown.tsx");
after(closeLoader);

test("only known prose receives emphasis, never code, fenced blocks or nested link text", () => {
  const text = "{{Done}} {{Unknown}} `{{Done}}` [**{{Done}}**](https://example.org)\n\n```\n{{Done}}\n```";
  const catalog = { id: "sample", terms: [{ key: "Done", role: "prose", level: "ok" }] };
  const render = (catalogs: unknown) => renderToStaticMarkup(createElement(LiveViews, { catalogs }, createElement(Markdown, { text })));
  const html = render([catalog]);
  assert.equal(html.match(/data-level="ok"/g)?.length, 1);
  assert.equal(html.match(/{{Done}}/g)?.length, 3);
  assert.match(html, /{{Unknown}}/);
  assert.equal(render([catalog, catalog]), render([]));
  assert.equal(render([{ ...catalog, style: "color:red" }]), render([]));
});

test("an unrelated board renders ordered metrics and rejects a broken tree", () => {
  const reader = reactViews([{ id: "sample.board", terms: [{ key: "board", role: "group" }, { key: "items", role: "list" }, { key: "count", role: "metric", level: "attention" }] }]);
  const tree = { version: "view/1", catalogId: "sample.board", root: "root", fallbackText: "untrusted", nodes: [
    { id: "root", term: "board", children: ["list"] }, { id: "list", term: "items", children: ["b", "a"] },
    { id: "a", term: "count", text: "A" }, { id: "b", term: "count", text: "B" },
  ] };
  const html = renderToStaticMarkup(reader.render(tree, "original"));
  assert.match(html, /<ul><li><strong data-level="attention".*주의 .*B<\/strong><\/li><li>.*A<\/strong><\/li><\/ul>/);
  assert.equal(reader.render({ ...tree, nodes: tree.nodes.slice(0, 3) }, "original"), "original");
});
