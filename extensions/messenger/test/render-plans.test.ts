import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryStore } from "@pivot/extension-api/testing";
import { renderPlans } from "../src/render-plans.ts";

const big = (index: number): string => `${index}`.padEnd(60_000, "x");

test("before start, unanswered renderings also survive the settled cache limit (#733)", async () => {
  const plans = renderPlans(undefined);
  for (let i = 0; i < 70; i++) await plans.put(`msg-${i}`, `text-${i}`);
  assert.equal(await plans.get("msg-0"), "text-0");
});

test("an unsettled receipt's rendering survives newer plans filling the store (#699)", async () => {
  const store = createMemoryStore();
  const plans = renderPlans(store);
  await plans.put("pending", big(0));
  for (let index = 1; index <= 19; index++) {
    await plans.put(`settled-${index}`, big(index));
    await plans.settle(`settled-${index}`);
  }
  const fresh = renderPlans(store);
  assert.equal(await fresh.get("pending"), big(0), "a receipt still in doubt keeps its first rendering");
  assert.equal(await fresh.get("settled-1"), undefined, "a settled send's oldest rendering made room for it");
});

test("a full entry refuses a new plan until an unanswered send settles (#733)", async () => {
  const store = createMemoryStore();
  const plans = renderPlans(store);
  for (let index = 0; index < 17; index++) await plans.put(`msg-${index}`, big(index));
  await assert.rejects(plans.put("new", big(17)), /limit/);
  assert.equal(await plans.get("new"), undefined);
  const fresh = renderPlans(store);
  for (let index = 0; index < 17; index++) assert.equal(await fresh.get(`msg-${index}`), big(index));
  await fresh.settle("msg-1");
  await fresh.put("new", big(17));
  assert.equal(await renderPlans(store).get("new"), big(17));
  assert.equal(await renderPlans(store).get("msg-0"), big(0));
});
