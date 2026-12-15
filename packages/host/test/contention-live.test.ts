// #695: the event-loop delay and SQLite commit metrics against a real host — a real telemetry store, Durable's SQLite
// storage wrapped the way main.ts wraps it, and Node's own event loop histogram — read back from telemetry.sqlite.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { preparePivotHost } from "../src/assemble.ts";
import { EVENT_LOOP_DELAY_METRIC, EVENT_LOOP_P99_METRIC, EVENT_LOOP_STALLS_METRIC, observeStorage, SQLITE_COMMIT_METRIC, startEventLoopMonitor } from "../src/contention.ts";
import { openSqliteStorage } from "../src/storage.ts";
import { openTelemetry } from "../src/telemetry.ts";
import { fauxModels, say, scripted } from "./kit.ts";

test("event loop delay and SQLite commit duration are recorded against a real host", { timeout: 60_000 }, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "pivot-contention-live-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const telemetry = await openTelemetry(join(dir, "telemetry.sqlite"), 2);
  const monitor = startEventLoopMonitor(telemetry.context, { intervalMs: 20 });
  const models = fauxModels(scripted(() => say("ok")));
  try {
    const prepared = await preparePivotHost({
      ...models,
      replyNudge: false,
      telemetry: telemetry.context,
      // The same wrapping main.ts puts around the one SQLite storage, and a real built-in Executor so the core opens.
      openStorage: async () => observeStorage(await openSqliteStorage(join(dir, "pivot.sqlite")), telemetry.context),
      builtinExecutor: { workRoot: join(dir, "work"), agentHome: join(dir, "home"), reportContract: "completion/1" },
      extensions: [],
      messengers: [],
    });
    const host = await prepared.go(false);
    try {
      const running = host.current();
      assert.ok(running, "the host opened");
      await running.activate();
      await running.core.read({ kind: "health" });
      // Long enough for at least one sampling window to end and its measurement to be taken.
      await new Promise((resolve) => setTimeout(resolve, 80));
    } finally {
      await host.close();
    }
  } finally {
    monitor.stop();
    await telemetry.close();
  }

  const db = new DatabaseSync(join(dir, "telemetry.sqlite"), { readOnly: true });
  try {
    const rows = db
      .prepare("SELECT name, SUM(count) AS count FROM telemetry_metrics WHERE name IN (?, ?, ?, ?) GROUP BY name")
      .all(SQLITE_COMMIT_METRIC, EVENT_LOOP_DELAY_METRIC, EVENT_LOOP_P99_METRIC, EVENT_LOOP_STALLS_METRIC) as { name: string; count: number }[];
    const recorded = (name: string): number => Number(rows.find((row) => row.name === name)?.count ?? 0);
    assert.ok(recorded(SQLITE_COMMIT_METRIC) > 0, `real durable commits were timed: ${JSON.stringify(rows)}`);
    assert.ok(recorded(EVENT_LOOP_DELAY_METRIC) > 0, `the real event loop monitor sampled a window: ${JSON.stringify(rows)}`);
    assert.ok(recorded(EVENT_LOOP_P99_METRIC) > 0, "and its p99 too");
  } finally {
    db.close();
  }
});
