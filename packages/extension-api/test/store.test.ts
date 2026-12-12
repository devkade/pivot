import assert from "node:assert/strict";
import { test } from "node:test";
import type { ExtensionStateValue } from "../src/context.ts";
import {
  checkStoreFormat,
  checkStoreKey,
  commitToStore,
  copyValue,
  STORE_FORMAT,
  STORE_KEY_MAX,
  STORE_MAX_BYTES,
  StoreRefusal,
  storeBytes,
} from "../src/store.ts";
import { createMemoryStore, registerContract, storeContractCases } from "../src/testing/index.ts";

// The in-memory double of the core's store, held to the same contract the core's own store runs in
// packages/core/test/extension-state.test.ts.
registerContract(
  "extension store (memory)",
  storeContractCases(async () => ({ store: createMemoryStore() })),
);

const refusal = (work: () => unknown): StoreRefusal => {
  try {
    work();
  } catch (error) {
    if (error instanceof StoreRefusal) return error;
    throw error;
  }
  throw new Error("the model accepted something it should have refused");
};

test("store model: a key is a non-empty string within its limit", () => {
  assert.equal(checkStoreKey("schedules"), "schedules");
  assert.equal(refusal(() => checkStoreKey("")).reason, "bad-key");
  assert.equal(refusal(() => checkStoreKey("   ")).reason, "bad-key");
  assert.equal(refusal(() => checkStoreKey(7 as unknown as string)).reason, "bad-key");
  assert.equal(checkStoreKey("k".repeat(STORE_KEY_MAX)), "k".repeat(STORE_KEY_MAX));
  assert.equal(refusal(() => checkStoreKey("k".repeat(STORE_KEY_MAX + 1))).reason, "bad-key");
});

test("store model: only JSON an encoder keeps whole is a value", () => {
  assert.deepEqual(commitToStore({}, "record", () => ({ deep: { list: [1, null, "x"] } })).values, { record: { deep: { list: [1, null, "x"] } } });
  for (const bad of [
    () => undefined,
    () => ({ x: undefined }),
    () => ({ when: Number.NaN }),
    () => ({ when: Number.POSITIVE_INFINITY }),
    () => ({ fn: () => 1 }),
    () => ({ big: 1n }),
    () => ({ nested: { sym: Symbol("s") } }),
    () => ({ date: new Date(0) }),
    () => [1, 2],
    () => {
      const value: Record<string, unknown> = {};
      value.self = value;
      return value;
    },
  ]) {
    const outcome = refusal(() => commitToStore({}, "record", bad as () => ExtensionStateValue));
    assert.equal(outcome.reason, "not-json", `${String(bad)} was refused for ${outcome.reason}`);
  }
});

test("store model: the entry's keys together hold the limit, counted in bytes rather than characters", () => {
  // 349,526 three-byte characters and the wrapper are 1,048,578 bytes: over the limit although the string alone is under it.
  const multibyte = { s: "가".repeat(349_526) };
  const total = storeBytes({ full: multibyte as ExtensionStateValue });
  assert.ok(total > STORE_MAX_BYTES, `the multibyte value is ${total} bytes`);
  assert.equal(refusal(() => commitToStore({}, "full", () => multibyte as ExtensionStateValue)).reason, "too-large");
  // The same value fits once it is small enough that the entry stays inside the limit.
  const fits = { s: "가".repeat(349_000) };
  assert.ok(storeBytes({ full: fits }) <= STORE_MAX_BYTES);
  assert.deepEqual(commitToStore({}, "full", () => fits).values, { full: fits });
});

test("store model: a commit copies what it is given, so a change outside the commit is not stored", () => {
  const stored: Record<string, ExtensionStateValue> = { record: { kept: true } };
  const { values } = commitToStore(stored, "record", (current) => {
    const changed = current as Record<string, unknown>;
    changed.kept = false;
    return changed;
  });
  assert.deepEqual(stored.record, { kept: true }, "the values the store held were changed by the update");
  assert.deepEqual(values.record, { kept: false });
  const copied = copyValue(values.record as ExtensionStateValue);
  (copied as Record<string, unknown>).kept = "changed";
  assert.deepEqual(values.record, { kept: false });
});

test("store model: a document written by a newer Pivot is refused, and one from an older one is taken", () => {
  assert.equal(checkStoreFormat(STORE_FORMAT), STORE_FORMAT);
  assert.equal(refusal(() => checkStoreFormat(STORE_FORMAT + 1)).reason, "newer-format");
  // A format below the current one is read as this Pivot's own: only a newer document is beyond it.
  assert.equal(checkStoreFormat(STORE_FORMAT - 1), STORE_FORMAT);
  assert.equal(checkStoreFormat(0), STORE_FORMAT);
  assert.equal(checkStoreFormat(undefined), STORE_FORMAT);
});

test("store model: the double refuses what the core refuses, including a newer format", async () => {
  const store = createMemoryStore();
  store.format = STORE_FORMAT + 1;
  await assert.rejects(store.read("anything"), (error: unknown) => error instanceof StoreRefusal && error.reason === "newer-format");
  await assert.rejects(
    store.commit("anything", () => ({})),
    (error: unknown) => error instanceof StoreRefusal && error.reason === "newer-format",
  );
});
