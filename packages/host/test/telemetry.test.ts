import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { openTelemetry, TELEMETRY_RETENTION_MS } from "../src/telemetry.ts";

const dir = await mkdtemp(join(tmpdir(), "pivot-telemetry-"));
after(() => rm(dir, { recursive: true, force: true }));

test("telemetry is stored in SQLite with seven-day retention and closes cleanly", async () => {
  assert.equal(TELEMETRY_RETENTION_MS, 7 * 24 * 60 * 60 * 1000);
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
