import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { machinePercent } from "../src/panels/usage-panel.ts";
import { openTelemetry } from "../src/telemetry.ts";

test("machine CPU weights each core by elapsed ticks and rejects an invalid sample", () => {
  const start = [{ idle: 20, total: 30 }, { idle: 30, total: 50 }];
  assert.equal(machinePercent(start, [{ idle: 20, total: 130 }, { idle: 180, total: 250 }]), 50);
  assert.equal(machinePercent(start, start), null);
  assert.equal(machinePercent(start, []), null);
});

test("usage combines completed and live UTC days once, exposes only dimensions and distinguishes missing from zero", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "pivot-usage-"));
  const path = join(dir, "telemetry.sqlite");
  const day = 86_400_000;
  const today = Math.floor(Date.now() / day) * day;
  let now = today - 10 * day;
  const telemetry = await openTelemetry(path, 31, () => now);
  t.after(async () => {
    await telemetry.close();
    await rm(dir, { recursive: true, force: true });
  });
  await telemetry.rollUp();
  const db = new DatabaseSync(path);
  const add = db.prepare("INSERT INTO telemetry_metrics (interval_ms, series_key, name, kind, attributes, count, sum) VALUES (?, ?, ?, 'counter', ?, 1, ?)");
  const labels = JSON.stringify({ provider: "demo", model: "model", role: "main", ticketId: "private" });
  for (const at of [today - 7 * day, today - 1, today, today + day]) {
    add.run(at, "calls", "pi.ai.request.duration", labels, 500);
    add.run(at, "cost", "pi.ai.cost", labels, 0);
  }
  add.run(today, "input", "pi.ai.tokens", JSON.stringify({ ...JSON.parse(labels), kind: "input" }), 120);
  db.close();
  now = today + day / 2;
  const before = await telemetry.usage.models(7);
  await telemetry.rollUp();
  assert.deepEqual(await telemetry.usage.models(7), before);
  assert.deepEqual(before.items, [{ provider: "demo", model: "model", role: "main", calls: 2, cost: 0, input: null, output: null, cacheRead: null, cacheWrite: null }]);
  assert.equal((await telemetry.usage.models(1)).items[0]?.input, 120);
  assert.equal((await telemetry.usage.models(30)).items[0]?.calls, 3);
});
