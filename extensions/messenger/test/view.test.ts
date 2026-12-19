import assert from "node:assert/strict";
import { test } from "node:test";
import { createDiscordMessenger, discordThreadKey } from "../src/index.ts";
import { messageText, textViews } from "../src/view.ts";
import { CHANNEL_ID, createFakeTransport, testConfig } from "./fake-transport.ts";

const catalog = { id: "sample", terms: [{ key: "Done", role: "prose", level: "ok" }] } as const;

test("delivery keeps emphasis in one- and multi-column table rows (#776)", async () => {
  const transport = createFakeTransport();
  const channel = createDiscordMessenger(testConfig({ viewCatalogs: () => [catalog] }), transport);
  const text = "| Status |\n| --- |\n| Before {{Done}} after |\n\n| State |\n| :---: |\n| **{{Done}}** |\n\nName | Status\n:--- | ---:\nA | Before {{Done}} after";
  await channel.send(discordThreadKey(CHANNEL_ID), text, "tables");
  assert.deepEqual(transport.messagesIn(CHANNEL_ID).map(message => message.content), [text.replaceAll("{{Done}}", "[Done]")]);
});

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
    "[완료]이 응답은\r\n[확인 필요]합니다.\r\n`{{완료}}` [{{확인 필요}}](https://example.org/{{완료}}) {{없는 말}}\r\n[Done]");
  const collided = { id: "sample.clash", terms: [
    { key: "Done", role: "prose", level: "ok", aliases: ["완료"] },
    { key: "Keep", role: "prose", level: "ok", aliases: ["완료"] },
  ] };
  assert.equal(messageText("{{완료}} {{Done}}", [collided]), "{{완료}}\n[Done]");
  assert.equal(messageText("{{완료}}", [{ ...korean, terms: [{ ...korean.terms[0]!, aliases: ["완료  확인"] }] }]), "{{완료}}");
});

test("a leveled marker reads in any language, and Pivot's own report markers fall back to the plain label without a catalog", async () => {
  const levels = { id: "sample.levels", terms: [
    { key: "Done", role: "prose", level: "ok", aliases: ["완료"] },
    { key: "Needs_you", role: "prose", level: "attention", aliases: ["확인 필요"] },
  ] } as const;
  const transport = createFakeTransport();
  const channel = createDiscordMessenger({ ...testConfig(), viewCatalogs: () => [levels] }, transport);
  const text = "{{ok:完了}} {{attention:未検証}}\r\n{{attention:미검증|검증 범위}} **{{attention:결정 필요|다음 판단}}** · 지금 병합";
  await channel.send(discordThreadKey(CHANNEL_ID), text, "first");
  assert.equal(transport.messagesIn(CHANNEL_ID)[0]?.content, "[完了] [未検証]\r\n[미검증] **[결정 필요]** · 지금 병합");
  // With the extension off, the same stored text reads the plain labels it showed before.
  assert.equal(messageText(text, []), "{{ok:完了}} {{attention:未検証}}\r\n검증 범위 **다음 판단** · 지금 병합");
  assert.equal(messageText("`{{attention:미검증|검증 범위}}` {{attention:미검증|검증 범위}}", [levels]), "`{{attention:미검증|검증 범위}}`\n[미검증]");
});

test("each drawn marker opens a line as first visible content, list dashes step aside, and source stays protected", async () => {
  const words = { id: "sample.words", terms: [
    { key: "Done", role: "prose", level: "ok", aliases: ["완료"] },
    { key: "Fixed", role: "prose", level: "ok", aliases: ["고침"] },
    { key: "Passed", role: "prose", level: "ok", aliases: ["통과"] },
    { key: "Implemented", role: "prose", level: "work", aliases: ["구현"] },
    { key: "Observed", role: "prose", level: "ok", aliases: ["직접 확인"] },
  ] } as const;
  const transport = createFakeTransport();
  const channel = createDiscordMessenger({ ...testConfig(), viewCatalogs: () => [words] }, transport);
  const text = [
    "- {{고침}} 목록 항목",
    "- {{구현}} {{직접 확인}} 설명",
    "1. {{통과}} 번호 항목",
    "가운데 {{완료}} 문장",
    "{{구현}} {{직접 확인}} 설명",
    "앞 문장 {{구현}} {{직접 확인}} 뒤 문장",
    "- 일반 {{통과}} 항목",
    "`{{완료}}` [{{완료}}](https://example.org) **굵게 {{완료}}**",
    "",
    "| 항목 | 결과 |",
    "| --- | --- |",
    "| {{완료}} 표 | 셀 {{통과}} 뒤 |",
  ].join("\n");
  await channel.send(discordThreadKey(CHANNEL_ID), text, "lines");
  assert.equal(transport.messagesIn(CHANNEL_ID)[0]?.content, [
    "[고침] 목록 항목",
    "[구현] [직접 확인] 설명",
    "[통과] 번호 항목",
    "가운데\n[완료] 문장",
    "[구현] [직접 확인] 설명",
    "앞 문장\n[구현] [직접 확인] 뒤 문장",
    "- 일반\n[통과] 항목",
    "`{{완료}}` [{{완료}}](https://example.org) **굵게\n[완료]**",
    "",
    "| 항목 | 결과 |",
    "| --- | --- |",
    "| [완료] 표 | 셀 [통과] 뒤 |",
  ].join("\n"));
  assert.equal(messageText("{{구현}}\n{{직접 확인}} 줄\n앞 {{완료}} 뒤", [words]), "[구현]\n[직접 확인] 줄\n앞\n[완료] 뒤");
  assert.equal(messageText("| {{구현}} {{직접 확인}} 설명 | {{완료}} |\r\n| --- | --- |\r\n| a | b |", [words]),
    "| [구현] [직접 확인] 설명 | [완료] |\r\n| --- | --- |\r\n| a | b |", "table rows stay one physical line in Discord");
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
