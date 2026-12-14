import { existsSync, statSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { backup, DatabaseSync } from "node:sqlite";
import type { Storage } from "@earendil-works/pi-durable";
import { CURRENT_SQLITE_SCHEMA_VERSION } from "@earendil-works/pi-durable/storage/sqlite";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";

// The one file that opens pivot.sqlite (check:deps B3'): the host's live write handle (main.ts), the read-only
// snapshot a diagnostic takes before it opens its own copy (status.ts), and the raw queries migrate.ts runs while no
// host is live. Nothing outside this file imports node:sqlite or Durable's sqlite storage.

const BUSY_TIMEOUT_MS = 5_000;

/** A kernel-held lock survives PID marker loss and disappears on process exit. */
export function claimHome(botDir: string): () => void {
  const db = new DatabaseSync(join(dirname(botDir), ".pivot-owner.sqlite"), { timeout: 0 });
  try {
    db.exec("BEGIN IMMEDIATE");
    return () => db.close();
  } catch (error) {
    db.close();
    throw new Error("another process owns this Pivot home", { cause: error });
  }
}

export function openSqliteStorage(path: string): Promise<Storage> {
  return openNodeSqliteStorage(path);
}

/** A replacement can only use the existing schema. */
export function requireCurrentSchema(path: string): void {
  const db = new DatabaseSync(path, { readOnly: true, timeout: BUSY_TIMEOUT_MS });
  try {
    const row = db.prepare("SELECT version FROM durable_schema WHERE singleton=1").get();
    if (row?.version !== CURRENT_SQLITE_SCHEMA_VERSION) throw new Error("database schema changed, manual restart required");
  } finally {
    db.close();
  }
}

/** Inspect without a Durable or Chord open, which would already apply migrations. */
export function pendingUpgrade(path: string, telemetry = false): boolean {
  if (!statSync(path, { throwIfNoEntry: false })) return false;
  const db = new DatabaseSync(path, { readOnly: true, timeout: BUSY_TIMEOUT_MS });
  try {
    const table = telemetry ? "telemetry_schema" : "durable_schema";
    if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table)) {
      const sentinel = telemetry ? "telemetry_spans" : "documents";
      if (db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(sentinel)) throw new Error(`missing ${table} version`);
      return false;
    }
    const row = db.prepare(`SELECT version FROM ${table} WHERE singleton=1`).get();
    // Chord's public telemetry reader requires v2 (microsecond timestamps).
    const expected = telemetry ? 2 : CURRENT_SQLITE_SCHEMA_VERSION;
    if (typeof row?.version !== "number" || row.version > expected) throw new Error(`unsupported ${table} version`);
    return row.version < expected;
  } finally {
    db.close();
  }
}

/** The caller holds the home lock and publishes the recovery record only after both snapshots verify. */
export async function backupBeforeUpgrade(pivot: string, telemetry: string, config: { path: string; root: unknown }, staging: string): Promise<void> {
  const locks = new Map<string, DatabaseSync>();
  try {
    // A previous child may still be flushing telemetry. Reserve both writers while separate readers take WAL-aware
    // snapshots, so both files describe the same instant even if a writer tries to commit between the copies.
    const sources = [pivot, telemetry].filter((path) => statSync(path, { throwIfNoEntry: false }));
    for (const path of sources) {
      const db = new DatabaseSync(path, { timeout: BUSY_TIMEOUT_MS });
      locks.set(path, db);
      db.exec("BEGIN IMMEDIATE");
    }
    const settings = await readFile(config.path);
    let root: unknown;
    try { root = JSON.parse(settings.toString("utf8")); } catch { throw new Error("settings are no longer valid JSON"); }
    if (!isDeepStrictEqual(root, config.root)) throw new Error("settings changed during handover");
    const copy = join(staging, "config.json");
    await writeFile(copy, settings, { mode: 0o600 });
    for (const [path, source] of locks) {
      const snapshot = join(staging, basename(path));
      await backupDatabase(path, snapshot);
      // SQLite can skip CHECK constraints on read-only connections. Use the reserved writer and the private copy.
      const saved = new DatabaseSync(snapshot);
      try {
        if (!isDeepStrictEqual(checkedCounts(source, path), checkedCounts(saved, snapshot))) throw new Error(`row counts differ for ${basename(path)}`);
      } finally {
        saved.close();
      }
    }
    if (!settings.equals(await readFile(copy)) || !settings.equals(await readFile(config.path))) throw new Error("settings changed during backup");
  } finally {
    for (const db of locks.values()) db.close();
  }
}

