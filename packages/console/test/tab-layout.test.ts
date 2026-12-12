import assert from "node:assert/strict";
import { test } from "node:test";
import { emptyLayout, areaTransition } from "../src/state/tab-areas.ts";
import { parseTabLayout, saveTabLayout, serializeTabLayout, TAB_LAYOUT_KEY, TAB_LAYOUT_RECOVERY_KEY } from "../src/state/tab-layout.ts";
import { viewKey } from "../src/state/store.ts";

const keys = (result: ReturnType<typeof parseTabLayout>, area: "center" | "right" = "center") => result.layout.areas[area].tabs.map(viewKey);

test("first visit and legacy migration add an unpinned center Main only once", () => {
  for (const stored of [{}, { "pivot.tabs": '[]', "pivot.main.hidden": "1" }]) {
    const result = parseTabLayout(stored);
    assert.deepEqual(keys(result), ["main"]);
    assert.equal(result.layout.areas.center.tabs[0]?.pinned, undefined);
    assert.equal(result.layout.areas.center.activeKey, "main");
    assert.deepEqual(keys(result, "right"), []);
    assert.equal(result.layout.rightCollapsed, true);
  }
  const result = parseTabLayout({ "pivot.tabs": '["#/all",{"route":"#/main","pinned":true},"#/ticket/a"]' });
  assert.deepEqual(keys(result), ["main", "all", "ticket:a"]);
  assert.equal(result.layout.areas.center.tabs[0]?.pinned, true);
});

test("legacy jobs rail survives only when selected and never duplicates center jobs", () => {
  for (const hidden of ["0", "1"]) {
    const result = parseTabLayout({ "pivot.right.view": "jobs", "pivot.main.hidden": hidden });
    assert.deepEqual(keys(result, "right"), ["jobs"]);
    assert.equal(result.layout.rightCollapsed, hidden === "1");
    assert.equal(result.layout.areas.right.activeKey, "jobs");
  }
  const result = parseTabLayout({ "pivot.tabs": '["#/jobs"]', "pivot.right.view": "jobs" });
  assert.deepEqual(keys(result), ["jobs", "main"]);
  assert.deepEqual(keys(result, "right"), []);
});

test("corrupt legacy neighbours and exact raw values survive in recovery, without mutating input", () => {
  const raw = '[null,4,"#/all","bad",{"route":"#/ticket/a","pinned":true},"#/all"]';
  const stored = Object.freeze({ "pivot.tabs": raw, "pivot.right.view": "broken", "pivot.main.width": "oops" });
  const result = parseTabLayout(stored);
  assert.deepEqual(keys(result), ["ticket:a", "all", "main"]);
  assert.deepEqual(result.recovery, stored);
  assert.ok(result.warnings.length > 0);
  const malformed = parseTabLayout({ "pivot.tabs": "{broken" });
  assert.equal(malformed.recovery["pivot.tabs"], "{broken");
});

test("width is clamped, absent width retains responsive default, and URL selects existing owner", () => {
  assert.equal(parseTabLayout({}).layout.rightWidth, undefined);
  assert.equal(parseTabLayout({ "pivot.main.width": "9999" }).layout.rightWidth, 620);
  assert.equal(parseTabLayout({ "pivot.main.width": "-1" }).layout.rightWidth, 260);
  const result = parseTabLayout({ "pivot.right.view": "jobs" }, { hash: "#/jobs" });
  assert.equal(result.layout.focusedArea, "right");
  assert.equal(result.layout.rightCollapsed, false);
  assert.deepEqual(keys(parseTabLayout({}, { hash: "#/ticket/link" })), ["main", "ticket:link"]);
});

test("URL and stored report numbers share validation; fractional legacy widths are ordinary rounding", () => {
  const result = parseTabLayout({}, { hash: `#/report/a/${"9".repeat(24)}` });
  assert.deepEqual(keys(result), ["main"]);
  assert.deepEqual(parseTabLayout({ "pivot.main.width": "300.5" }).warnings, []);
  assert.equal(parseTabLayout({ "pivot.main.width": "300.5" }).layout.rightWidth, 301);
});

test("new layout roundtrip wins over stale legacy and never resurrects Main in an empty workspace", () => {
  const empty = serializeTabLayout(emptyLayout());
  const stored = { [TAB_LAYOUT_KEY]: empty, "pivot.tabs": '["#/main"]', "pivot.right.view": "jobs" };
  const result = parseTabLayout(stored, { hash: "#/main", emptyWorkspace: true });
  assert.deepEqual(keys(result), []);
  assert.deepEqual(keys(result, "right"), []);
  assert.equal(result.source, "saved");
  assert.deepEqual(keys(parseTabLayout(stored)), []);
  assert.deepEqual(keys(parseTabLayout(stored, { hash: "#/main" })), ["main"]);
  let layout = areaTransition(emptyLayout(), { type: "open", view: { kind: "main" }, area: "right" });
  layout = areaTransition(layout, { type: "collapse-right", collapsed: true });
  const roundtrip = parseTabLayout({ [TAB_LAYOUT_KEY]: serializeTabLayout(layout) });
  assert.deepEqual(roundtrip.layout, layout);
  assert.deepEqual(parseTabLayout({ [TAB_LAYOUT_KEY]: serializeTabLayout(roundtrip.layout) }), roundtrip);
});

