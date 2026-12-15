import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryStore } from "@pivot/extension-api/testing";
import { renderPlans } from "../src/render-plans.ts";

const big = (index: number): string => `${index}`.padEnd(60_000, "x");
// The settled marker a send leaves on its plan is what the fix adds; the call shape below is that method.
const settle = (plans: ReturnType<typeof renderPlans>, messageId: string): Promise<void> =>
  (plans as unknown as { settle(id: string): Promise<void> }).settle(messageId);

test("an unsettled receipt's rendering survives newer plans filling the store (#699)", async () => {
  const store = createMemoryStore();
  const plans = renderPlans(store);
  await plans.put("pending", big(0));
  for (let index = 1; index <= 19; index++) {
    await plans.put(`settled-${index}`, big(index));
    await settle(plans, `settled-${index}`);
  }
  const fresh = renderPlans(store);
  assert.equal(await fresh.get("pending"), big(0), "a receipt still in doubt keeps its first rendering");
  assert.equal(await fresh.get("settled-1"), undefined, "a settled send's oldest rendering made room for it");
});

test("a full entry store keeps the newest rendering rather than refusing every new plan (#699)", async () => {
  // The entry's store holds a megabyte for all its keys together; 20 renderings of 60 KB reach it.
  const store = createMemoryStore();
  const plans = renderPlans(store);
  for (let index = 0; index < 20; index++) await plans.put(`msg-${index}`, big(index));
  const fresh = renderPlans(store);
  assert.equal(await fresh.get("msg-19"), big(19), "the newest rendering is durable after a restart");
  assert.equal(await fresh.get("msg-0"), undefined, "the oldest rendering made room for it");
});
