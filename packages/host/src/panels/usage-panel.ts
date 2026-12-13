// The console reads host samples on demand and model totals from existing telemetry, without opening conversation storage.
import { cpus, freemem, totalmem } from "node:os";
import { setTimeout as delay } from "node:timers/promises";
import type { SqliteExecutor } from "@earendil-works/chord/sqlite";
import type { UsageCall, UsageRole } from "@pivot/core";
import { DAILY_TABLE, DONE_TABLE } from "../telemetry-daily.ts";
import { dayIn } from "../usage.ts";

function counters() {
  const cores = cpus().map(({ times }) => ({ idle: times.idle, total: times.user + times.nice + times.sys + times.irq + times.idle }));
  return { cores, at: performance.now(), cpu: process.cpuUsage() };
}

/** Busy share across CPUs, unavailable if the counters changed basis or did not advance. */
export function machinePercent(before: ReturnType<typeof counters>["cores"], after: ReturnType<typeof counters>["cores"]) {
  if (before.length !== after.length) return null;
  let idle = 0;
  let total = 0;
  for (const [index, core] of after.entries()) {
    const start = before[index];
    if (!start || core.idle < start.idle || core.total - start.total < core.idle - start.idle) return null;
    idle += core.idle - start.idle;
    total += core.total - start.total;
  }
  return total > 0 ? 100 * (total - idle) / total : null;
}

async function sample() {
  const start = counters();
  await delay(1000);
  const end = counters();
  const elapsedMs = end.at - start.at;
  const processUs = end.cpu.user + end.cpu.system - start.cpu.user - start.cpu.system;
  const totalBytes = totalmem();
  return {
    at: Date.now(), elapsedMs,
    machine: { cpu: machinePercent(start.cores, end.cores), cores: end.cores.length, usedBytes: totalBytes - freemem(), totalBytes },
    process: { cpu: processUs / (elapsedMs * 10), rssBytes: process.memoryUsage.rss() },
  };
}

const DAY = 86_400_000;
const LIMIT = 50_000;
type Field = keyof Pick<UsageCall, "input" | "output" | "cacheRead" | "cacheWrite" | "cost">;
type Metric = { name: string; attributes: string; count: number; sum: number };

// Use one SQLite snapshot across the roll-up boundary. Drive indexed interval lookups only for unfinished days.
const QUERY = `WITH RECURSIVE days(ms) AS (SELECT ? UNION ALL SELECT ms + ${DAY} FROM days WHERE ms + ${DAY} <= ?),
  pending AS MATERIALIZED (SELECT ms FROM days WHERE NOT EXISTS
    (SELECT 1 FROM ${DONE_TABLE} WHERE day = date(ms / 1000, 'unixepoch')))
  SELECT name, attributes, count, sum FROM ${DAILY_TABLE}
    WHERE day BETWEEN ? AND ? AND kind = 'metric' AND name IN ('pi.ai.request.duration','pi.ai.tokens','pi.ai.cost')
  UNION ALL
  SELECT name, attributes, count, sum FROM pending CROSS JOIN telemetry_metrics
    WHERE interval_ms >= ms AND interval_ms < min(ms + ${DAY}, ? + 1) AND name IN ('pi.ai.request.duration','pi.ai.tokens','pi.ai.cost')
  LIMIT ${LIMIT + 1}`;

function fieldOf(row: Metric, kind: unknown): Field | undefined {
  if (row.name === "pi.ai.cost") return "cost";
  if (kind === "input" || kind === "output") return kind;
  if (kind === "cache_read") return "cacheRead";
  if (kind === "cache_write") return "cacheWrite";
  return undefined;
}

function summarize(rows: Metric[]) {
  type Group = { provider: string | null; model: string | null; role: UsageRole | null; calls: number; required: number; values: Partial<Record<Field, { count: number; sum: number }>> };
  const groups = new Map<string, Group>();
  for (const row of rows) {
    const attrs = JSON.parse(row.attributes ?? "{}") as Record<string, unknown>;
    const provider = typeof attrs.provider === "string" ? attrs.provider : null;
    const model = typeof attrs.model === "string" ? attrs.model : null;
    const role = attrs.role === "main" || attrs.role === "executor" ? attrs.role : null;
    const key = JSON.stringify([provider, model, role]);
    const group: Group = groups.get(key) ?? { provider, model, role, calls: 0, required: 0, values: {} };
    groups.set(key, group);
    if (row.name === "pi.ai.request.duration") {
      group.calls += Number(row.count);
      // A pending poll or thrown failure contributes duration alone. A submission or returned error can still carry usage.
      if (attrs.stop !== "pending" && attrs.stop !== "deferred" && attrs.stop !== "error") group.required += Number(row.count);
    }
    else {
      const field = fieldOf(row, attrs.kind);
      if (!field) continue;
      const value = group.values[field] ?? { count: 0, sum: 0 };
      group.values[field] = value;
      value.count += Number(row.count);
      value.sum += Number(row.sum);
    }
  }
  return [...groups.values()].map(({ provider, model, role, calls, required, values }) => {
    const observations = Math.max(required, ...Object.values(values).map((value) => value.count));
    const total = (field: Field) => calls && observations <= calls && values[field]?.count === observations ? values[field].sum : null;
    return { provider, model, role, calls: calls || null, input: total("input"), output: total("output"), cacheRead: total("cacheRead"), cacheWrite: total("cacheWrite"), cost: total("cost") };
  }).sort((a, b) => (b.calls ?? 0) - (a.calls ?? 0));
}

/** On-demand samples and bounded model totals over the existing telemetry connection. */
export function createUsagePanel(db: SqliteExecutor, now = Date.now) {
  let active: ReturnType<typeof sample> | undefined;
  return {
    host: () => active ??= sample().finally(() => { active = undefined; }),
    async models(days: 1 | 7 | 30) {
      const at = now();
      const since = Math.floor(at / DAY) * DAY - (days - 1) * DAY;
      const from = dayIn(since, "UTC");
      const through = dayIn(at, "UTC");
      const rows = await db.all<Metric>(QUERY, since, at, from, through, at);
      if (rows.length > LIMIT) return { at, from, through, limited: true, items: [] };
      return { at, from, through, limited: false, items: summarize(rows) };
    },
  };
}

/** The read-only operations available to the console server. */
export type UsagePanel = ReturnType<typeof createUsagePanel>;
