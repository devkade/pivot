import type { SqliteDatabase, SqliteExecutor } from "@earendil-works/chord/sqlite";

// A permanent daily summary of telemetry.sqlite, written beside chord's own tables and never pruned: raw spans and 10 s
// metric rows go after `telemetry.retentionDays`, a day's counts, sums and percentiles stay. One row per UTC day, kind
// (span or metric), name and a low-cardinality attribute set. A day is summarised once it has ended, in one transaction
// that also marks it done, so a crash or a second process never leaves a half day or counts one twice.

export const DAILY_TABLE = "telemetry_daily";
/** Marks UTC days whose summaries have replaced their raw intervals for reads. */
export const DONE_TABLE = "telemetry_daily_done";
const DAY_MS = 24 * 60 * 60 * 1000;

// The attributes a summary groups spans and metric series by; every other attribute is summed over. Ids (Ticket, trigger,
// message, response, conversation) are never on the list: a group per id is the raw table again, kept for ever.
const DIMENSIONS = ["provider", "model", "pivot.role", "role", "kind", "stop", "outcome", "result", "disposition", "cause", "what", "entry", "source", "conversation", "phase", "task", "tool.name"] as const;

// How long after midnight UTC a day is summarised: chord writes settled spans within a second and metric intervals within
// ten, so an hour leaves every row of the day stored, and the summary flushes the recorder first besides.
const SETTLE_MS = 60 * 60 * 1000;
const PAGE = 5000;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS ${DAILY_TABLE} (
  day TEXT NOT NULL, kind TEXT NOT NULL, name TEXT NOT NULL, attributes TEXT NOT NULL,
  count INTEGER NOT NULL, sum REAL NOT NULL, min REAL, max REAL, errors INTEGER NOT NULL DEFAULT 0, p50 REAL, p90 REAL,
  PRIMARY KEY (day, kind, name, attributes)
);
CREATE TABLE IF NOT EXISTS ${DONE_TABLE} (day TEXT PRIMARY KEY, at INTEGER NOT NULL);`;

interface DailyRow {
  readonly day: string;
  readonly kind: "span" | "metric";
  readonly name: string;
  readonly attributes: string;
  readonly count: number;
  readonly sum: number;
  readonly min: number | null;
  readonly max: number | null;
  readonly errors: number;
  readonly p50: number | null;
  readonly p90: number | null;
}

const dayOf = (ms: number): string => new Date(ms).toISOString().slice(0, 10);

function percentile(sorted: readonly number[], p: number): number | null {
  if (sorted.length === 0) return null;
  const at = (sorted.length - 1) * p;
  const low = Math.floor(at);
  const high = Math.min(low + 1, sorted.length - 1);
  const below = sorted[low] ?? 0;
  return below + ((sorted[high] ?? below) - below) * (at - low);
}

function dimensionsOf(attributes: string | null): string {
  let parsed: Record<string, unknown> = {};
  try {
    parsed = attributes === null ? {} : (JSON.parse(attributes) as Record<string, unknown>);
  } catch {
    // A row chord wrote is JSON; anything else is grouped without dimensions.
  }
  const kept: Record<string, string | number | boolean> = {};
  for (const key of DIMENSIONS) {
    const value = parsed[key];
    if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") kept[key] = value;
  }
  return JSON.stringify(kept);
}

// Reads the day a page at a time and keeps only each group's durations, so memory follows the number of spans, not
// the size of their attributes.
async function spanRows(db: SqliteExecutor, day: string, from: number, to: number): Promise<DailyRow[]> {
  const groups = new Map<string, { name: string; attributes: string; ms: number[]; errors: number }>();
  let after = "";
  for (;;) {
    const spans = await db.all<{ id: string; name: string; started_us: number; ended_us: number; attributes: string | null; status: string | null }>(
      "SELECT id, name, started_us, ended_us, attributes, status FROM telemetry_spans WHERE ended_us >= ? AND ended_us < ? AND id > ? ORDER BY id LIMIT ?",
      from * 1000,
      to * 1000,
      after,
      PAGE,
    );
    for (const span of spans) {
      const attributes = dimensionsOf(span.attributes);
      const key = JSON.stringify([span.name, attributes]);
      const group = groups.get(key) ?? { name: span.name, attributes, ms: [], errors: 0 };
      group.ms.push((Number(span.ended_us) - Number(span.started_us)) / 1000);
      if (span.status?.includes('"error"')) group.errors += 1;
      groups.set(key, group);
    }
    if (spans.length < PAGE) break;
    after = spans.at(-1)?.id ?? after;
  }
  return [...groups.values()].map((group) => {
    const sorted = group.ms.sort((a, b) => a - b);
    return {
      day,
      kind: "span",
      name: group.name,
      attributes: group.attributes,
      count: sorted.length,
      sum: sorted.reduce((total, value) => total + value, 0),
      min: sorted[0] ?? null,
      max: sorted.at(-1) ?? null,
      errors: group.errors,
      p50: percentile(sorted, 0.5),
      p90: percentile(sorted, 0.9),
    };
  });
}

async function metricRows(db: SqliteExecutor, day: string, from: number, to: number): Promise<DailyRow[]> {
  const rows = await db.all<{ name: string; attributes: string | null; count: number; sum: number; min: number | null; max: number | null }>(
    "SELECT name, attributes, SUM(count) AS count, SUM(sum) AS sum, MIN(min) AS min, MAX(max) AS max FROM telemetry_metrics WHERE interval_ms >= ? AND interval_ms < ? GROUP BY name, attributes",
    from,
    to,
  );
  // A series labelled with something off the list (an id) folds into the series without it.
  const groups = new Map<string, DailyRow>();
  for (const row of rows) {
    const attributes = dimensionsOf(row.attributes);
    const key = JSON.stringify([row.name, attributes]);
    const seen = groups.get(key);
    const min = seen?.min == null ? row.min : row.min == null ? seen.min : Math.min(seen.min, row.min);
    const max = seen?.max == null ? row.max : row.max == null ? seen.max : Math.max(seen.max, row.max);
    groups.set(key, { day, kind: "metric", name: row.name, attributes, count: (seen?.count ?? 0) + Number(row.count), sum: (seen?.sum ?? 0) + Number(row.sum), min, max, errors: 0, p50: null, p90: null });
  }
  return [...groups.values()];
}

/**
 * Summarises every ended UTC day still inside the retention window that has no summary yet, oldest first. Returns the
 * days it summarised. `now` is the injected clock.
 */
export async function rollUpDays(db: SqliteDatabase, options: { readonly now: number; readonly retentionDays: number }): Promise<string[]> {
  await db.exec(SCHEMA);
  // The newest day summarised is the last one that ended at least SETTLE_MS ago.
  const today = Date.parse(`${dayOf(options.now - SETTLE_MS)}T00:00:00Z`);
  // The oldest day whose rows may all still be there: the one the pruning cutoff falls after.
  const first = Date.parse(`${dayOf(options.now - options.retentionDays * DAY_MS)}T00:00:00Z`) + DAY_MS;
  const done = new Set((await db.all<{ day: string }>(`SELECT day FROM ${DONE_TABLE}`)).map((row) => row.day));
  const made: string[] = [];
  for (let from = first; from < today; from += DAY_MS) {
    const day = dayOf(from);
    if (done.has(day)) continue;
    // Read outside the write transaction, so chord's flush is not held up: an ended day's rows no longer change.
    const rows = [...(await spanRows(db, day, from, from + DAY_MS)), ...(await metricRows(db, day, from, from + DAY_MS))];
    await db.transaction(async (tx) => {
      if (await tx.get(`SELECT day FROM ${DONE_TABLE} WHERE day = ?`, day)) return;
      for (const row of rows) {
        await tx.run(
          `INSERT OR REPLACE INTO ${DAILY_TABLE} (day, kind, name, attributes, count, sum, min, max, errors, p50, p90) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          row.day, row.kind, row.name, row.attributes, row.count, row.sum, row.min, row.max, row.errors, row.p50, row.p90,
        );
      }
      await tx.run(`INSERT INTO ${DONE_TABLE} (day, at) VALUES (?, ?)`, day, options.now);
      made.push(day);
    });
  }
  return made;
}
