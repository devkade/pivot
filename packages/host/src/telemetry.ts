import { mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import { createSqliteTelemetry, type SqliteTelemetry } from "@earendil-works/chord/telemetry-sqlite";
import { openNodeSqliteDatabase } from "@earendil-works/chord/sqlite/node";
import { TELEMETRY_PATH } from "./paths.ts";

// How long raw spans and metric rows are kept (`telemetry.retentionDays`). 90 days: a quarter of history to compare
// against. Size grows with use (the dev instance stored 26 MB in 7 days, two thirds of it idle outbox spans); a shorter
// setting is the bound.
export const TELEMETRY_RETENTION_DAYS = 90;
const DAY_MS = 24 * 60 * 60 * 1000;

export interface HostTelemetry {
  // The one context handed to both the core and, through the core, the Harness.
  readonly context: SqliteTelemetry;
  close(): Promise<void>;
}

export async function openTelemetry(path: string = TELEMETRY_PATH, retentionDays: number = TELEMETRY_RETENTION_DAYS): Promise<HostTelemetry> {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const db = await openNodeSqliteDatabase(path);
  const context = await createSqliteTelemetry(db, { retentionMs: retentionDays * DAY_MS });
  let closing: Promise<void> | undefined;
  return {
    context,
    close() {
      closing ??= (async () => {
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
