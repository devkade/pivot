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

test("the sheet lists only keys the page answers: each one appears in the handlers of the page's boot, its composer or the tab strip", async () => {
  const read = (path: string) => readFile(fileURLToPath(new URL(`../src/server/static/${path}`, import.meta.url)), "utf8");
  const app = await read("app.js");
  const composer = await read("parts/composer.js");
  const tabs = await read("shells/desktop-tabs.js");
  const handled: Record<string, [string, RegExp]> = {
    Send: [composer, /event\.key === "Enter" && !event\.shiftKey/],
    "New line": [composer, /event\.key === "Enter" && !event\.shiftKey/],
    "Cycle the thinking level (in a conversation, not All)": [app, /event\.key !== "Tab" \|\| !event\.shiftKey/],
    "Next or previous tab (in the tab strip)": [tabs, /event\.key === "ArrowRight" \|\| event\.key === "ArrowLeft"/],
    "Close the focused tab": [tabs, /event\.key === "Delete"/],
    "Show or hide Main": [app, /event\.altKey && !event\.metaKey && !event\.ctrlKey && event\.code === "KeyM"/],
    "The panel: Jobs, Models, Extensions": [app, /event\.key === "\." && \(event\.metaKey \|\| event\.ctrlKey\)/],
    "Close a popover or the panel": [app, /event\.key === "Escape"/],
    Shortcuts: [app, /isSheetKey\(event\)/],
  };
  const labels = filterShortcuts("").flatMap((group) => group.items.map((item) => item.label));
  assert.deepEqual(labels.toSorted(), Object.keys(handled).toSorted(), "a new shortcut needs its line here and a handler");
  for (const [label, [source, handler]] of Object.entries(handled)) assert.match(source, handler, `${label} has a handler`);
});

test("a search keeps the matching rows, a group name keeps the whole group, and nothing matching says so", () => {
  assert.deepEqual(filterShortcuts("THINK").map((group) => [group.group, group.items.map((item) => item.label)]), [["Model", ["Cycle the thinking level (in a conversation, not All)"]]]);
  assert.deepEqual(filterShortcuts("composer").map((group) => group.items.length), [2]);
  const empty = box();
  renderShortcuts(empty, "zzz", true);
  assert.equal(tagged(empty, "shortcut").length, 0);
  assert.match(empty.textContent, /No shortcut matches/);
});

test("the modifiers are drawn as the platform labels them", () => {
  const mac = box();
  renderShortcuts(mac, "jobs", true);
  assert.equal(tagged(mac, "shortcut-keys")[0]!.textContent, "\u2318.");
  const other = box();
  renderShortcuts(other, "jobs", false);
  assert.equal(tagged(other, "shortcut-keys")[0]!.textContent, "Ctrl.");
  const option = box();
  renderShortcuts(option, "show or hide main", true);
  assert.equal(tagged(option, "shortcut-keys")[0]!.textContent, "\u2325M");
  const alt = box();
  renderShortcuts(alt, "show or hide main", false);
  assert.equal(tagged(alt, "shortcut-keys")[0]!.textContent, "AltM");
});
