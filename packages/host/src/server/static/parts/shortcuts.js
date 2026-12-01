// The shortcuts sheet: one list of the keys the page answers, shown on Cmd+Shift+/ or Ctrl+Shift+/ instead of spelled out
// under the input. The list names only keys the page handles (app.js, or the composer for Enter):
// console-shortcuts.test.ts fails when a listed key has no handler, so a new key is added here, with its handler pattern
// in that test, in the same change.

import { el } from "./transcript.js";

const isMac = () => /Mac|iPhone|iPad/.test(globalThis.navigator?.platform ?? "");
// The platform's own modifier glyph, so the sheet reads the way the keyboard is labelled.
export const modKey = (mac = isMac()) => (mac ? "\u2318" : "Ctrl");

/** The page's shortcuts, grouped. `mod` stands for the platform modifier (Cmd on a Mac, Ctrl elsewhere), `alt` for Option or Alt. */
export const SHORTCUTS = [
  { group: "메시지 작성", items: [
    { label: "보내기", keys: ["\u21b5"] },
    { label: "줄바꿈", keys: ["\u21e7", "\u21b5"] },
  ] },
  { group: "모델", items: [
    { label: "사고 수준 순환 (전체를 제외한 대화)", keys: ["\u21e7", "\u21e5"] },
  ] },
  { group: "탭", items: [
    { label: "다음 또는 이전 탭으로 이동 (탭 목록에서)", keys: ["\u2190", "\u2192"] },
    { label: "포커스된 탭 닫기", keys: ["del"] },
  ] },
  { group: "패널", items: [
    { label: "Main 표시 또는 숨기기", keys: ["alt", "M"] },
    { label: "패널: 작업, 모델, Extension", keys: ["mod", "."] },
    { label: "팝오버 또는 패널 닫기", keys: ["esc"] },
    { label: "단축키", keys: ["mod", "\u21e7", "/"] },
  ] },
];

/**
 * Cmd+Shift+/ or Ctrl+Shift+/, either on any platform; only the drawn label follows the platform (`modKey`). Shift turns
 * "/" into "?" on a US layout and into other characters elsewhere, so the physical key (`code`) decides, with `key` as
 * the fallback for a browser that leaves `code` empty.
 */
export function isSheetKey(event) {
  if (!(event.metaKey || event.ctrlKey) || !event.shiftKey || event.altKey) return false;
  return event.code === "Slash" || (!event.code && (event.key === "/" || event.key === "?"));
}

/**
 * Whether a keydown in the composer sends: Enter without Shift, and never while an input method is composing. The Enter
 * that commits a Korean, Japanese or Chinese syllable arrives with `isComposing` set, or as `keyCode` 229 in Safari, and
 * sending on it would send the message early or cut its last syllable off (#145).
 */
export function isSendKey(event) {
  if (event.isComposing || event.keyCode === 229) return false;
  return event.key === "Enter" && !event.shiftKey;
}

/** The groups whose label or group name holds `query` (case-insensitive), each with only its matching items. */
export function filterShortcuts(query, groups = SHORTCUTS) {
  const q = query.trim().toLowerCase();
  if (q === "") return groups;
  return groups
    .map(({ group, items }) => ({ group, items: group.toLowerCase().includes(q) ? items : items.filter((item) => item.label.toLowerCase().includes(q)) }))
    .filter(({ items }) => items.length > 0);
}

/** Draws the filtered list into `box`; nothing matching draws one line that says so. */
export function renderShortcuts(box, query, mac = isMac()) {
  const shown = filterShortcuts(query);
  if (shown.length === 0) {
    box.replaceChildren(el("div", "shortcuts-empty", "일치하는 단축키가 없습니다."));
    return;
  }
  box.replaceChildren(...shown.map(({ group, items }) => {
    const section = el("div", "shortcuts-group");
    section.append(el("div", "shortcuts-heading", group));
    for (const item of items) {
      const row = el("div", "shortcut");
      const keys = el("span", "shortcut-keys");
      keys.append(...item.keys.map((key) => el("kbd", undefined, key === "mod" ? modKey(mac) : key === "alt" ? (mac ? "\u2325" : "Alt") : key)));
      row.append(el("span", "shortcut-label", item.label), keys);
      section.append(row);
    }
    return section;
  }));
}
