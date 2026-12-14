// The shortcuts sheet: which key opens it, what it lists and how it filters, drawn by the sheet's own list.

import assert from "node:assert/strict";
import { after, test } from "node:test";
import { createElement } from "react";
import type * as SheetModule from "../src/parts/sheet.tsx";
import { filterShortcuts, isCloseTabKey, isSendKey, isSheetKey } from "../src/parts/shortcuts.ts";
import { closeLoader, draw, load, tagged } from "./tree.ts";
import { matchesShortcut, pageShortcut, SHORTCUTS, type ShortcutContext } from "../src/state/shortcuts.ts";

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

test("Ctrl+W closes a tab only as an unmodified, non-composing Control chord, never Cmd+W", () => {
  assert.equal(isCloseTabKey({ ctrlKey: true, code: "KeyW" }), true);
  assert.equal(isCloseTabKey({ ctrlKey: true, code: "", key: "w" }), true);
  for (const extra of [{ metaKey: true }, { altKey: true }, { shiftKey: true }, { isComposing: true }, { keyCode: 229 }]) assert.equal(isCloseTabKey({ ctrlKey: true, code: "KeyW", ...extra }), false);
  assert.equal(isCloseTabKey({ metaKey: true, code: "KeyW" }), false);
  assert.equal(isCloseTabKey({ key: "w" }), false);
  assert.equal(isCloseTabKey({ ctrlKey: true, code: "KeyQ", key: "w" }), true, "non-QWERTY letter fallback");
  assert.equal(tagged(list("현재 영역의 탭 닫기", true), "shortcut-keys")[0]!.textContent, "CtrlW", "Mac also says Ctrl, not Cmd");
});

test("Enter sends; Shift+Enter and the Enter that ends an input method's composition do not", () => {
  assert.equal(isSendKey({ key: "Enter" }), true, "plain Enter sends");
  assert.equal(isSendKey({ key: "Enter", shiftKey: true }), false, "Shift+Enter is a new line");
  assert.equal(isSendKey({ key: "Enter", isComposing: true }), false, "Enter while a syllable is still being composed");
  assert.equal(isSendKey({ key: "Enter", keyCode: 229 }), false, "Safari's Enter that commits the composition");
});

test("help is a complete projection of registered bindings, including dedicated controls", () => {
  const labels = filterShortcuts("").flatMap((group) => group.items.map((item) => item.label));
  assert.deepEqual(labels.toSorted(), SHORTCUTS.filter((entry) => entry.keys.length > 0).map((entry) => entry.description).toSorted());
  assert.equal(new Set(SHORTCUTS.map((entry) => entry.id)).size, SHORTCUTS.length);
  for (const scope of ["sidebar-tabs", "sidebar-divider", "pane-gutter", "picture", "slash-menu", "palette"]) {
    assert.ok(SHORTCUTS.some((entry) => entry.scope === scope));
  }
});

