import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { backup, DatabaseSync } from "node:sqlite";
import { InMemoryCredentialStore } from "@earendil-works/pi-ai";
import { createModels } from "@earendil-works/pi-ai/models";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { readStatus, type PivotStatus, type StatusOptions } from "@pivot/core";
import { DEFAULT_TIME_ZONE, formatTime } from "@pivot/extension-api";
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

const iso = (ms: number, timeZone: string): string => (ms > 0 ? formatTime(ms, timeZone) : "never");
const list = (items: readonly string[]): string => (items.length === 0 ? "none" : items.join(", "));
const quoted = (text: string): string => JSON.stringify(text);

/** What the settings say the HTTP server does. Absent: this caller did not read the settings, so no line is printed. */
export interface StatusServer {
  readonly enabled: boolean;
  // Absent with `enabled`: an ephemeral port chosen at startup, which a snapshot of the database cannot know.
  readonly port?: number;
}

function serverLine(server: StatusServer): string {
  if (!server.enabled) return "server: off (server.enabled is false; nothing listens)";
  return server.port === undefined ? "server: on, port chosen at startup" : `server: on, http://127.0.0.1:${server.port}/`;
}

// `timeZone`: the instance's zone for every time printed; the default keeps ISO 8601 UTC, the text a status always had.
export function formatStatus(status: PivotStatus, path: string, timeZone: string = DEFAULT_TIME_ZONE, server?: StatusServer): string[] {
  const at = (ms: number): string => iso(ms, timeZone);
  const lines = [`pivot status: snapshot of ${path} at ${at(status.asOf)}`];
  if (server !== undefined) lines.push(serverLine(server));
  const counts = Object.entries(status.counts).filter(([, count]) => count > 0);
  lines.push(`tickets: ${counts.length === 0 ? "none" : counts.map(([name, count]) => `${name} ${count}`).join(", ")}`);

  // `<slug>-<ticketId>`: the id a person reads in a thread and on a Report relay (core slug.ts).
  const ticket = (item: PivotStatus["open"][number]): string[] => [
    `  ${item.displayId}  ${item.stage}/${item.status}  ${quoted(item.title)}`,
    `    start ${item.startThread}; attached ${list(item.threads.slice(1))}; assignments ${item.assignments}; updated ${at(item.updatedAt)}`,
  ];
  lines.push(`open tickets (${status.open.length}):`, ...status.open.flatMap(ticket));
  lines.push(`recent finished tickets (${status.recent.length}):`, ...status.recent.flatMap(ticket));

  lines.push(`pending receipts (${status.pendingReceipts.length}):`);
  for (const receipt of status.pendingReceipts) {
    lines.push(`  ${receipt.messageId}  thread ${receipt.threadKey}; attempts ${receipt.attempts}; created ${at(receipt.createdAt)}; last attempt ${at(receipt.lastAttemptAt)}`);
  }

  lines.push(`last trigger per thread (${status.threads.latest.length} of ${status.threads.total}, newest first):`);
  for (const thread of status.threads.latest) {
    const trigger = thread.trigger;
    if (trigger === undefined) {
      lines.push(`  ${thread.threadKey}  trigger ${thread.triggerId}; record not found`);
      continue;
    }
    const outcome = trigger.disposition === "main-session" ? `main-session; started ${list(trigger.started)}; delivered ${list(trigger.delivered)}` : trigger.disposition;
    const answerer = thread.channel === undefined ? "" : ` answered via ${thread.channel};`;
    lines.push(
      `  ${thread.threadKey}${answerer}  trigger ${thread.triggerId} from ${trigger.source.entry}; ${at(trigger.receivedAt)}; addressed ${trigger.addressed ? "yes" : "no"}; ${outcome}`,
    );
  }
  return lines;
}
