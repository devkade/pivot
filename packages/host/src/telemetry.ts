import { mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import { createSqliteTelemetry, type SqliteTelemetry } from "@earendil-works/chord/telemetry-sqlite";
import { openNodeSqliteDatabase } from "@earendil-works/chord/sqlite/node";
import { TELEMETRY_PATH } from "./paths.ts";

export const TELEMETRY_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;

export interface HostTelemetry {
  // The one context handed to both the core and, through the core, the Harness.
  readonly context: SqliteTelemetry;
  close(): Promise<void>;
}

export async function openTelemetry(path: string = TELEMETRY_PATH): Promise<HostTelemetry> {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const db = await openNodeSqliteDatabase(path);
  const context = await createSqliteTelemetry(db, { retentionMs: TELEMETRY_RETENTION_MS });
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
