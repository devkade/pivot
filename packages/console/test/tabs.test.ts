// The desktop body's tab model (src/state/tabs.ts): which views have tabs, where a close lands, and the arrow keys'
// order, as plain values.

import assert from "node:assert/strict";
import { test } from "node:test";
import { closeTab, stepTab, toggleTabPin, withTab } from "../src/state/tabs.ts";

type View = { kind: "main" } | { kind: "all" } | { kind: "jobs" } | { kind: "new" } | { kind: "ticket"; id: string } | { kind: "report"; ticketId: string; seq: number };
const MAIN: View = { kind: "main" };
const ALL: View = { kind: "all" };
const ticket = (id: string): View => ({ kind: "ticket", id });
const ids = (tabs: readonly View[]) => tabs.map((view) => (view.kind === "ticket" ? view.id : view.kind));

test("opening a Ticket that already has a tab keeps the tabs as they are, so that tab is what gets focused", () => {
  const tabs = withTab(withTab([], ticket("T1")), ticket("T2"));
  assert.deepEqual(ids(tabs), ["T1", "T2"]);
  assert.equal(withTab(tabs, ticket("T1")), tabs, "the same array: no second tab, no new order");
  assert.deepEqual(ids(withTab(tabs, ALL)), ["T1", "T2", "all"]);
});

test("every tab kind can be pinned, pins lead in stable order and only explicit close removes them", () => {
  const views: View[] = [ticket("A"), ALL, { kind: "jobs" }, { kind: "new" }, MAIN, { kind: "report", ticketId: "A", seq: 1 }];
  let tabs = withTab([], ticket("other"));
  for (const view of views) {
    tabs = toggleTabPin([...tabs, view], view);
    assert.equal(tabs.at(-1)?.kind, "ticket", "ordinary tabs stay behind all pins");
    assert.equal(closeTab(tabs, view, view).tabs, tabs, "keyboard and automatic close preserve pins");
    assert.equal(closeTab(tabs, view, view, true).tabs.length, tabs.length - 1, "the close button is intentional");
  }
  assert.deepEqual(ids(tabs.slice(0, views.length)), ids(views));
  tabs = toggleTabPin(tabs, MAIN);
  assert.deepEqual(ids(tabs.slice(-2)), ["main", "other"], "unpin moves to the ordinary group without reordering its existing tabs");
  assert.equal(toggleTabPin(tabs, ticket("missing")), tabs);
});

test("Main never becomes a tab", () => {
  const tabs = [ticket("T1")];
  assert.equal(withTab(tabs, MAIN), tabs);
  assert.deepEqual(withTab([], MAIN), []);
});

test("closing the active tab selects its right neighbour, else its left one, else nothing", () => {
  const tabs = [ticket("A"), ticket("B"), ticket("C")];
  const middle = closeTab(tabs, ticket("B"), ticket("B"));
  assert.deepEqual(ids(middle.tabs), ["A", "C"]);
  assert.deepEqual(middle.active, ticket("C"));
  const last = closeTab(tabs, ticket("C"), ticket("C"));
  assert.deepEqual(ids(last.tabs), ["A", "B"]);
  assert.deepEqual(last.active, ticket("B"));
  assert.deepEqual(closeTab([ticket("A")], ticket("A"), ticket("A")), { tabs: [], active: undefined });
});

test("closing another tab keeps the active one, and closing a tab that is not there changes nothing", () => {
  const tabs = [ticket("A"), ticket("B"), ticket("C")];
  const other = closeTab(tabs, ticket("C"), ticket("A"));
  assert.deepEqual(ids(other.tabs), ["B", "C"]);
  assert.deepEqual(other.active, ticket("C"));
  const shownMain = closeTab(tabs, undefined, ticket("B"));
  assert.deepEqual(shownMain.active, undefined, "with Main shown, no tab is active and none becomes so");
  const missing = closeTab(tabs, ticket("A"), ticket("Z"));
  assert.equal(missing.tabs, tabs);
  assert.deepEqual(missing.active, ticket("A"));
});

test("the arrow keys walk the tabs in their order and wrap at either end", () => {
  const tabs = [ticket("A"), ALL, ticket("B")];
  assert.deepEqual(stepTab(tabs, ticket("A"), 1), ALL);
  assert.deepEqual(stepTab(tabs, ALL, 1), ticket("B"));
  assert.deepEqual(stepTab(tabs, ticket("B"), 1), ticket("A"), "right from the last is the first");
  assert.deepEqual(stepTab(tabs, ticket("A"), -1), ticket("B"), "left from the first is the last");
  assert.deepEqual(stepTab(tabs, ALL, -1), ticket("A"));
  assert.deepEqual(stepTab(tabs, MAIN, 1), ticket("A"), "from no tab, either arrow starts at the first");
  assert.equal(stepTab([], ALL, 1), undefined);
});
