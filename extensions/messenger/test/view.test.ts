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

test("an alias reads as its own word in Korean prose and stays source inside code and links", async () => {
  const korean = { id: "sample.ko", terms: [
    { key: "Done", role: "prose", level: "ok", aliases: ["완료"] },
    { key: "Needs_you", role: "prose", level: "attention", aliases: ["확인 필요"] },
  ] } as const;
  const transport = createFakeTransport();
  const channel = createDiscordMessenger({ ...testConfig(), viewCatalogs: () => [korean] }, transport);
  const text = "{{완료}}이 응답은 {{확인 필요}}합니다.\r\n`{{완료}}` [{{확인 필요}}](https://example.org/{{완료}}) {{없는 말}} {{Done}}";
  await channel.send(discordThreadKey(CHANNEL_ID), text, "first");
  assert.equal(transport.messagesIn(CHANNEL_ID)[0]?.content,
    "[완료]이 응답은 [확인 필요]합니다.\r\n`{{완료}}` [{{확인 필요}}](https://example.org/{{완료}}) {{없는 말}} [Done]");
  const collided = { id: "sample.clash", terms: [
    { key: "Done", role: "prose", level: "ok", aliases: ["완료"] },
    { key: "Keep", role: "prose", level: "ok", aliases: ["완료"] },
  ] };
  assert.equal(messageText("{{완료}} {{Done}}", [collided]), "{{완료}} [Done]");
  assert.equal(messageText("{{완료}}", [{ ...korean, terms: [{ ...korean.terms[0]!, aliases: ["완료  확인"] }] }]), "{{완료}}");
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
