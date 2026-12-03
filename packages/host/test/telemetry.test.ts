import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { openTelemetry, TELEMETRY_RETENTION_DAYS } from "../src/telemetry.ts";

const dir = await mkdtemp(join(tmpdir(), "pivot-telemetry-"));
after(() => rm(dir, { recursive: true, force: true }));

test("telemetry is stored in SQLite with ninety-day retention by default and closes cleanly", async () => {
  assert.equal(TELEMETRY_RETENTION_DAYS, 90);
  const path = join(dir, "nested", "telemetry.sqlite");
  const telemetry = await openTelemetry(path);
  await telemetry.context.startSpan({ name: "pivot.test" }, () => undefined);
  await telemetry.context.flush();
  await telemetry.close();
  await telemetry.close();
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[];
    const stored = tables.some(({ name }) => {
      const rows = db.prepare(`SELECT * FROM "${name}"`).all();
      return JSON.stringify(rows).includes("pivot.test");
    });
    assert.ok(stored, "the span is in the database");
  } finally {
    db.close();
  }
});

const DAY_US = 24 * 60 * 60 * 1_000_000;

async function keptAfterPrune(path: string, ageDays: readonly number[], retentionDays?: number): Promise<number[]> {
  const first = await openTelemetry(path);
  await first.close();
  const db = new DatabaseSync(path);
  const nowUs = Date.now() * 1000;
  for (const age of ageDays) {
    const at = nowUs - age * DAY_US;
    db.prepare("INSERT INTO telemetry_spans (id, trace_id, name, started_us, ended_us, attributes, events, links, status) VALUES (?, 't', 'old', ?, ?, ?, '[]', '[]', '{\"status\":\"ok\"}')").run(`age-${age}`, at, at, JSON.stringify({ age }));
  }
  db.close();
  const reopened = await openTelemetry(path, retentionDays);
  await reopened.context.startSpan({ name: "pivot.test" }, () => undefined);
  await reopened.context.flush();
  await reopened.close();
  const read = new DatabaseSync(path, { readOnly: true });
  try {
    const rows = read.prepare("SELECT attributes FROM telemetry_spans WHERE name = 'old'").all() as { attributes: string }[];
    return rows.map((row) => (JSON.parse(row.attributes) as { age: number }).age).sort((a, b) => a - b);
  } finally {
    read.close();
  }
}

test("spans younger than the retention are kept and older ones pruned: 90 days by default, telemetry.retentionDays otherwise", async () => {
  assert.deepEqual(await keptAfterPrune(join(dir, "default.sqlite"), [1, 30, 89, 91]), [1, 30, 89], "the default keeps a quarter");
  assert.deepEqual(await keptAfterPrune(join(dir, "short.sqlite"), [1, 3, 8], 7), [1, 3], "a configured week keeps a week");
  // chord prunes metric rows by the same window.
  const path = join(dir, "metrics.sqlite");
  await (await openTelemetry(path)).close();
  const db = new DatabaseSync(path);
  // 30 days tells a 90-day window from the old 7-day one.
  for (const age of [1, 30, 91]) {
    db.prepare("INSERT INTO telemetry_metrics (interval_ms, series_key, name, kind, unit, attributes, count, sum, min, max) VALUES (?, ?, 'old', 'counter', null, '{}', 1, 1, 1, 1)").run(Date.now() - age * 86_400_000, `s${age}`);
  }
  db.close();
  const reopened = await openTelemetry(path);
  await reopened.context.startSpan({ name: "pivot.test" }, () => undefined);
  await reopened.context.flush();
  await reopened.close();
  const read = new DatabaseSync(path, { readOnly: true });
  assert.deepEqual((read.prepare("SELECT series_key FROM telemetry_metrics WHERE name = 'old'").all() as { series_key: string }[]).map((row) => row.series_key).sort(), ["s1", "s30"]);
  read.close();
});