// Reads the database through a read-only connection and copies a consistent snapshot of it into a private temp
// directory. Durable's own open path runs a write transaction (schema check) and its close path checkpoints the WAL,
// so neither may touch the live file; the snapshot is a database no one else uses, and it is deleted when the read ends.
export async function withSnapshot<T>(path: string, body: (snapshotPath: string) => Promise<T>): Promise<T> {
  if (!existsSync(path)) throw new Error(`${path} does not exist; Pivot has not stored anything here yet`);
  const dir = await mkdtemp(join(tmpdir(), "pivot-status-"));
  try {
    const source = (() => {
      try {
        return new DatabaseSync(path, { readOnly: true, timeout: BUSY_TIMEOUT_MS });
      } catch {
        throw new Error(`${path} cannot be opened for reading`);
      }
    })();
    const snapshot = join(dir, "snapshot.sqlite");
    try {
      await backup(source, snapshot);
    } catch {
      throw new Error(`${path} cannot be read (it may be damaged or not a Pivot database)`);
    } finally {
      source.close();
    }
    return await body(snapshot);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

// A database still in WAL mode keeps its schema and rows in <name>-wal until a checkpoint: opening it read-only sees an
// empty main file, so every count would be vacuous and every copy incomplete. Called only while no host runs (migrate.ts
// refuses otherwise), so the checkpoint can be taken with a writable handle and the file is complete before anything moves.
export async function checkpointDatabase(path: string): Promise<void> {
  const db = new DatabaseSync(path);
  try {
    db.exec("pragma wal_checkpoint(truncate)");
  } finally {
    db.close();
  }
}

// The online backup API, not a file copy: the source may still have a WAL beside it, and a copy of the main file alone
// would lose what the WAL holds (withSnapshot, for the same reason).
export async function backupDatabase(source: string, destination: string): Promise<void> {
  const db = new DatabaseSync(source, { readOnly: true });
  try {
    await backup(db, destination);
  } finally {
    db.close();
  }
}

// A backup is worth nothing until it is shown to be a complete copy: integrity first, then every table's row count.
export function databaseCounts(path: string): Record<string, number> {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    return checkedCounts(db, path);
  } finally {
    db.close();
  }
}

function checkedCounts(db: DatabaseSync, path: string): Record<string, number> {
  const integrity = db.prepare("pragma integrity_check").get() as Record<string, unknown>;
  const verdict = Object.values(integrity)[0];
  if (verdict !== "ok") throw new Error(`${path}: integrity_check said ${String(verdict)}`);
  const tables = db.prepare("select name from sqlite_master where type = 'table' and name not like 'sqlite_%' order by name").all() as { name: string }[];
  const counts: Record<string, number> = {};
  for (const { name } of tables) {
    const row = db.prepare(`select count(*) as n from "${name.replace(/"/g, '""')}"`).get() as { n: number };
    counts[name] = Number(row.n);
  }
  return counts;
}

// Rows of one query against a consistent copy of another of the instance's databases (telemetry.sqlite, for `usage`),
// read the same way as withSnapshot: never a handle on the live file. Undefined when the file does not exist.
export async function querySnapshot<T>(path: string, sql: string, ...params: (string | number)[]): Promise<T[] | undefined> {
  if (!existsSync(path)) return undefined;
  return withSnapshot(path, async (snapshot) => {
    const db = new DatabaseSync(snapshot, { readOnly: true });
    try {
      return db.prepare(sql).all(...params) as T[];
    } finally {
      db.close();
    }
  });
}
