import assert from "node:assert/strict";
import { test } from "node:test";
import { pivotPaths } from "../src/paths.ts";

test("without PIVOT_HOME the instance is ~/.pivot/bot and ~/.pivot/agent", () => {
  assert.deepEqual(pivotPaths({}, "/h"), { botDir: "/h/.pivot/bot", agentDir: "/h/.pivot/agent" });
  assert.deepEqual(pivotPaths({ PIVOT_HOME: "" }, "/h"), { botDir: "/h/.pivot/bot", agentDir: "/h/.pivot/agent" });
});

test("PIVOT_HOME moves bot and agent under it and leaves HOME alone", () => {
  assert.deepEqual(pivotPaths({ PIVOT_HOME: "/x/dev" }, "/h"), { botDir: "/x/dev/bot", agentDir: "/x/dev/agent" });
});

test("a relative PIVOT_HOME is rejected", () => {
  assert.throws(() => pivotPaths({ PIVOT_HOME: "dev" }, "/h"), /absolute/);
});
