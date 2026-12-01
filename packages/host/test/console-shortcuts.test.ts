// The shortcuts sheet: which key opens it, what it lists and how it filters, drawn into the DOM stand-in of console-kit.

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { installDocument, tagged, type Fake } from "./console-kit.ts";
import * as shortcuts from "../src/server/static/parts/shortcuts.js";

installDocument();

interface Group {
  readonly group: string;
  readonly items: readonly { readonly label: string; readonly keys: readonly string[] }[];
}
const isSheetKey = shortcuts.isSheetKey as unknown as (event: Partial<KeyboardEvent>) => boolean;
const isSendKey = shortcuts.isSendKey as unknown as (event: Partial<KeyboardEvent>) => boolean;
const filterShortcuts = shortcuts.filterShortcuts as unknown as (query: string) => Group[];
const renderShortcuts = shortcuts.renderShortcuts as unknown as (box: Fake, query: string, mac: boolean) => void;
const box = (): Fake => (globalThis as unknown as { document: { createElement(tag: string): Fake } }).document.createElement("div");

test("Cmd+Shift+/ opens the sheet, by the physical key whatever Shift makes of it", () => {
  assert.equal(isSheetKey({ metaKey: true, shiftKey: true, code: "Slash", key: "?" }), true, "a US layout");
  assert.equal(isSheetKey({ metaKey: true, shiftKey: true, code: "Slash", key: "_" }), true, "a layout where Shift+/ is not ?");
  assert.equal(isSheetKey({ ctrlKey: true, shiftKey: true, code: "Slash", key: "?" }), true, "Ctrl off a Mac");
  assert.equal(isSheetKey({ metaKey: true, shiftKey: true, code: "", key: "?" }), true, "no code: the key decides");
});

test("Cmd+/ alone, Shift+/ alone, Alt and another key do not", () => {
  assert.equal(isSheetKey({ metaKey: true, code: "Slash", key: "/" }), false, "Cmd+/ is not the sheet's key");
  assert.equal(isSheetKey({ shiftKey: true, code: "Slash", key: "?" }), false, "typing a question mark");
  assert.equal(isSheetKey({ metaKey: true, shiftKey: true, altKey: true, code: "Slash", key: "?" }), false);
  assert.equal(isSheetKey({ metaKey: true, shiftKey: true, code: "Period", key: ">" }), false);
});

test("Enter sends; Shift+Enter and the Enter that ends an input method's composition do not", () => {
  assert.equal(isSendKey({ key: "Enter" }), true, "plain Enter sends");
  assert.equal(isSendKey({ key: "Enter", shiftKey: true }), false, "Shift+Enter is a new line");
  assert.equal(isSendKey({ key: "Enter", isComposing: true }), false, "Enter while a syllable is still being composed");
  assert.equal(isSendKey({ key: "Enter", keyCode: 229 }), false, "Safari's Enter that commits the composition");
});

test("the sheet lists only keys the page answers: each one appears in the handlers of the page's boot, its composer or the tab strip", async () => {
  const read = (path: string) => readFile(fileURLToPath(new URL(`../src/server/static/${path}`, import.meta.url)), "utf8");
  const app = await read("app.js");
  const composer = await read("parts/composer.js");
  const tabs = await read("shells/desktop-tabs.js");
  const handled: Record<string, [string, RegExp]> = {
    "보내기": [composer, /isSendKey\(event\)/],
    "줄바꿈": [composer, /isSendKey\(event\)/],
    "사고 수준 순환 (전체를 제외한 대화)": [app, /event\.key !== "Tab" \|\| !event\.shiftKey/],
    "다음 또는 이전 탭으로 이동 (탭 목록에서)": [tabs, /event\.key === "ArrowRight" \|\| event\.key === "ArrowLeft"/],
    "포커스된 탭 닫기": [tabs, /event\.key === "Delete"/],
    "Main 표시 또는 숨기기": [app, /event\.altKey && !event\.metaKey && !event\.ctrlKey && event\.code === "KeyM"/],
    "패널: 작업, 모델, Extension": [app, /event\.key === "\." && \(event\.metaKey \|\| event\.ctrlKey\)/],
    "팝오버 또는 패널 닫기": [app, /event\.key === "Escape"/],
    "단축키": [app, /isSheetKey\(event\)/],
  };
  const labels = filterShortcuts("").flatMap((group) => group.items.map((item) => item.label));
  assert.deepEqual(labels.toSorted(), Object.keys(handled).toSorted(), "a new shortcut needs its line here and a handler");
  for (const [label, [source, handler]] of Object.entries(handled)) assert.match(source, handler, `${label} has a handler`);
});

test("a search keeps the matching rows, a group name keeps the whole group, and nothing matching says so", () => {
  assert.deepEqual(filterShortcuts("사고 수준").map((group) => [group.group, group.items.map((item) => item.label)]), [["모델", ["사고 수준 순환 (전체를 제외한 대화)"]]]);
  assert.deepEqual(filterShortcuts("메시지 작성").map((group) => group.items.length), [2]);
  const empty = box();
  renderShortcuts(empty, "zzz", true);
  assert.equal(tagged(empty, "shortcut").length, 0);
  assert.match(empty.textContent, /일치하는 단축키가 없습니다/);
});

test("the modifiers are drawn as the platform labels them", () => {
  const mac = box();
  renderShortcuts(mac, "작업", true);
  assert.equal(tagged(mac, "shortcut-keys")[0]!.textContent, "\u2318.");
  const other = box();
  renderShortcuts(other, "작업", false);
  assert.equal(tagged(other, "shortcut-keys")[0]!.textContent, "Ctrl.");
  const option = box();
  renderShortcuts(option, "MAIN 표시 또는 숨기기", true);
  assert.equal(tagged(option, "shortcut-keys")[0]!.textContent, "\u2325M");
  const alt = box();
  renderShortcuts(alt, "MAIN 표시 또는 숨기기", false);
  assert.equal(tagged(alt, "shortcut-keys")[0]!.textContent, "AltM");
});
