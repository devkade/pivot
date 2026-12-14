import assert from "node:assert/strict";
import { test } from "node:test";
import { createDiscordMessenger, discordThreadKey } from "../src/index.ts";
import { messageText, textViews } from "../src/view.ts";
import { CHANNEL_ID, createFakeTransport, testConfig } from "./fake-transport.ts";

const catalog = { id: "sample", terms: [{ key: "Done", role: "prose", level: "ok" }] } as const;

test("delivery preserves source outside known prose, including identical words inside code and links", async () => {
  const transport = createFakeTransport();
  const channel = createDiscordMessenger({ ...testConfig(), viewCatalogs: () => [catalog] }, transport);
  const untouched = ["`{{Done}}` `` `{{Done}}` ``", "[**{{Done}}**](https://example.org/{{Done}})", "[{{Done}}][ref]", "", "[ref]: https://example.org", "", "~~~ts", "{{Done}}", "~~~", "{{Unknown}} {{{Done}}}"].join("\r\n");
  const text = `{{Done}}\r\n${untouched}\r\n**{{done}}**`;
  await channel.send(discordThreadKey(CHANNEL_ID), text, "first");
  assert.equal(transport.messagesIn(CHANNEL_ID)[0]?.content, `[Done]\r\n${untouched}\r\n**[done]**`);
  for (const catalogs of [[], [catalog, catalog], [{ ...catalog, terms: [{ key: "Done", role: "prose", level: "other" }] }]]) {
    assert.equal(messageText(text, catalogs), text);
  }
});

test("an unrelated board renders ordered metrics and falls back whole on a dangling reference", () => {
  const reader = textViews([{ id: "sample.board", terms: [{ key: "board", role: "group" }, { key: "items", role: "list" }, { key: "count", role: "metric", level: "attention" }] }]);
  const tree = { version: "view/1", catalogId: "sample.board", root: "root", fallbackText: "untrusted", nodes: [
    { id: "root", term: "board", children: ["list"] }, { id: "list", term: "items", children: ["b", "a"] },
    { id: "a", term: "count", text: "A" }, { id: "b", term: "count", text: "B" },
  ] };
  assert.equal(reader.render(tree, "original"), "- 주의 — B\n- 주의 — A");
  assert.equal(reader.render({ ...tree, nodes: tree.nodes.slice(0, 3) }, "original"), "original");
});
