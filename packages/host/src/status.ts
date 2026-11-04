import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { backup, DatabaseSync } from "node:sqlite";
import { InMemoryCredentialStore } from "@earendil-works/pi-ai";
import { createModels } from "@earendil-works/pi-ai/models";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { readStatus, type PivotStatus, type StatusOptions } from "@pivot/core";
import { STORAGE_PATH } from "./paths.ts";

export class StatusError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "StatusError";
  }
}

const BUSY_TIMEOUT_MS = 5_000;

// Reads the database through a read-only connection and copies a consistent snapshot of it into a private temp directory.
// Durable's own open path runs a write transaction (schema check) and its close path checkpoints the WAL, so neither may
// touch the live file; the snapshot is a database no one else uses, and it is deleted when the read ends.
async function withSnapshot<T>(path: string, body: (snapshotPath: string) => Promise<T>): Promise<T> {
  if (!existsSync(path)) throw new StatusError(`${path} does not exist; Pivot has not stored anything here yet`);
  const dir = await mkdtemp(join(tmpdir(), "pivot-status-"));
  try {
    const source = (() => {
      try {
        return new DatabaseSync(path, { readOnly: true, timeout: BUSY_TIMEOUT_MS });
      } catch {
        throw new StatusError(`${path} cannot be opened for reading`);
      }
    })();
    const snapshot = join(dir, "snapshot.sqlite");
    try {
      await backup(source, snapshot);
    } catch {
      throw new StatusError(`${path} cannot be read (it may be damaged or not a Pivot database)`);
    } finally {
      source.close();
    }
    return await body(snapshot);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

export async function readStatusOf(path: string = STORAGE_PATH, options: StatusOptions = {}): Promise<PivotStatus> {
  return withSnapshot(path, async (snapshot) => {
    const models = createModels({ credentials: new InMemoryCredentialStore() });
    return readStatus(await openNodeSqliteStorage(snapshot), models, options);
  });
}

const iso = (ms: number): string => (ms > 0 ? new Date(ms).toISOString() : "never");
const list = (items: readonly string[]): string => (items.length === 0 ? "none" : items.join(", "));
const quoted = (text: string): string => JSON.stringify(text);

export function formatStatus(status: PivotStatus, path: string): string[] {
  const lines = [`pivot status: snapshot of ${path} at ${iso(status.asOf)}`];
  const counts = Object.entries(status.counts).filter(([, count]) => count > 0);
  lines.push(`tickets: ${counts.length === 0 ? "none" : counts.map(([name, count]) => `${name} ${count}`).join(", ")}`);

  const ticket = (item: PivotStatus["open"][number]): string[] => [
    `  ${item.ticketId}  ${item.stage}/${item.status}  ${quoted(item.title)}`,
    `    start ${item.startThread}; attached ${list(item.threads.slice(1))}; assignments ${item.assignments}; updated ${iso(item.updatedAt)}`,
  ];
  lines.push(`open tickets (${status.open.length}):`, ...status.open.flatMap(ticket));
  lines.push(`recent finished tickets (${status.recent.length}):`, ...status.recent.flatMap(ticket));

  lines.push(`pending receipts (${status.pendingReceipts.length}):`);
  for (const receipt of status.pendingReceipts) {
    lines.push(`  ${receipt.messageId}  thread ${receipt.threadKey}; attempts ${receipt.attempts}; created ${iso(receipt.createdAt)}; last attempt ${iso(receipt.lastAttemptAt)}`);
  }

  lines.push(`last trigger per thread (${status.threads.latest.length} of ${status.threads.total}, newest first):`);
  for (const thread of status.threads.latest) {
    const trigger = thread.trigger;
    if (trigger === undefined) {
      lines.push(`  ${thread.threadKey}  trigger ${thread.triggerId}; record not found`);
      continue;
    }
    const outcome = trigger.disposition === "main-session" ? `main-session; started ${list(trigger.started)}; delivered ${list(trigger.delivered)}` : trigger.disposition;
    lines.push(
      `  ${thread.threadKey}  trigger ${thread.triggerId} from ${trigger.source.plugin}:${trigger.source.instance}; ${iso(trigger.receivedAt)}; addressed ${trigger.addressed ? "yes" : "no"}; ${outcome}`,
    );
  }
  return lines;
}
