// The shortcuts sheet: which key opens it, what it lists and how it filters, drawn into the DOM stand-in of console-kit.

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { installDocument, tagged, type Fake } from "./console-kit.ts";
import * as shortcuts from "../src/server/static/shortcuts.js";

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

test("the sheet lists only keys the page answers: each one appears in app.js's handlers", async () => {
  const app = await readFile(fileURLToPath(new URL("../src/server/static/app.js", import.meta.url)), "utf8");
  const handled: Record<string, RegExp> = {
    Send: /isSendKey\(event\)/,
    "New line": /isSendKey\(event\)/,
    "Cycle the thinking level (in a conversation, not All)": /event\.key !== "Tab" \|\| !event\.shiftKey/,
    "Settings and panels": /event\.key === "\." && \(event\.metaKey \|\| event\.ctrlKey\)/,
    "Close a popover or the panel": /event\.key === "Escape"/,
    Shortcuts: /isSheetKey\(event\)/,
  };
  const labels = filterShortcuts("").flatMap((group) => group.items.map((item) => item.label));
  assert.deepEqual(labels.toSorted(), Object.keys(handled).toSorted(), "a new shortcut needs its line here and a handler");
  for (const [label, handler] of Object.entries(handled)) assert.match(app, handler, `${label} has a handler in app.js`);
});

test("a search keeps the matching rows, a group name keeps the whole group, and nothing matching says so", () => {
  assert.deepEqual(filterShortcuts("THINK").map((group) => [group.group, group.items.map((item) => item.label)]), [["Model", ["Cycle the thinking level (in a conversation, not All)"]]]);
  assert.deepEqual(filterShortcuts("composer").map((group) => group.items.length), [2]);
  const empty = box();
  renderShortcuts(empty, "zzz", true);
  assert.equal(tagged(empty, "shortcut").length, 0);
  assert.match(empty.textContent, /No shortcut matches/);
});

test("the modifier is drawn as the platform labels it", () => {
  const mac = box();
  renderShortcuts(mac, "settings", true);
  assert.equal(tagged(mac, "shortcut-keys")[0]!.textContent, "\u2318.");
  const other = box();
  renderShortcuts(other, "settings", false);
  assert.equal(tagged(other, "shortcut-keys")[0]!.textContent, "Ctrl.");
});
