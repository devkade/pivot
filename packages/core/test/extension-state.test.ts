import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import type { ExtensionStateValue, ExtensionStore, TriggerAPI } from "@pivot/extension-api";
import { createFakeExecutor, registerContract, storeContractCases, type StoreHarness } from "@pivot/extension-api/testing";
import { StoreRefusal } from "@pivot/extension-api";
import { readOnlySourceContext } from "../src/watchdogs.ts";
import { say, scripted, startPivot } from "./kit.ts";

const OPTIONS = { timeout: 60_000 };

// A core with no messenger and nothing to run: every test here is about what the extension store keeps, so no model call
// is made.
const BASE = { main: scripted(() => say("unused")), executor: createFakeExecutor(), messengerless: true } as const;

// What one Source does while the core starts it. Nothing here names the schedule that will use the store: this is R-24's
// third filler, an extension that fills the Source contract alone and needs no change in the core.
type Script = (store: ExtensionStore) => Promise<void>;

function sourceOf(name: string, run: Script): TriggerAPI {
  return {
    name,
    async start(_receive, context) {
      await run(context.store);
      return { stop: async () => {} };
    },
  };
}

// One opened core and the store it handed a Source: the very object an extension is given, with a restart that reopens the
// same database so the shared contract can check what survived.
async function openCoreStore(directory: string, file: string): Promise<StoreHarness & { stop(): Promise<void> }> {
  let store: ExtensionStore | undefined;
  const pivot = await startPivot({
    ...BASE,
    storage: await openNodeSqliteStorage(join(directory, file)),
    sources: [
      {
        name: "filler",
        async start(_receive, context) {
          store = context.store;
          return { stop: async () => {} };
        },
      },
    ],
  });
  if (store === undefined) throw new Error("the core started the source without a store");
  return {
    store,
    async restart() {
      await pivot.stop();
      let reopened: ExtensionStore | undefined;
      await startPivot({
        ...BASE,
        storage: await openNodeSqliteStorage(join(directory, file)),
        sources: [
          {
            name: "filler",
            async start(_receive, context) {
              reopened = context.store;
              return { stop: async () => {} };
            },
          },
        ],
      });
      if (reopened === undefined) throw new Error("the reopened core started the source without a store");
      return reopened;
    },
    stop: () => pivot.stop(),
  };
}

// The shared store contract, run against the core's own store: the same cases the in-memory double passes in
// packages/extension-api/test/store.test.ts.
registerContract(
  "extension store (core)",
  storeContractCases(async () => {
    const directory = mkdtempSync(join(tmpdir(), "pivot-store-"));
    const opened = await openCoreStore(directory, "contract.sqlite");
    return {
      store: opened.store,
      restart: opened.restart,
      async dispose() {
        await opened.stop();
        rmSync(directory, { recursive: true, force: true });
      },
    };
  }),
);

test("store: another entry cannot see a key, before or after it writes its own", OPTIONS, async () => {
  const seen: Record<string, unknown> = {};
  const pivot = await startPivot({
    ...BASE,
    sources: [
      sourceOf("store-one", async (store) => {
        seen.beforeTwo = await store.read("schedules");
        await store.commit("schedules", () => ({ mine: "one" }));
        seen.afterTwo = await store.read("schedules");
      }),
      sourceOf("store-two", async (store) => {
        seen.twoReads = await store.read("schedules");
        await store.commit("schedules", () => ({ mine: "two" }));
      }),
    ],
  });
  try {
    assert.equal(seen.twoReads, undefined, "the second entry saw the first entry's key");
    assert.deepEqual(seen.beforeTwo, undefined);
    assert.deepEqual(seen.afterTwo, { mine: "one" }, "the first entry's own key was changed by the second entry");
  } finally {
    await pivot.stop();
  }
});

test("store: two commits of one key start together and both land", OPTIONS, async () => {
  const read: unknown[] = [];
  const pivot = await startPivot({
    ...BASE,
    sources: [
      sourceOf("overlap", async (store) => {
        // Started together on purpose: a read-modify-write split across two commits loses one of these.
        await Promise.all([
          store.commit("count", (current) => ({ n: countOf(current) + 1 })),
          store.commit("count", (current) => ({ n: countOf(current) + 1 })),
        ]);
        read.push(await store.read("count"));
      }),
    ],
  });
  try {
    assert.deepEqual(read[0], { n: 2 }, "the two overlapping commits did not both land");
  } finally {
    await pivot.stop();
  }
});

function countOf(current: ExtensionStateValue | undefined): number {
  return typeof current?.n === "number" ? current.n : 0;
}

test("store: an entry over its limit, and a value JSON cannot carry, are refused with the reason", OPTIONS, async () => {
  const failures = new Map<string, unknown>();
  const read: unknown[] = [];
  const pivot = await startPivot({
    ...BASE,
    sources: [
      sourceOf("capped", async (store) => {
        await store.commit("kept", () => ({ kept: true }));
        await attempt(failures, "over", () => store.commit("big", () => ({ big: "x".repeat(1024 * 1024) })));
        await attempt(failures, "undefined", () => store.commit("kept", () => ({ x: undefined }) as unknown as ExtensionStateValue));
        await attempt(failures, "array", () => store.commit("kept", () => [1, 2] as unknown as ExtensionStateValue));
        read.push(await store.read("kept"));
      }),
    ],
  });
  try {
    const over = failures.get("over");
    assert.ok(over instanceof StoreRefusal, `an over-limit commit rejects with a StoreRefusal, got ${String(over)}`);
    assert.equal(over.reason, "too-large");
    assert.match(over.message, /the limit is 1048576/);
    const undefinedField = failures.get("undefined");
    assert.ok(undefinedField instanceof StoreRefusal);
    assert.equal(undefinedField.reason, "not-json");
    assert.match(undefinedField.message, /undefined, which JSON cannot carry/);
    assert.equal((failures.get("array") as StoreRefusal).reason, "not-json");
    assert.deepEqual(read[0], { kept: true }, "a refused commit changed the stored value");
  } finally {
    await pivot.stop();
  }
});

async function attempt(failures: Map<string, unknown>, name: string, work: () => Promise<unknown>): Promise<void> {
  try {
    await work();
  } catch (error) {
    failures.set(name, error);
  }
}

test("store: the store has no scan, so an entry reaches its records by a key it kept", OPTIONS, async () => {
  const shape: unknown[] = [];
  const pivot = await startPivot({
    ...BASE,
    sources: [
      sourceOf("no-scan", async (store) => {
        shape.push(Object.keys(store).sort());
        await store.commit("index", () => ({ keys: ["record-1"] }));
        await store.commit("record-1", () => ({ body: "one" }));
        const index = (await store.read("index")) as { keys: string[] };
        shape.push(await store.read(index.keys[0]!));
        shape.push(await store.read("record-2"));
      }),
    ],
  });
  try {
    assert.deepEqual(shape[0], ["commit", "read"], "the store itself offers only a read and a commit");
    assert.deepEqual(shape[1], { body: "one" });
    assert.equal(shape[2], undefined);
  } finally {
    await pivot.stop();
  }
});

test("store: a Watchdog's context refuses the store rather than sharing an entry's", OPTIONS, async () => {
  const context = readOnlySourceContext();
  await assert.rejects(context.store.read("anything"), /the Watchdog has no store/);
  await assert.rejects(
    context.store.commit("anything", () => ({})),
    /the Watchdog has no store/,
  );
});
