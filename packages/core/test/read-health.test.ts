import assert from "node:assert/strict";
import { test } from "node:test";
import type { LiveState, TaskId } from "@earendil-works/pi-durable";
import type { HealthEntry } from "@pivot/extension-api";
import { mainCompactionEntry } from "../src/read.ts";
import { T0, withReads } from "./read-kit.ts";
import { TEST_OPTIONS } from "./recovery-kit.ts";

const keysOf = (board: readonly HealthEntry[]): string[] => board.map((entry) => entry.key);

test("RH1: the board holds the messenger entries and core/main-compaction ok, sorted by key", TEST_OPTIONS, async () => {
  await withReads({}, async ({ pivot, clock }) => {
    clock.set(T0 + 42);
    const board = await pivot.core.read({ kind: "health" });
    assert.deepEqual(keysOf(board), [...keysOf(board)].sort());
    assert.deepEqual(keysOf(board), ["core/main-compaction", `${pivot.messenger.name}/connection`]);
    const core = board.find((entry) => entry.key === "core/main-compaction")!;
    assert.equal(core.status, "ok");
    assert.equal(core.updatedAt, T0 + 42, "the core's clock at read time");
    assert.equal(board.find((entry) => entry.key.endsWith("/connection"))?.status, "ok");
  });
});

test("RH2: the board mirrors the messenger when it reports degraded and down; the connection key is unchanged", TEST_OPTIONS, async () => {
  await withReads({}, async ({ pivot }) => {
    const connection = `${pivot.messenger.name}/connection`;
    for (const status of ["degraded", "down"] as const) {
      Object.assign(pivot.messenger, { health: (): HealthEntry[] => [{ key: "connection", status, detail: status, updatedAt: T0 }] });
      const board = await pivot.core.read({ kind: "health" });
      assert.deepEqual(board.find((entry) => entry.key === connection), { key: connection, status, detail: status, updatedAt: T0 });
      assert.equal(board.filter((entry) => entry.key.endsWith("/connection")).length, 1, "only the messenger writes a /connection entry");
    }
  });
});

test("RH4: two reports for one part key come out as one entry, and the worse status wins", TEST_OPTIONS, async () => {
  await withReads({}, async ({ pivot }) => {
    const connection = `${pivot.messenger.name}/connection`;
    // A surface built from two halves (a TriggerAPI and a ChannelAPI) can report the same part twice: one row per key.
    const cases = [
      { first: "ok", second: "degraded", kept: { status: "degraded", updatedAt: T0 + 1 } },
      { first: "degraded", second: "down", kept: { status: "down", updatedAt: T0 + 1 } },
      { first: "down", second: "degraded", kept: { status: "down", updatedAt: T0 } },
      { first: "down", second: "ok", kept: { status: "down", updatedAt: T0 } },
    ] as const;
    for (const { first, second, kept } of cases) {
      Object.assign(pivot.messenger, {
        health: (): HealthEntry[] => [
          { key: "connection", status: first, detail: first, updatedAt: T0 },
          { key: "connection", status: second, detail: second, updatedAt: T0 + 1 },
        ],
      });
      const board = await pivot.core.read({ kind: "health" });
      const rows = board.filter((entry) => entry.key === connection);
      assert.equal(rows.length, 1, "one row for the one part");
      assert.deepEqual(rows[0], { key: connection, ...kept, detail: kept.status }, "the worse report is the one kept, with its own detail");
    }
  });
});

test("RH3: mainCompactionEntry maps no state and no failure to ok, a failure to degraded with its trigger", () => {
  const ok = { key: "core/main-compaction", status: "ok", updatedAt: T0 };
  assert.deepEqual({ ...mainCompactionEntry(undefined, T0), detail: undefined }, { ...ok, detail: undefined });
  assert.equal(mainCompactionEntry({} as LiveState, T0).status, "ok");

  const failed = mainCompactionEntry({ compactionFailure: { taskId: 7 as TaskId<never>, trigger: "threshold", error: "the model failed" } } as unknown as LiveState, T0 + 5);
  assert.equal(failed.key, "core/main-compaction");
  assert.equal(failed.status, "degraded");
  assert.equal(failed.updatedAt, T0 + 5);
  assert.ok(failed.detail?.includes("threshold") && failed.detail.includes("the model failed"));
});
