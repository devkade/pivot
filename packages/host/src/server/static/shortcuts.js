// The shortcuts sheet: one list of the keys the page answers, shown on Cmd+Shift+/ or Ctrl+Shift+/ instead of spelled out
// under the input. The list names only keys app.js handles: console-shortcuts.test.ts fails when a listed key has no
// handler there, so a key added to app.js is added here, with its handler pattern in that test, in the same change.

import { el } from "./transcript.js";

const isMac = () => /Mac|iPhone|iPad/.test(globalThis.navigator?.platform ?? "");
// The platform's own modifier glyph, so the sheet reads the way the keyboard is labelled.
export const modKey = (mac = isMac()) => (mac ? "\u2318" : "Ctrl");

/** The page's shortcuts, grouped. `mod` stands for the platform modifier (Cmd on a Mac, Ctrl elsewhere). */
export const SHORTCUTS = [
  { group: "Composer", items: [
    { label: "Send", keys: ["\u21b5"] },
    { label: "New line", keys: ["\u21e7", "\u21b5"] },
  ] },
  { group: "Model", items: [
    { label: "Cycle the thinking level (in a conversation, not All)", keys: ["\u21e7", "\u21e5"] },
  ] },
  { group: "Panels", items: [
    { label: "Settings and panels", keys: ["mod", "."] },
    { label: "Close a popover or the panel", keys: ["esc"] },
    { label: "Shortcuts", keys: ["mod", "\u21e7", "/"] },
  ] },
];

/**
 * Whether a keydown in the composer sends: Enter without Shift, and never while an input method is composing. The Enter
 * that commits a Korean, Japanese or Chinese syllable arrives with `isComposing` set, or as `keyCode` 229 in Safari, and
 * sending on it would send the message early or cut its last syllable off.
 */
export function isSendKey(event) {
  if (event.isComposing || event.keyCode === 229) return false;
  return event.key === "Enter" && !event.shiftKey;
}

/**
 * Cmd+Shift+/ or Ctrl+Shift+/, either on any platform; only the drawn label follows the platform (`modKey`). Shift turns
 * "/" into "?" on a US layout and into other characters elsewhere, so the physical key (`code`) decides, with `key` as
 * the fallback for a browser that leaves `code` empty.
 */
export function isSheetKey(event) {
  if (!(event.metaKey || event.ctrlKey) || !event.shiftKey || event.altKey) return false;
  return event.code === "Slash" || (!event.code && (event.key === "/" || event.key === "?"));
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
    box.replaceChildren(el("div", "shortcuts-empty", "No shortcut matches."));
    return;
  }
  box.replaceChildren(...shown.map(({ group, items }) => {
    const section = el("div", "shortcuts-group");
    section.append(el("div", "shortcuts-heading", group));
    for (const item of items) {
      const row = el("div", "shortcut");
      const keys = el("span", "shortcut-keys");
      keys.append(...item.keys.map((key) => el("kbd", undefined, key === "mod" ? modKey(mac) : key)));
      row.append(el("span", "shortcut-label", item.label), keys);
      section.append(row);
    }
    return section;
  }));
}
