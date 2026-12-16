import assert from "node:assert/strict";
import { after, test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type * as Surface from "../src/parts/surface.tsx";
import type * as MarkdownModule from "../src/parts/markdown.tsx";
import { closeLoader, load } from "./tree.ts";

const { LiveViews, reactViews, useStatusEmphasis } = await load<typeof Surface>("parts/surface.tsx");
const { Markdown } = await load<typeof MarkdownModule>("parts/markdown.tsx");
after(closeLoader);

function StatusFlag() {
  const { level, tone } = useStatusEmphasis("ready");
  return createElement("span", { "data-level": level, className: tone }, "완료");
}

test("a Korean alias draws the same badge and level as its English word, and unknown or collided words stay text", () => {
  const catalog = { id: "sample.ko", terms: [
    { key: "Done", role: "prose", level: "ok", aliases: ["완료"] },
    { key: "Needs_you", role: "prose", level: "attention", aliases: ["확인 필요"] },
  ] };
  const text = "{{완료}}이 작업은 {{확인 필요}}합니다. {{없는 말}} `{{완료}}`\n\n```\n{{완료}}\n```";
  const render = (catalogs: unknown) => renderToStaticMarkup(createElement(LiveViews, { catalogs }, createElement(Markdown, { text })));
  const html = render([catalog]);
  assert.equal(html.match(/data-level="ok"/g)?.length, 1);
  assert.equal(html.match(/data-level="attention"/g)?.length, 1);
  assert.match(html, /data-level="ok"[^>]*>.*완료.*<\/strong>/);
  assert.match(html, /data-level="attention"[^>]*>.*확인 필요.*<\/strong>/);
  assert.match(html, /{{없는 말}}/);
  assert.equal(html.match(/{{완료}}/g)?.length, 2);
  assert.equal(render([catalog, catalog]), render([]));
  assert.equal(render([catalog, { id: "other", terms: [{ key: "Keep", role: "prose", level: "ok", aliases: ["완료"] }] }]),
    render([{ ...catalog, terms: [catalog.terms[1]!] }]));
});

test("a status chip takes its level and tone from the same emphasis lookup", () => {
  const catalog = { id: "sample.status", terms: [{ key: "Done", role: "prose", level: "ok" }] };
  const on = renderToStaticMarkup(createElement(LiveViews, { catalogs: [catalog] }, createElement(StatusFlag)));
  assert.match(on, /data-level="ok"/);
  assert.match(on, /class="bg-ok\/10 text-ok"/);
  const off = renderToStaticMarkup(createElement(StatusFlag));
  assert.doesNotMatch(off, /data-level|bg-ok/);
});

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

test("a leveled marker draws any language's word and Pivot's own report markers fall back to their plain label", () => {
  const catalog = { id: "sample.levels", terms: [
    { key: "Done", role: "prose", level: "ok", aliases: ["완료"] },
    { key: "Needs_you", role: "prose", level: "attention", aliases: ["확인 필요"] },
  ] };
  const text = "{{ok:完了}} {{attention:미검증|검증 범위}}";
  const render = (catalogs: unknown) => renderToStaticMarkup(createElement(LiveViews, { catalogs }, createElement(Markdown, { text })));
  const on = render([catalog]);
  assert.equal(on.match(/data-level="ok"/g)?.length, 1);
  assert.match(on, /data-level="ok"[^>]*>.*完了.*<\/strong>/);
  assert.match(on, /data-level="attention"[^>]*>.*미검증.*<\/strong>/);
  assert.doesNotMatch(on, /\{\{/);
  const off = render(undefined);
  assert.match(off, /\{\{ok:完了\}\}/);
  assert.match(off, /검증 범위/);
  assert.doesNotMatch(off, /data-level|attention:미검증/);
  // Outside any view provider, prose still reads the fallback label rather than marker syntax.
  const bare = renderToStaticMarkup(createElement(Markdown, { text }));
  assert.match(bare, /검증 범위/);
  assert.doesNotMatch(bare, /\{\{attention/);
  // A generated section label is bold prose carrying one marker: the badge keeps the bold text around it.
  const labelled = renderToStaticMarkup(createElement(LiveViews, { catalogs: [catalog] },
    createElement(Markdown, { text: "**{{attention:미검증|검증 범위}}** · 남은 일" })));
  assert.match(labelled, /<strong>.*data-level="attention".*미검증.*<\/strong>/);
  assert.match(labelled, / · 남은 일/);
});

test("only actual prose breaks before a marker group; consecutive markers stay together and explicit newlines stay", () => {
  const catalog = { id: "sample.lines", terms: [
    { key: "Done", role: "prose", level: "ok", aliases: ["완료"] },
    { key: "Implemented", role: "prose", level: "work", aliases: ["구현"] },
    { key: "Observed", role: "prose", level: "ok", aliases: ["직접 확인"] },
  ] };
  const text = [
    "가운데 {{완료}} 문장",
    "{{구현}} {{직접 확인}} 설명",
    "앞 문장 {{구현}} {{직접 확인}} 뒤 문장",
    "{{구현}}\n{{직접 확인}} 줄",
    "",
    "**굵게 {{완료}}** 뒤",
  ].join("\n");
  const html = renderToStaticMarkup(createElement(LiveViews, { catalogs: [catalog] }, createElement(Markdown, { text })));
  assert.match(html, /가운데<br\/><strong data-level="ok"[^>]*>.*완료.*<\/strong> 문장/);
  assert.match(html, /<strong data-level="work"[^>]*>.*구현.*<\/strong> <strong data-level="ok"[^>]*>.*직접 확인.*<\/strong> 설명/);
  assert.match(html, /앞 문장<br\/><strong data-level="work"[^>]*>.*구현.*<\/strong> <strong data-level="ok"[^>]*>.*직접 확인.*<\/strong> 뒤 문장/);
  assert.match(html, /<strong data-level="work"[^>]*>.*구현.*<\/strong><br\/><strong data-level="ok"[^>]*>.*직접 확인.*<\/strong> 줄/);
  assert.match(html, /<strong>굵게<br\/><strong data-level="ok"[^>]*>.*완료.*<\/strong><\/strong> 뒤/);
  const auto = renderToStaticMarkup(createElement(LiveViews, { catalogs: [catalog] },
    createElement(Markdown, { text: "{{ok:완료|}} {{구현}} {{직접 확인}} 설명" })));
  assert.match(auto, /<strong data-level="ok"[^>]*>.*완료.*<\/strong> <strong data-level="work"[^>]*>.*구현.*<\/strong> <strong data-level="ok"[^>]*>.*직접 확인.*<\/strong> 설명/);
});

test("a marker-led list item loses its bullet, while a later marker opens a line under the item's bullet", () => {
  const catalog = { id: "sample.list", terms: [
    { key: "Fixed", role: "prose", level: "ok", aliases: ["고침"] },
    { key: "Passed", role: "prose", level: "ok", aliases: ["통과"] },
  ] };
  const text = "- {{고침}} 목록 항목\n- {{고침}} {{통과}} 함께 항목\n- 일반 {{통과}} 항목\n1. {{통과}} 번호 항목";
  const html = renderToStaticMarkup(createElement(LiveViews, { catalogs: [catalog] }, createElement(Markdown, { text })));
  assert.match(html, /<li class="marker-led list-none"><strong data-level="ok"[^>]*>.*고침.*<\/strong> 목록 항목<\/li>/);
  assert.match(html, /<li class="marker-led list-none"><strong data-level="ok"[^>]*>.*고침.*<\/strong> <strong data-level="ok"[^>]*>.*통과.*<\/strong> 함께 항목<\/li>/);
  assert.match(html, /<li>일반<br\/><strong data-level="ok"[^>]*>.*통과.*<\/strong> 항목<\/li>/);
  assert.match(html, /<ol><li class="marker-led list-none"><strong data-level="ok"[^>]*>.*통과.*<\/strong> 번호 항목<\/li><\/ol>/);
});

test("a table keeps its structure and cells with markers open lines without touching code or link source", () => {
  const catalog = { id: "sample.cells", terms: [
    { key: "Done", role: "prose", level: "ok", aliases: ["완료"] },
    { key: "Passed", role: "prose", level: "ok", aliases: ["통과"] },
  ] };
  const text = "| {{완료}} 머리 | 둘째 |\n| --- | --- |\n| 셀 {{통과}} 뒤 | `{{완료}}` [{{완료}}](https://example.org) |";
  const html = renderToStaticMarkup(createElement(LiveViews, { catalogs: [catalog] }, createElement(Markdown, { text })));
  assert.equal((html.match(/<table/g) ?? []).length, 1);
  assert.match(html, /<th[^>]*><strong data-level="ok"[^>]*>.*완료.*<\/strong> 머리<\/th>/);
  assert.match(html, /<td[^>]*>셀<br\/><strong data-level="ok"[^>]*>.*통과.*<\/strong> 뒤<\/td>/);
  assert.match(html, /<td[^>]*><code>{{완료}}<\/code> <a href="https:\/\/example\.org"[^>]*>{{완료}}<\/a><\/td>/);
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
