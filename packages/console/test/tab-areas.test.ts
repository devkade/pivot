import assert from "node:assert/strict";
import { test } from "node:test";
import { areaTransition, emptyLayout, ownerOf } from "../src/state/tab-areas.ts";
import { viewKey } from "../src/state/store.ts";
import type { View } from "../src/state/types.ts";

const ticket = (id: string): View => ({ kind: "ticket", id });
const views: View[] = [{ kind: "main" }, { kind: "all" }, { kind: "jobs" }, { kind: "new" }, ticket("one"), { kind: "report", ticketId: "one", seq: 2 }, { kind: "document", ticketId: "one", path: "notes/a.md" }];
const open = (layout: ReturnType<typeof emptyLayout>, view: View, area: "center" | "right" = "center") => areaTransition(layout, { type: "open", view, area });

test("all seven tab types move, never duplicate, and retain their pin", () => {
  for (const view of views) {
    let layout = open(emptyLayout(), view);
    const key = viewKey(view);
    layout = areaTransition(layout, { type: "pin", key, pinned: true });
    layout = areaTransition(layout, { type: "move", key, area: "right", index: 0 });
    assert.equal(ownerOf(layout, key), "right");
    assert.equal(layout.areas.right.activeKey, key);
    assert.equal(layout.focusedArea, "right");
    assert.equal(layout.rightCollapsed, false);
    assert.equal(layout.areas.right.tabs[0]?.pinned, true);
    assert.deepEqual(open(layout, view).areas, layout.areas);
    layout = areaTransition(layout, { type: "move", key, area: "center", index: 0 });
    assert.equal(layout.rightCollapsed, true);
    assert.equal(layout.focusedArea, "center");
    assert.equal(layout.areas.center.tabs[0]?.pinned, true);
  }
});

test("active removal picks right neighbour, then left; inactive removal preserves selection", () => {
  let layout = emptyLayout();
  for (const id of ["a", "b", "c"]) layout = open(layout, ticket(id));
  layout = open(layout, ticket("b"));
  layout = areaTransition(layout, { type: "move", key: "ticket:b", area: "right", index: 0 });
  assert.equal(layout.areas.center.activeKey, "ticket:c");
  layout = areaTransition(layout, { type: "close", key: "ticket:a" });
  assert.equal(layout.areas.center.activeKey, "ticket:c");
  layout = areaTransition(layout, { type: "close", key: "ticket:c" });
  assert.equal(layout.areas.center.activeKey, undefined);
  layout = areaTransition(layout, { type: "close", key: "ticket:b" });
  assert.equal(layout.rightCollapsed, true);
  assert.equal(layout.focusedArea, "center");
  assert.deepEqual(layout.areas.center.tabs, []);
  let left = open(open(emptyLayout(), ticket("a")), ticket("b"));
  left = areaTransition(left, { type: "close", key: "ticket:b" });
  assert.equal(left.areas.center.activeKey, "ticket:a");
});

test("pin partitions are stable and restrict move/reorder insertion", () => {
  let layout = emptyLayout();
  for (const id of ["a", "b", "c", "d"]) layout = open(layout, ticket(id));
  for (const key of ["ticket:b", "ticket:d"]) layout = areaTransition(layout, { type: "pin", key, pinned: true });
  assert.deepEqual(layout.areas.center.tabs.map(viewKey), ["ticket:b", "ticket:d", "ticket:a", "ticket:c"]);
  layout = areaTransition(layout, { type: "move", key: "ticket:c", area: "center", index: 0 });
  assert.deepEqual(layout.areas.center.tabs.map(viewKey), ["ticket:b", "ticket:d", "ticket:c", "ticket:a"]);
  layout = areaTransition(layout, { type: "move", key: "ticket:b", area: "center", index: 99 });
  assert.deepEqual(layout.areas.center.tabs.map(viewKey), ["ticket:d", "ticket:b", "ticket:c", "ticket:a"]);
  assert.equal(areaTransition(layout, { type: "move", key: "ticket:b", area: "center", index: 1 }), layout);
  assert.equal(areaTransition(layout, { type: "close", key: "ticket:b" }), layout);
  assert.equal(ownerOf(areaTransition(layout, { type: "close", key: "ticket:b", explicit: true }), "ticket:b"), undefined);
});