test("manual empty right opening is not persisted", () => {
  const layout = areaTransition(emptyLayout(), { type: "collapse-right", collapsed: false });
  const result = parseTabLayout({ [TAB_LAYOUT_KEY]: serializeTabLayout(layout) });
  assert.equal(result.layout.emptyRightOpen, false);
  assert.equal(result.layout.rightCollapsed, true);
});

test("damaged new layout recovers legacy with its original preserved; future version stays read-only", () => {
  for (const raw of ["{bad", JSON.stringify({ version: 1, areas: {} })]) {
    const result = parseTabLayout({ [TAB_LAYOUT_KEY]: raw, "pivot.tabs": '["#/all"]' });
    assert.equal(result.recovery[TAB_LAYOUT_KEY], raw);
    assert.deepEqual(keys(result), ["all", "main"]);
    assert.equal(result.writable, true);
  }
  const future = parseTabLayout({ [TAB_LAYOUT_KEY]: '{"version":2}', "pivot.tabs": '["#/all"]' });
  assert.equal(future.writable, false);
  assert.deepEqual(keys(future), ["main"]);
  const writes: string[] = [];
  assert.equal(saveTabLayout({ setItem: (key) => { writes.push(key); } }, future).saved, false);
  assert.deepEqual(writes, []);
  const linked = parseTabLayout({ [TAB_LAYOUT_KEY]: '{"version":2}' }, { hash: "#/ticket/link" });
  assert.deepEqual(keys(linked), ["main", "ticket:link"]);
  assert.equal(linked.writable, false);
});

test("new layout validates duplicate ownership, active references, routes, and pin order with recovery", () => {
  const raw = JSON.stringify({ version: 1, areas: { center: { tabs: ["#/all", { route: "#/main", pinned: true }, "bad"], activeKey: "missing" }, right: { tabs: ["#/main", "#/jobs"], activeKey: "main" } }, focusedArea: "right", rightCollapsed: false, rightWidth: 900 });
  const result = parseTabLayout({ [TAB_LAYOUT_KEY]: raw });
  assert.equal(result.recovery[TAB_LAYOUT_KEY], raw);
  assert.deepEqual(keys(result), ["main", "all"]);
  assert.deepEqual(keys(result, "right"), ["jobs"]);
  assert.equal(result.layout.areas.center.activeKey, "main");
  assert.equal(result.layout.areas.right.activeKey, "jobs");
  assert.equal(result.layout.rightWidth, 620);
});

test("malformed JSON shapes never throw or silently discard their originals", () => {
  for (const value of [null, 1, false, "text", {}, [null], { version: "1" }, { version: 1 }, { version: 1, areas: null }]) {
    const raw = JSON.stringify(value);
    for (const key of [TAB_LAYOUT_KEY, "pivot.tabs"]) {
      const result = parseTabLayout({ [key]: raw });
      assert.equal(result.recovery[key], raw);
      assert.deepEqual(keys(result), ["main"]);
    }
  }
});

test("backup precedes layout write; quota failure never overwrites corrupt raw or deletes legacy", () => {
  const result = parseTabLayout({ [TAB_LAYOUT_KEY]: "{bad", "pivot.tabs": '["#/all"]' });
  const writes: [string, string][] = [];
  const ok = saveTabLayout({ setItem: (key, value) => { writes.push([key, value]); } }, result);
  assert.equal(ok.saved, true);
  assert.deepEqual(writes.map(([key]) => key), [TAB_LAYOUT_RECOVERY_KEY, TAB_LAYOUT_KEY]);
  assert.equal(JSON.parse(writes[0]?.[1] ?? "{}")[TAB_LAYOUT_KEY], "{bad");
  const failedWrites: string[] = [];
  const failure = saveTabLayout({ setItem: (key) => { failedWrites.push(key); throw new Error("quota"); } }, result);
  assert.equal(failure.saved, false);
  assert.deepEqual(failedWrites, [TAB_LAYOUT_RECOVERY_KEY]);
  assert.equal(saveTabLayout({ setItem: () => { throw new Error("quota"); } }, parseTabLayout({})).saved, false);
  const values: Record<string, string> = { [TAB_LAYOUT_KEY]: "{bad", "pivot.tabs": '["#/all"]' };
  const afterBackup = saveTabLayout({ setItem: (key, value) => {
    if (key === TAB_LAYOUT_KEY) throw new Error("quota");
    values[key] = value;
  } }, result);
  assert.equal(afterBackup.saved, false);
  assert.equal(values[TAB_LAYOUT_KEY], "{bad");
  assert.equal(values["pivot.tabs"], '["#/all"]');
  assert.equal(JSON.parse(values[TAB_LAYOUT_RECOVERY_KEY] ?? "{}")[TAB_LAYOUT_KEY], "{bad");
});
