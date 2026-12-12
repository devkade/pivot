import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import type { ExtensionStateValue, ExtensionStore, TriggerAPI } from "@pivot/extension-api";
import { CoreError } from "../src/index.ts";
import { createFakeExecutor } from "@pivot/extension-api/testing";
import { say, scripted, startPivot } from "./kit.ts";

const OPTIONS = { timeout: 30_000 };

// What one Source does while the core starts it. The store is reached here, exactly as an extension reaches it: the
// Source contract, not a messenger's, is what the core hands the store to (R-24's filler: this extension fills the
// Source contract alone and needs no change in the core).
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

// Everything a script read, wrote or had refused, so one refused commit becomes an assertion rather than a failed open.
function recorder() {
  const seen: [string, unknown][] = [];
  const failures = new Map<string, unknown>();
  return {
    seen,
    failures,
    value<T = unknown>(what: string): T {
      const found = seen.find(([label]) => label === what);
      assert.ok(found, `the script never reached "${what}"; it reached ${JSON.stringify(seen.map(([label]) => label))}`);
      return found[1] as T;
    },
    async attempt(what: string, work: () => Promise<unknown>): Promise<void> {
      try {
        seen.push([what, await work()]);
      } catch (error) {
        failures.set(what, error);
      }
    },
  };
}

// A core with no messenger and nothing to run: every test here is about what the store keeps, so no model call is made.
const BASE = { main: scripted(() => say("unused")), executor: createFakeExecutor(), messengerless: true } as const;

const countOf = (current: ExtensionStateValue | undefined): number => (typeof current?.n === "number" ? current.n : 0);

test("store: a Source commits a value and reads it back, and another entry cannot see its key", OPTIONS, async () => {
  const first = recorder();
  const second = recorder();
  const pivot = await startPivot({
    ...BASE,
    sources: [
      sourceOf("store-one", async (store) => {
        await first.attempt("read before any commit", () => store.read("schedules"));
        await first.attempt("commit", () => store.commit("schedules", (current) => ({ items: [], toldNothingStored: current === undefined })));
        await first.attempt("read back", () => store.read("schedules"));
      }),
      sourceOf("store-two", async (store) => {
        await second.attempt("read another entry's key", () => store.read("schedules"));
        await second.attempt("commit its own", () => store.commit("schedules", () => ({ mine: true })));
      }),
    ],
  });
  try {
    assert.deepEqual([...first.failures], []);
    assert.deepEqual([...second.failures], []);
    assert.equal(first.value("read before any commit"), undefined);
    // The update function is told what was there; nothing had been committed yet.
    assert.deepEqual(first.value("commit"), { items: [], toldNothingStored: true });
    assert.deepEqual(first.value("read back"), { items: [], toldNothingStored: true });
    // Same key, other entry: the first entry's value is not reachable from here.
    assert.equal(second.value("read another entry's key"), undefined);
    assert.deepEqual(second.value("commit its own"), { mine: true });
  } finally {
    await pivot.stop();
  }
});

