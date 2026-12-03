import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { openTelemetry } from "../src/telemetry.ts";
import { DAILY_TABLE } from "../src/telemetry-daily.ts";

const dir = await mkdtemp(join(tmpdir(), "pivot-telemetry-daily-"));
after(() => rm(dir, { recursive: true, force: true }));

// chord prunes on its own wall clock, so the days are placed relative to the real now: D1 three days ago and D2 two days
// ago are always ended and settled; D1 is wholly older than a two-day retention.
const NOW = Date.now();
const DAY = 86_400_000;
const dayStart = (ms: number): number => Math.floor(ms / DAY) * DAY;
const D1 = dayStart(NOW - 3 * DAY);
const D2 = dayStart(NOW - 2 * DAY);
const iso = (ms: number): string => new Date(ms).toISOString().slice(0, 10);
const HOUR = 3_600_000;

function seed(path: string): void {
  const db = new DatabaseSync(path);
  const span = db.prepare("INSERT INTO telemetry_spans (id, trace_id, name, started_us, ended_us, attributes, events, links, status) VALUES (?, 't', 'pi.ai.request', ?, ?, ?, '[]', '[]', ?)");
  const put = (id: string, start: number, ms: number, attributes: object, status = '{"status":"ok"}') => span.run(id, start * 1000, (start + ms) * 1000, JSON.stringify(attributes), status);
  put("a", D1 + HOUR, 1000, { provider: "p", model: "m", "pivot.role": "main", "response.id": "r1", "pivot.ticket": "t1" });
  put("b", D1 + 2 * HOUR, 3000, { provider: "p", model: "m", "pivot.role": "main", "response.id": "r2" });
  put("c", D1 + 3 * HOUR, 5000, { provider: "p", model: "m", "pivot.role": "main", "response.id": "r3" }, '{"status":"error"}');
  put("d", D2 + HOUR, 2000, { provider: "p", model: "m", "pivot.role": "executor" });
  put("e", NOW - 60_000, 2000, { provider: "p", model: "m", "pivot.role": "main" });
  const metric = db.prepare("INSERT INTO telemetry_metrics (interval_ms, series_key, name, kind, unit, attributes, count, sum, min, max) VALUES (?, ?, 'pi.ai.cost', 'counter', 'USD', ?, ?, ?, ?, ?)");
  metric.run(D1 + HOUR, "s1", '{"role":"main"}', 2, 0.5, 0.1, 0.4);
  // A series some producer labelled with an id folds into the series without it.
  metric.run(D1 + 5 * HOUR, "s2", '{"role":"main","ticketId":"synthetic-id"}', 1, 0.25, 0.25, 0.25);
  db.close();
}

function summary(path: string): Record<string, unknown>[] {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    return db.prepare(`SELECT day, kind, name, attributes, count, sum, min, max, errors, p50, p90 FROM ${DAILY_TABLE} WHERE day IN (?, ?) ORDER BY day, kind, name, attributes`).all(iso(D1), iso(D2)) as Record<string, unknown>[];
  } finally {
    db.close();
  }
}

test("each ended day is summarised once into a table no retention prunes: counts, sums, errors, p50/p90, no ids", async () => {
  const path = join(dir, "t.sqlite");
  // Creates chord's tables; its own open-time summary runs on a clock before the seeded days, so it marks none of them.
  await (await openTelemetry(path, 90, () => D1 - 10 * DAY)).close();
  seed(path);
  const telemetry = await openTelemetry(path, 90, () => NOW);
  try {
    // The open already ran one pass; this waits for it (passes run one at a time).
    await telemetry.rollUp();
    const db = new DatabaseSync(path, { readOnly: true });
    const today = db.prepare(`SELECT COUNT(*) AS n FROM ${DAILY_TABLE} WHERE day = ?`).get(iso(NOW)) as { n: number };
    db.close();
    assert.equal(today.n, 0, "today has not ended, so it has no summary");
    const rows = summary(path);
    assert.deepEqual(rows.map((row) => [row.day, row.kind, row.attributes, row.count, row.errors]), [
      [iso(D1), "metric", '{"role":"main"}', 3, 0],
      [iso(D1), "span", '{"provider":"p","model":"m","pivot.role":"main"}', 3, 1],
      [iso(D2), "span", '{"provider":"p","model":"m","pivot.role":"executor"}', 1, 0],
    ], "ids (response, Ticket) are never a dimension, of a span or of a metric");
    const day1 = rows.find((row) => row.kind === "span" && row.day === iso(D1));
    assert.deepEqual([day1?.sum, day1?.min, day1?.max, day1?.p50], [9000, 1000, 5000, 3000]);
    assert.deepEqual([rows[0]?.sum, rows[0]?.min, rows[0]?.max], [0.75, 0.1, 0.4]);
    assert.ok(!JSON.stringify(rows).includes("synthetic-id"));

    assert.deepEqual(await telemetry.rollUp(), [], "a second pass adds nothing");
    assert.equal(summary(path).length, 3);
  } finally {
    await telemetry.close();
  }

  // With a two-day retention the raw rows of D1 are pruned at the next flush; its summary stays.
  const later = await openTelemetry(path, 2, () => NOW);
  await later.context.startSpan({ name: "pivot.test" }, () => undefined);
  await later.context.flush();
  await later.close();
  const db = new DatabaseSync(path, { readOnly: true });
  const raw = (db.prepare("SELECT COUNT(*) AS n FROM telemetry_spans WHERE id IN ('a', 'b', 'c')").get() as { n: number }).n;
  db.close();
  assert.equal(raw, 0, "D1's raw spans are gone");
  assert.equal(summary(path).filter((row) => row.day === iso(D1)).length, 2, "its summary is kept");
});

test("a span still in the recorder when a day is summarised is written first, so it is counted", async () => {
  const path = join(dir, "flush.sqlite");
  const telemetry = await openTelemetry(path, 90, () => NOW);
  try {
    await telemetry.rollUp();
    // Recorded but not yet flushed: rollUp must flush before it reads. Its day (today) is not summarised yet, so the
    // check is that the row is stored by the time rollUp returns.
    await telemetry.context.startSpan({ name: "pivot.buffered" }, () => undefined);
    await telemetry.rollUp();
    const db = new DatabaseSync(path, { readOnly: true });
    const stored = (db.prepare("SELECT COUNT(*) AS n FROM telemetry_spans WHERE name = 'pivot.buffered'").get() as { n: number }).n;
    db.close();
    assert.equal(stored, 1);
  } finally {
    await telemetry.close();
  }
});

test("a pass that failed does not swallow the next one: the next call summarises again", async () => {
  const path = join(dir, "retry.sqlite");
  let failing = false;
  let reads = 0;
  const clock = (): number => {
    reads += 1;
    if (failing) throw new Error("clock unavailable");
    return NOW;
  };
  const telemetry = await openTelemetry(path, 90, clock);
  try {
    await telemetry.rollUp();
    failing = true;
    await assert.rejects(telemetry.rollUp(), /clock unavailable/);
    failing = false;
    const before = reads;
    await telemetry.rollUp();
    assert.equal(reads, before + 1, "the call after the failure ran a pass of its own");
  } finally {
    await telemetry.close();
  }
});
