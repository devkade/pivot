// The one reading of a tab strip that both areas share (src/state/tabs.ts): the order the arrow keys walk. What closes,
// what a pin keeps and where a close lands belong to the two-area model (test/tab-areas.test.ts).

import assert from "node:assert/strict";
import { test } from "node:test";
import { stepTab } from "../src/state/tabs.ts";

import type { View } from "../src/state/types.ts";
const MAIN: View = { kind: "main" };
const ALL: View = { kind: "all" };
const ticket = (id: string): View => ({ kind: "ticket", id });

test("the arrow keys walk a strip's tabs in their order and wrap at either end", () => {
  const tabs = [ticket("A"), ALL, ticket("B")];
  assert.deepEqual(stepTab(tabs, ticket("A"), 1), ALL);
  assert.deepEqual(stepTab(tabs, ALL, 1), ticket("B"));
  assert.deepEqual(stepTab(tabs, ticket("B"), 1), ticket("A"), "right from the last is the first");
  assert.deepEqual(stepTab(tabs, ticket("A"), -1), ticket("B"), "left from the first is the last");
  assert.deepEqual(stepTab(tabs, ALL, -1), ticket("A"));
  assert.deepEqual(stepTab(tabs, MAIN, 1), ticket("A"), "from no tab, either arrow starts at the first");
  assert.equal(stepTab([], ALL, 1), undefined);
});
