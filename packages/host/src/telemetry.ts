import { mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import { createSqliteTelemetry, type SqliteTelemetry } from "@earendil-works/chord/telemetry-sqlite";
import { openNodeSqliteDatabase } from "@earendil-works/chord/sqlite/node";
import { TELEMETRY_PATH } from "./paths.ts";
import { createUsagePanel, type UsagePanel } from "./panels/usage-panel.ts";
import { rollUpDays } from "./telemetry-daily.ts";

// How long raw spans and metric rows are kept (`telemetry.retentionDays`). 90 days: a quarter of history to compare
// against. Size grows with use (the dev instance stored 26 MB in 7 days, two thirds of it idle outbox spans); a shorter
// setting is the bound.
export const TELEMETRY_RETENTION_DAYS = 90;
const DAY_MS = 24 * 60 * 60 * 1000;

// How often the daily summary looks for a day that ended (telemetry-daily.ts); a schedule, not a tunable.
const ROLLUP_EVERY_MS = 60 * 60 * 1000;

export interface HostTelemetry {
  // The one context handed to both the core and, through the core, the Harness.
  readonly usage: UsagePanel;
  readonly context: SqliteTelemetry;
  // Summarises the ended days that have no summary yet; runs at open and hourly. For tests and the next caller.
  rollUp(): Promise<string[]>;
  close(): Promise<void>;
}

export async function openTelemetry(path: string = TELEMETRY_PATH, retentionDays: number = TELEMETRY_RETENTION_DAYS, now: () => number = Date.now): Promise<HostTelemetry> {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const db = await openNodeSqliteDatabase(path);
  const context = await createSqliteTelemetry(db, { retentionMs: retentionDays * DAY_MS });
  let closing: Promise<void> | undefined;
  let rolling: Promise<string[]> = Promise.resolve([]);
  // One at a time; a failed pass is retried by the next one, and never stops the process recording.
  const rollUp = (): Promise<string[]> => {
    // The previous pass's failure is its caller's; this pass runs whatever happened to it.
    rolling = rolling.catch(() => []).then(async () => {
      if (closing !== undefined) return [];
      // Spans and metric intervals still in the recorder are written first, so none lands after its day is summarised.
      await context.flush();
      return rollUpDays(db, { now: now(), retentionDays });
    });
    return rolling;
  };
  void rollUp().catch(() => {});
  const timer = setInterval(() => void rollUp().catch(() => {}), ROLLUP_EVERY_MS);
  timer.unref();
  return {
    context,
    usage: createUsagePanel(db, now),
    rollUp,
    close() {
      closing ??= (async () => {
        clearInterval(timer);
        await rolling.catch(() => {});
        try {
          await context.close();
        } finally {
          await db.close();
        }
      })();
      return closing;
    },
  };
}