test("manual empty right opening is distinct from last-tab auto collapse", () => {
  let layout = areaTransition(emptyLayout(), { type: "collapse-right", collapsed: false });
  assert.equal(layout.emptyRightOpen, true);
  assert.equal(layout.rightCollapsed, false);
  layout = open(layout, ticket("center"));
  layout = areaTransition(layout, { type: "close", key: "ticket:center" });
  assert.equal(layout.emptyRightOpen, true);
  assert.equal(layout.rightCollapsed, false);
  layout = open(layout, { kind: "jobs" }, "right");
  layout = areaTransition(layout, { type: "collapse-right", collapsed: true });
  assert.equal(layout.areas.right.activeKey, "jobs");
  layout = areaTransition(layout, { type: "close", key: "jobs" });
  assert.equal(layout.emptyRightOpen, false);
  assert.equal(layout.rightCollapsed, true);
});

test("focus-main follows ownership, expands right, and only creates absent Main in center", () => {
  let layout = open(emptyLayout(), { kind: "main" }, "right");
  layout = areaTransition(layout, { type: "pin", key: "main", pinned: true });
  layout = areaTransition(layout, { type: "collapse-right", collapsed: true });
  const areas = layout.areas;
  layout = areaTransition(layout, { type: "focus-main" });
  assert.deepEqual(layout.areas, areas);
  assert.equal(layout.focusedArea, "right");
  assert.equal(layout.rightCollapsed, false);
  assert.deepEqual(areaTransition(layout, { type: "focus-main" }), layout);
  layout = areaTransition(emptyLayout(), { type: "focus-main" });
  assert.equal(ownerOf(layout, "main"), "center");
});

test("cross-area insertion respects the destination pin group and keeps inactive source selection", () => {
  let layout = emptyLayout();
  for (const id of ["a", "b", "c"]) layout = open(layout, ticket(id));
  layout = areaTransition(layout, { type: "pin", key: "ticket:a", pinned: true });
  layout = open(layout, { kind: "jobs" }, "right");
  layout = areaTransition(layout, { type: "pin", key: "jobs", pinned: true });
  layout = open(layout, { kind: "all" }, "right");
  layout = areaTransition(layout, { type: "move", key: "ticket:b", area: "right", index: 0 });
  assert.equal(layout.areas.center.activeKey, "ticket:c");
  assert.deepEqual(layout.areas.right.tabs.map(viewKey), ["jobs", "ticket:b", "all"]);
  assert.equal(layout.areas.right.activeKey, "ticket:b");
  layout = areaTransition(layout, { type: "move", key: "ticket:a", area: "right", index: 999 });
  assert.deepEqual(layout.areas.right.tabs.map(viewKey), ["jobs", "ticket:a", "ticket:b", "all"]);
  layout = areaTransition(layout, { type: "pin", key: "jobs", pinned: false });
  assert.deepEqual(layout.areas.right.tabs.map(viewKey), ["ticket:a", "jobs", "ticket:b", "all"]);
});

test("default open uses focused area, missing keys and cancel leave state untouched", () => {
  let layout = open(emptyLayout(), { kind: "jobs" }, "right");
  layout = areaTransition(layout, { type: "open", view: ticket("a") });
  assert.equal(ownerOf(layout, "ticket:a"), "right");
  for (const action of [{ type: "cancel" }, { type: "close", key: "missing" }, { type: "move", key: "missing", area: "center", index: 0 }] as const) assert.equal(areaTransition(layout, action), layout);
});
