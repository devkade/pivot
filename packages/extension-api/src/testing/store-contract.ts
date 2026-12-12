// The cases every implementation of `SourceContext.store` must hold (C1). The core's store and the in-memory double run
// this same list, so a test that passes against the double says something about the core: the two may differ in where the
// bytes go, never in what a key is, what a value may be, when the store is full, or what a newer format does.
import type { ExtensionStateValue, ExtensionStore } from "../context.ts";
import { STORE_KEY_MAX, STORE_MAX_BYTES, STORE_FORMAT, StoreRefusal, storeBytes } from "../store.ts";
import type { ContractCase } from "./contract.ts";

/** One opened store, and the way to open it again after a restart of whatever holds it. */
export interface StoreHarness {
  readonly store: ExtensionStore;
  // The store after a restart of its holder: same keys, same values. Absent: the double keeps itself, so `store` is it.
  restart?(): Promise<ExtensionStore>;
  dispose?(): Promise<void>;
}

const refusalOf = async (work: Promise<unknown>): Promise<StoreRefusal> => {
  try {
    await work;
  } catch (error) {
    if (error instanceof StoreRefusal) return error;
    throw error;
  }
  throw new Error("the store accepted a write it should have refused");
};

const countOf = (current: ExtensionStateValue | undefined): number => (typeof current?.n === "number" ? current.n : 0);

/** The store contract: `open` hands a fresh store (and its restart) for each case, and is called once per case. */
export function storeContractCases(open: () => Promise<StoreHarness>): readonly ContractCase[] {
  const cases: ContractCase[] = [];
  const add = (name: string, run: (store: ExtensionStore, harness: StoreHarness) => Promise<void>): void => {
    cases.push({
      name,
      async run() {
        const harness = await open();
        try {
          await run(harness.store, harness);
        } finally {
          await harness.dispose?.();
        }
      },
    });
  };

  add("a key nobody committed reads as nothing, and reading writes nothing", async (store) => {
    if ((await store.read("never")) !== undefined) throw new Error("a key nobody committed read as a value");
  });

  add("a committed value reads back as it was committed", async (store) => {
    const committed = await store.commit("record", () => ({ version: 1, next: 7, tags: ["a"], nested: { deep: true } }));
    if (JSON.stringify(committed) !== JSON.stringify({ version: 1, next: 7, tags: ["a"], nested: { deep: true } })) {
      throw new Error(`the commit answered ${JSON.stringify(committed)}`);
    }
    const read = await store.read("record");
    if (JSON.stringify(read) !== JSON.stringify(committed)) throw new Error(`the read answered ${JSON.stringify(read)}`);
  });

  add("the update function is given what was there, and two commits are ordered", async (store) => {
    const seen: boolean[] = [];
    await store.commit("count", (current) => {
      seen.push(current === undefined);
      return { n: countOf(current) + 1 };
    });
    await store.commit("count", (current) => ({ n: countOf(current) + 1 }));
    const read = await store.read("count");
    if (seen[0] !== true) throw new Error("the first commit was not told that nothing was stored");
    if (JSON.stringify(read) !== JSON.stringify({ n: 2 })) throw new Error(`the second commit did not see the first: ${JSON.stringify(read)}`);
  });

  add("the value survives a restart of the store's holder", async (store, harness) => {
    await store.commit("record", () => ({ kept: true }));
    const reopened = harness.restart === undefined ? store : await harness.restart();
    const read = await reopened.read("record");
    if (JSON.stringify(read) !== JSON.stringify({ kept: true })) throw new Error(`the reopened store answered ${JSON.stringify(read)}`);
  });

  add("a blank key is refused", async (store) => {
    const refusal = await refusalOf(store.commit("  ", () => ({ x: 1 })));
    if (refusal.reason !== "bad-key") throw new Error(`a blank key was refused for ${refusal.reason}`);
  });

  add("a key longer than the limit is refused", async (store) => {
    const refusal = await refusalOf(store.commit("k".repeat(STORE_KEY_MAX + 1), () => ({ x: 1 })));
    if (refusal.reason !== "bad-key") throw new Error(`an oversized key was refused for ${refusal.reason}`);
  });

  add("values JSON cannot carry are refused instead of quietly changed", async (store) => {
    const refusals = await Promise.all([
      refusalOf(store.commit("record", () => ({ x: undefined }) as unknown as ExtensionStateValue)),
      refusalOf(store.commit("record", () => ({ when: Number.NaN }))),
      refusalOf(store.commit("record", () => ({ list: [() => 1] }) as unknown as ExtensionStateValue)),
      refusalOf(store.commit("record", () => [1, 2] as unknown as ExtensionStateValue)),
      refusalOf(store.commit("record", () => cyclic())),
    ]);
    for (const refusal of refusals) {
      if (refusal.reason !== "not-json") throw new Error(`a value JSON cannot carry was refused for ${refusal.reason}`);
    }
  });

  add("a refused commit stores nothing, so the value before it stands", async (store) => {
    await store.commit("record", () => ({ before: true }));
    await refusalOf(store.commit("record", () => ({ big: "x".repeat(STORE_MAX_BYTES) })));
    const read = await store.read("record");
    if (JSON.stringify(read) !== JSON.stringify({ before: true })) throw new Error(`the refused commit changed the value to ${JSON.stringify(read)}`);
  });

  add("an update that throws stores nothing, even when it changed what it was given", async (store) => {
    await store.commit("record", () => ({ before: true }));
    let threw = "";
    try {
      await store.commit("record", (current) => {
        (current as Record<string, unknown>).before = false;
        throw new Error("the extension gave up");
      });
    } catch (error) {
      threw = (error as Error).message;
    }
    if (threw !== "the extension gave up") throw new Error(`the throwing update was reported as "${threw}"`);
    const read = await store.read("record");
    if (JSON.stringify(read) !== JSON.stringify({ before: true })) throw new Error(`the throwing update changed the value to ${JSON.stringify(read)}`);
  });

  add("one entry's keys together may not pass the limit, and the limit itself is allowed", async (store) => {
    const atLimit = fullValue("full");
    await store.commit("full", () => atLimit);
    const over = await refusalOf(store.commit("over", () => ({})));
    if (over.reason !== "too-large") throw new Error(`the entry over its limit was refused for ${over.reason}`);
    // The value that fits is still there, and a commit that stays inside the limit still lands.
    const read = await store.read("full");
    if (read === undefined) throw new Error("the value at the limit was lost");
    await store.commit("full", () => ({ s: "small" }));
  });

  return cases;
}

/** A JSON object that makes one entry's whole store exactly `STORE_MAX_BYTES`, under `key`. */
function fullValue(key: string): ExtensionStateValue {
  let size = STORE_MAX_BYTES;
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const candidate: ExtensionStateValue = { s: "x".repeat(Math.max(0, size)) };
    const total = storeBytes({ [key]: candidate });
    if (total === STORE_MAX_BYTES) return candidate;
    size += STORE_MAX_BYTES - total;
  }
  throw new Error("the contract could not build a value exactly at the limit");
}

function cyclic(): ExtensionStateValue {
  const value: Record<string, unknown> = {};
  value.self = value;
  return value as ExtensionStateValue;
}

/** The format a store reports when a document was written by a newer Pivot. */
export const NEWER_FORMAT = STORE_FORMAT + 1;