test("store: the value survives a restart of the core on the same storage", OPTIONS, async () => {
  const directory = mkdtempSync(join(tmpdir(), "pivot-store-"));
  const file = join(directory, "pivot.sqlite");
  try {
    const wrote = recorder();
    const first = await startPivot({
      ...BASE,
      storage: await openNodeSqliteStorage(file),
      sources: [
        sourceOf("durable", async (store) => {
          await wrote.attempt("commit before restart", () => store.commit("record", () => ({ version: 1, next: 7 })));
        }),
      ],
    });
    await first.stop();
    assert.deepEqual(wrote.value("commit before restart"), { version: 1, next: 7 });

    const read = recorder();
    const second = await startPivot({
      ...BASE,
      storage: await openNodeSqliteStorage(file),
      sources: [
        sourceOf("durable", async (store) => {
          await read.attempt("read after restart", () => store.read("record"));
          await read.attempt("read a key nobody wrote", () => store.read("never"));
        }),
      ],
    });
    try {
      assert.deepEqual([...read.failures], []);
      assert.deepEqual(read.value("read after restart"), { version: 1, next: 7 });
      assert.equal(read.value("read a key nobody wrote"), undefined);
    } finally {
      await second.stop();
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("store: two commits of one key are ordered and the second sees the first", OPTIONS, async () => {
  const counter = recorder();
  const pivot = await startPivot({
    ...BASE,
    sources: [
      sourceOf("ordered", async (store) => {
        for (const label of ["first", "second", "third"]) {
          await counter.attempt(label, () => store.commit("count", (current) => ({ n: countOf(current) + 1 })));
        }
        await counter.attempt("read", () => store.read("count"));
      }),
    ],
  });
  try {
    assert.deepEqual([...counter.failures], []);
    assert.deepEqual(counter.value("third"), { n: 3 });
    assert.deepEqual(counter.value("read"), { n: 3 });
  } finally {
    await pivot.stop();
  }
});

test("store: a value over the cap is refused, names the cap, and leaves the stored value as it was", OPTIONS, async () => {
  const capped = recorder();
  const pivot = await startPivot({
    ...BASE,
    sources: [
      sourceOf("capped", async (store) => {
        await capped.attempt("small commit", () => store.commit("record", () => ({ kept: true })));
        await capped.attempt("oversized commit", () => store.commit("record", () => ({ big: "x".repeat(1024 * 1024) })));
        await capped.attempt("read", () => store.read("record"));
        await capped.attempt("commit a value JSON cannot carry", () => store.commit("record", () => ({ cycle: circular() })));
        await capped.attempt("read again", () => store.read("record"));
      }),
    ],
  });
  try {
    const oversized = capped.failures.get("oversized commit");
    assert.ok(oversized instanceof CoreError, `a refused commit rejects with a CoreError, got ${String(oversized)}`);
    assert.equal(oversized.code, "invalid_input");
    assert.match(oversized.message, /one key holds at most 1048576 bytes/);
    const unencodable = capped.failures.get("commit a value JSON cannot carry");
    assert.ok(unencodable instanceof CoreError);
    assert.match(unencodable.message, /not JSON/);
    // Only the refused commits failed: the value the first commit stored is untouched.
    assert.deepEqual(capped.value("read"), { kept: true });
    assert.deepEqual(capped.value("read again"), { kept: true });
  } finally {
    await pivot.stop();
  }
});

function circular(): unknown {
  const value: Record<string, unknown> = {};
  value.self = value;
  return value;
}

test("store: an update that throws stores nothing", OPTIONS, async () => {
  const thrown = recorder();
  const pivot = await startPivot({
    ...BASE,
    sources: [
      sourceOf("failing", async (store) => {
        await thrown.attempt("commit", () => store.commit("record", () => ({ before: true })));
        await thrown.attempt("throwing update", () =>
          store.commit("record", () => {
            throw new Error("the extension gave up");
          }),
        );
        await thrown.attempt("read", () => store.read("record"));
      }),
    ],
  });
  try {
    assert.equal((thrown.failures.get("throwing update") as Error | undefined)?.message, "the extension gave up");
    assert.deepEqual(thrown.value("read"), { before: true });
  } finally {
    await pivot.stop();
  }
});

test("store: the store has no scan, so an entry reaches its own records by a key it kept", OPTIONS, async () => {
  const shaped = recorder();
  const pivot = await startPivot({
    ...BASE,
    sources: [
      sourceOf("no-scan", async (store) => {
        shaped.seen.push(["keys", Object.keys(store).sort()]);
        await store.commit("index", () => ({ keys: ["a", "b"] }));
        await shaped.attempt("one of them", () => store.read("a"));
      }),
    ],
  });
  try {
    assert.deepEqual(shaped.value("keys"), ["commit", "read"]);
    assert.equal(shaped.value("one of them"), undefined);
  } finally {
    await pivot.stop();
  }
});