const outside: ShortcutContext = { editable: false, composer: false, hasTab: true };
const editor: ShortcutContext = { ...outside, editable: true };
test("exact modifiers and platform conventions protect Mac editing", () => {
  assert.equal(matchesShortcut("palette", { code: "KeyK", metaKey: true }, true), true);
  assert.equal(matchesShortcut("palette", { code: "KeyK", ctrlKey: true }, true), false);
  assert.equal(matchesShortcut("palette", { code: "KeyK", ctrlKey: true }, false), true);
  assert.equal(matchesShortcut("focus-main", { code: "KeyM", key: "µ", altKey: true }), true);
  for (const extra of [{ shiftKey: true }, { ctrlKey: true }, { metaKey: true }]) {
    assert.equal(matchesShortcut("focus-main", { code: "KeyM", altKey: true, ...extra }), false);
  }
  for (const extra of [{ metaKey: true }, { ctrlKey: true }, { altKey: true }, { shiftKey: true }]) {
    assert.equal(isSendKey({ key: "Enter", ...extra }), false);
  }
  assert.equal(isSheetKey({ code: "Slash", metaKey: true, ctrlKey: true, shiftKey: true }), false);
});
test("non-editable globals and thinking are confined to their approved scopes", () => {
  for (const event of [{ code: "KeyW", ctrlKey: true }, { code: "KeyM", altKey: true }, { key: "]" }]) {
    assert.ok(pageShortcut(event, outside));
    assert.equal(pageShortcut(event, editor), undefined, "all editable fields keep editing keys");
  }
  const tab = { key: "Tab", shiftKey: true };
  assert.equal(pageShortcut(tab, outside), undefined);
  assert.equal(pageShortcut(tab, editor), undefined, "other forms keep reverse Tab");
  assert.equal(pageShortcut(tab, { ...editor, composer: true }), "thinking");
  assert.equal(pageShortcut({ ...tab, altKey: true }, { ...editor, composer: true }), undefined);
  assert.equal(pageShortcut({ code: "KeyW", ctrlKey: true }, { ...outside, hasTab: false }), undefined);
  assert.equal(pageShortcut({ code: "KeyK", metaKey: true }, editor, true), "palette");
});
test("E handles only a targeted result Report, outside editing and composition", () => {
  const result = { ...outside, hasReport: true };
  for (const event of [{ key: "e" }, { key: "E", shiftKey: true }, { key: "E" }, { key: "e", shiftKey: true }, { key: "ㄷ", code: "KeyE" }, { key: "ㄸ", code: "KeyE", shiftKey: true }, { key: "e", code: "KeyD" }]) {
    assert.equal(pageShortcut(event, result), "handle-report");
    assert.equal(pageShortcut(event, { ...result, editable: true }), undefined, "input, textarea and contenteditable keep their text");
    assert.equal(pageShortcut(event, outside), undefined, "questions, handled Reports and no target have no action");
    for (const guard of [{ isComposing: true }, { keyCode: 229 }, { ctrlKey: true }, { metaKey: true }, { altKey: true }, { repeat: true }]) {
      assert.equal(pageShortcut({ ...event, ...guard }, result), undefined);
    }
    for (const overlay of ["picture", "settings", "workspace", "palette", "sheet", "picker"] as const) {
      assert.equal(pageShortcut(event, { ...result, overlay }), undefined);
    }
    // The phone's Inbox drawer is a view of the workspace, not an exclusive dialog: the row in it is the target.
    assert.equal(pageShortcut(event, { ...result, overlay: "drawer" }), "handle-report");
    assert.equal(pageShortcut(event, { ...result, overlay: "drawer", editable: true }), undefined, "typing in the drawer stays typing");
  }
  assert.equal(pageShortcut({ key: "x", code: "KeyE" }, result), "handle-report", "physical position works independently of the produced character");
  assert.equal(tagged(list("보고 확인", true), "shortcut-keys")[0]?.textContent, "E", "help includes the registered shortcut");
});

test("the phone's drawer admits the non-editable keys that act on what it lists, and Escape still closes it", () => {
  const drawer = { ...outside, overlay: "drawer" as const };
  assert.equal(pageShortcut({ key: "]" }, drawer), "fold-inbox", "the Inbox list folds from inside the drawer");
  assert.equal(pageShortcut({ key: "e" }, { ...drawer, hasReport: true }), "handle-report", "an Inbox row is handled from inside it");
  assert.equal(pageShortcut({ key: "e" }, drawer), undefined, "no targeted Report has no action, as outside the drawer");
  assert.equal(pageShortcut({ key: "]" }, { ...drawer, editable: true }), undefined, "a field in the drawer keeps its text");
  assert.equal(pageShortcut({ key: "Escape" }, drawer), "escape", "the drawer still closes on Escape");
  assert.equal(pageShortcut({ code: "KeyK", metaKey: true }, drawer), "palette", "globals keep their entry points");
  assert.equal(pageShortcut({ key: "e", ctrlKey: true }, { ...drawer, hasReport: true }), undefined, "a modified E is not a handle");
});

