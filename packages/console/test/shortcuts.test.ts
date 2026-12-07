// The shortcuts sheet: which key opens it, what it lists and how it filters, drawn by the sheet's own list.

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createElement } from "react";
import type * as SheetModule from "../src/parts/sheet.tsx";
import { filterShortcuts, isSendKey, isSheetKey } from "../src/parts/shortcuts.ts";
import { closeLoader, draw, load, tagged } from "./tree.ts";

const sheet = await load<typeof SheetModule>("parts/sheet.tsx");
after(closeLoader);

const list = (query: string, mac: boolean) => draw(createElement(sheet.ShortcutList, { query, mac }));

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

test("the sheet lists only keys the page answers: each one appears in the handlers of the page's boot, its composer's field or the tab strip", async () => {
  const read = (path: string) => readFile(fileURLToPath(new URL(`../src/${path}`, import.meta.url)), "utf8");
  const app = await read("app.tsx");
  const composer = await read("parts/command-menu.tsx");
  const tabs = await read("shells/desktop-tabs.tsx");
  const desktop = await read("shells/desktop.tsx");
  const handled: Record<string, [string, RegExp]> = {
    "보내기": [composer, /isSendKey\(event\)/],
    "줄바꿈": [composer, /isSendKey\(event\)/],
    "명령 목록 (입력란 맨 앞에서)": [composer, /const options = menuOptions\(menu\)/],
    "Main 실행 중지 (Main 입력란에서, 실행 중일 때)": [composer, /event\.key === "Escape" && !modified && escStop\.stops/],
    "사고 수준 순환 (전체를 제외한 대화)": [app, /event\.key !== "Tab" \|\| !event\.shiftKey/],
    "다음 또는 이전 탭으로 이동 (탭 목록에서)": [tabs, /event\.key === "ArrowRight" \|\| event\.key === "ArrowLeft"/],
    "포커스된 탭 닫기": [tabs, /event\.key === "Delete"/],
    "Main 표시 또는 숨기기": [app, /event\.altKey && !event\.metaKey && !event\.ctrlKey && event\.code === "KeyM"/],
    "명령 팔레트": [app, /event\.code === "KeyK" && \(event\.metaKey \|\| event\.ctrlKey\)/],
    "Inbox 목록 접기 또는 펴기": [desktop, /event\.key !== "\]" \|\| event\.metaKey/],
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
  assert.deepEqual(filterShortcuts("메시지 작성").map((group) => group.items.length), [4]);
  const empty = list("zzz", true);
  assert.equal(tagged(empty, "shortcut").length, 0);
  assert.match(empty.textContent, /일치하는 단축키가 없습니다/);
});

test("the modifiers are drawn as the platform labels them", () => {
  assert.equal(tagged(list("작업", true), "shortcut-keys")[0]!.textContent, "\u2318.");
  assert.equal(tagged(list("작업", false), "shortcut-keys")[0]!.textContent, "Ctrl.");
  assert.equal(tagged(list("MAIN 표시 또는 숨기기", true), "shortcut-keys")[0]!.textContent, "\u2325M");
  assert.equal(tagged(list("MAIN 표시 또는 숨기기", false), "shortcut-keys")[0]!.textContent, "AltM");
});
