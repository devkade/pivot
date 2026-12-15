import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryStore } from "@pivot/extension-api/testing";
import { renderPlans } from "../src/render-plans.ts";

const big = (index: number): string => `${index}`.padEnd(60_000, "x");

test("a full entry store keeps the newest rendering rather than refusing every new plan (#699)", async () => {
  // The entry's store holds a megabyte for all its keys together; 20 renderings of 60 KB reach it.
  const store = createMemoryStore();
  const plans = renderPlans(store);
  for (let index = 0; index < 20; index++) await plans.put(`msg-${index}`, big(index));
  const fresh = renderPlans(store);
  assert.equal(await fresh.get("msg-19"), big(19), "the newest rendering is durable after a restart");
  assert.equal(await fresh.get("msg-0"), undefined, "the oldest rendering made room for it");
});