test("IME, Safari 229 and already-consumed events precede every scope", () => {
  for (const guard of [{ isComposing: true }, { keyCode: 229 }, { defaultPrevented: true }]) {
    for (const entry of SHORTCUTS) {
      const binding = entry.mac[0];
      if (!binding) continue;
      const event = { key: binding.key, code: binding.code, metaKey: binding.meta, ctrlKey: binding.ctrl, altKey: binding.alt, shiftKey: binding.shift, ...guard };
      assert.equal(matchesShortcut(entry.id, event, true), false, entry.id);
      assert.equal(pageShortcut(event, outside, true), undefined);
      assert.equal(pageShortcut({ key: "Escape", ...guard }, { ...outside, overlay: "sheet" }), undefined);
    }
  }
});
test("action auto-repeat is blocked while dedicated navigation may repeat", () => {
  for (const entry of SHORTCUTS.filter((entry) => !entry.repeat)) {
    for (const binding of entry.mac) {
      assert.equal(matchesShortcut(entry.id, { key: binding.key, code: binding.code, metaKey: binding.meta, ctrlKey: binding.ctrl, altKey: binding.alt, shiftKey: binding.shift, repeat: true }, true), false, entry.id);
    }
  }
  assert.equal(matchesShortcut("slash-move", { key: "ArrowDown", repeat: true }), true);
  assert.equal(matchesShortcut("pane-resize", { key: "ArrowRight", repeat: true }), true);
});
test("topmost overlays and dedicated controls win over editor and global dispatch", () => {
  for (const overlay of ["picture", "settings", "workspace", "palette", "sheet", "picker", "drawer"] as const) {
    const context = { ...editor, composer: true, overlay };
    const navigationSurface = overlay === "picker" || overlay === "drawer";
    assert.equal(pageShortcut({ code: "KeyK", metaKey: true }, context, true), navigationSurface ? "palette" : undefined);
    assert.equal(pageShortcut({ key: "Tab", shiftKey: true }, context), undefined);
    assert.equal(pageShortcut({ key: "Escape" }, context), overlay === "picture" ? undefined : "escape");
    assert.equal(pageShortcut({ code: "Slash", metaKey: true, shiftKey: true }, context), overlay === "sheet" || navigationSurface ? "sheet" : undefined);
    assert.equal(pageShortcut({ code: "KeyW", ctrlKey: true }, context), undefined);
  }
  assert.equal(pageShortcut({ code: "KeyK", metaKey: true }, { ...outside, dedicated: true }, true), undefined);
  assert.equal(pageShortcut({ key: "Escape", repeat: true }, { ...outside, overlay: "palette" }), undefined);
});

test("a search keeps the matching rows, a group name keeps the whole group, and nothing matching says so", () => {
  assert.deepEqual(filterShortcuts("사고 수준").map((group) => [group.group, group.items.map((item) => item.label)]), [["모델", ["사고 수준 순환 (전체를 제외한 대화)"]]]);
  assert.deepEqual(filterShortcuts("메시지 작성").map((group) => group.items.length), [5], "send, the other-mode send, newline, slash and stop");
  const empty = list("zzz", true);
  assert.equal(tagged(empty, "shortcut").length, 0);
  assert.match(empty.textContent, /일치하는 단축키가 없습니다/);
});

test("the modifiers are drawn as the platform labels them", () => {
  assert.equal(tagged(list("설정", true), "shortcut-keys")[0]!.textContent, "\u2318,");
  assert.equal(tagged(list("설정", false), "shortcut-keys")[0]!.textContent, "Ctrl,");
  assert.equal(tagged(list("Main으로 (있는 영역으로 포커스)", true), "shortcut-keys")[0]!.textContent, "\u2325M");
  assert.equal(tagged(list("Main으로 (있는 영역으로 포커스)", false), "shortcut-keys")[0]!.textContent, "AltM");
  // Option+Enter is the one key a person has to find without reading a document: the sheet draws it as the platform does.
  assert.equal(tagged(list("기본이 queue면 steer로", true), "shortcut-keys")[0]!.textContent, "\u2325\u21b5");
  assert.equal(tagged(list("기본이 queue면 steer로", false), "shortcut-keys")[0]!.textContent, "Alt\u21b5");
});

test("help names the actual Enter and Option+Enter modes for both defaults", () => {
  for (const [mode, other] of [["queue", "steer"], ["steer", "queue"]] as const) {
    assert.deepEqual(filterShortcuts(`${mode}로 보내기`, mode)[0]?.items, [{ label: `${mode}로 보내기`, keys: ["↵"] }]);
    assert.deepEqual(filterShortcuts(`${other}로 보내기`, mode)[0]?.items, [{ label: `${other}로 보내기`, keys: ["alt", "↵"] }]);
  }
});
