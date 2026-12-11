import { createRegistry, Harness } from "@earendil-works/pi-durable";
import type { Models } from "@earendil-works/pi-ai";
import type { Cursor, Storage } from "@earendil-works/pi-durable";
import type { EntryId } from "@pivot/extension-api";
import type { TicketStatus, TicketSummary } from "./api.ts";
import { CTX } from "./ctx.ts";
import { JobDoc, JobIndexDoc, type JobOwner, OutboxDoc, ReceiptDoc, SOURCE_DOC_KIND, SourceDoc, THREAD_DOC_KIND, ThreadDoc, threadChannelOf, TriggerDoc } from "./docs.ts";
import { triggerKeyOf } from "./ids.ts";
import { migrateTicketRecords } from "./migrate-ticket-record.ts";
import type { ReadRuntime } from "./runtime-context.ts";
import { LIST_MAX_LIMIT, LIVE_STATUSES, searchTickets } from "./search.ts";

const STATUS_RECENT_TICKETS = 10;
const STATUS_THREADS = 20;

const FINISHED_STATUSES: readonly TicketStatus[] = ["completed", "dropped", "stopped"];
const SCAN_PAGE = 100;

export interface PendingReceipt {
  readonly messageId: string;
  readonly threadKey: string;
  readonly attempts: number;
  readonly createdAt: number;
  readonly lastAttemptAt: number;
}

/** An answer the outbox gave up on: nobody received it and nothing will retry it. */
export interface FailedReceipt {
  readonly messageId: string;
  readonly threadKey: string;
  readonly chars: number;
  readonly attempts: number;
  readonly updatedAt: number;
  readonly lastError?: string;
}

/** One background shell job still running, for a person reading `pnpm --filter @pivot/host run status`. */
export interface RunningJob {
  readonly id: string;
  readonly command: string;
  readonly owner: JobOwner;
  readonly startedAtMs: number;
  readonly pid: number;
  readonly out: string;
}

export interface ThreadLastTrigger {
  readonly threadKey: string;
  readonly triggerId: string;
  // The entry that answers in this Thread, when it differs from the entry that took it (issue 05).
  readonly channel?: string;
  // Absent when the Trigger's record cannot be found (its Source instance is unknown).
  readonly trigger?: {
    readonly source: { readonly entry: string };
    readonly receivedAt: number;
    readonly addressed: boolean;
    readonly disposition: "filtered" | "main-session" | "ticket" | "cleared" | "none";
    readonly started: readonly string[];
    readonly delivered: readonly string[];
  };
}

export interface PivotStatus {
  readonly asOf: number;
  readonly counts: Readonly<Record<TicketStatus, number>>;
  readonly open: readonly TicketSummary[];
  readonly recent: readonly TicketSummary[];
  readonly pendingReceipts: readonly PendingReceipt[];
  // The newest Receipts that ended `failed` (OUTBOX_FAILED_KEPT): answers that reached no one. Visible to a person
  // here and to Main on the health board, so a lost answer never reads as a sent one.
  readonly failedReceipts: readonly FailedReceipt[];
  readonly threads: { readonly total: number; readonly latest: readonly ThreadLastTrigger[] };
  /** Background shell jobs the record still calls running, oldest first. */
  readonly jobs: readonly RunningJob[];
}

export interface StatusOptions {
  readonly now?: () => number;
  readonly recent?: number;
  readonly threads?: number;
}

async function* documentKeys(storage: Storage, kind: string): AsyncGenerator<string> {
  let cursor: Cursor | undefined;
  do {
    const page = await storage.scanDocuments({ scope: { kind: "session" }, at: "current", kind }, SCAN_PAGE, cursor, CTX);
    for (const record of page.items) if (record.key !== undefined) yield record.key;
    cursor = page.next;
  } while (cursor !== undefined);
}

async function openTickets(rt: ReadRuntime) {
  const items: TicketSummary[] = [];
  let cursor: string | undefined;
  let counts: PivotStatus["counts"] | undefined;
  do {
    const page = await searchTickets(rt, { where: { status: LIVE_STATUSES }, limit: LIST_MAX_LIMIT, ...(cursor === undefined ? {} : { cursor }) });
    counts ??= page.counts;
    items.push(...page.items);
    cursor = page.next;
  } while (cursor !== undefined);
  return { items, counts: counts! };
}

async function pendingReceipts(rt: ReadRuntime): Promise<PendingReceipt[]> {
  const outbox = await rt.harness.snapshot(OutboxDoc, CTX);
  const pending: PendingReceipt[] = [];
  for (const messageId of outbox?.pending ?? []) {
    const receipt = await rt.harness.snapshot(ReceiptDoc, messageId, CTX);
    if (receipt?.status !== "pending") continue;
    pending.push({ messageId, threadKey: receipt.threadKey, attempts: receipt.attempts, createdAt: receipt.createdAt, lastAttemptAt: receipt.lastAttemptAt });
  }
  return pending;
}

async function failedReceipts(rt: ReadRuntime): Promise<FailedReceipt[]> {
  const outbox = await rt.harness.snapshot(OutboxDoc, CTX);
  const failed: FailedReceipt[] = [];
  for (const messageId of outbox?.failed ?? []) {
    const receipt = await rt.harness.snapshot(ReceiptDoc, messageId, CTX);
    if (receipt?.status !== "failed") continue;
    failed.push({
      messageId,
      threadKey: receipt.threadKey,
      chars: receipt.text.length,
      attempts: receipt.attempts,
      updatedAt: receipt.updatedAt,
      ...(receipt.lastError !== undefined ? { lastError: receipt.lastError } : {}),
    });
  }
  return failed;
}

// Read through snapshots, never a commit: the status Harness is read-only.
async function runningJobs(rt: ReadRuntime): Promise<RunningJob[]> {
  const index = await rt.harness.snapshot(JobIndexDoc, CTX);
  const jobs: RunningJob[] = [];
  for (const id of index?.running ?? []) {
    const record = await rt.harness.snapshot(JobDoc, id, CTX);
    if (!record || record.id === "" || record.state.kind !== "running") continue;
    jobs.push({ id, command: record.command, owner: record.owner, startedAtMs: record.startedAtMs, pid: record.process.pid, out: record.process.out });
  }
  return jobs;
}

async function lastTriggers(rt: ReadRuntime, storage: Storage, limit: number): Promise<PivotStatus["threads"]> {
  const sources: { entry: string }[] = [];
  for await (const key of documentKeys(storage, SOURCE_DOC_KIND)) {
    const source = await rt.harness.snapshot(SourceDoc, key, CTX);
    if (source && source.entry !== "") sources.push({ entry: source.entry });
  }

  const found: ThreadLastTrigger[] = [];
  for await (const key of documentKeys(storage, THREAD_DOC_KIND)) {
    const thread = await rt.harness.snapshot(ThreadDoc, key, CTX);
    if (!thread || thread.threadKey === "" || thread.lastTriggerId === "") continue;
    const channel = threadChannelOf(thread);
    let entry: ThreadLastTrigger = {
      threadKey: thread.threadKey,
      triggerId: thread.lastTriggerId,
      ...(channel === thread.entry ? {} : { channel }),
    };
    for (const source of sources.filter((candidate) => candidate.entry === thread.entry)) {
      const doc = await rt.harness.snapshot(TriggerDoc, triggerKeyOf({ entry: source.entry as EntryId }, thread.lastTriggerId), CTX);
      if (!doc?.received) continue;
      const disposition = doc.disposition;
      entry = {
        ...entry,
        trigger: {
          source,
          receivedAt: doc.receivedAt,
          addressed: doc.addressed,
          disposition: disposition === null ? "none" : disposition.kind,
          started: disposition?.kind === "main-session" ? disposition.started : [],
          delivered: disposition?.kind === "main-session" ? (disposition.delivered ?? []) : [],
        },
      };
      break;
    }
    found.push(entry);
  }
  found.sort((a, b) => (b.trigger?.receivedAt ?? 0) - (a.trigger?.receivedAt ?? 0) || (a.threadKey < b.threadKey ? -1 : 1));
  return { total: found.length, latest: found.slice(0, limit) };
}

// Reads what a Pivot has recorded without ever writing: the Harness is opened read-only, so nothing is recovered, no task
// runs and a commit with writes is refused. `storage` is closed when this returns.
export async function readStatus(storage: Storage, models: Models, options: StatusOptions = {}): Promise<PivotStatus> {
  const now = options.now ?? Date.now;
  // The same upgrade `Pivot.open` runs, before the read-only Harness: a store written before every Ticket had a record
  // and a list would otherwise read as empty, and this build's status would claim a working Pivot has no Tickets. It is
  // safe to write because the host hands this a copy (`withSnapshot`).
  await migrateTicketRecords(storage);
  const harness = await Harness.open(storage, { models, registry: createRegistry(), now, readOnly: true }, CTX);
  try {
    const rt: ReadRuntime = { harness, now };
    const open = await openTickets(rt);
    const recent = await searchTickets(rt, { where: { status: FINISHED_STATUSES }, limit: options.recent ?? STATUS_RECENT_TICKETS });
    return {
      asOf: now(),
      counts: open.counts,
      open: open.items,
      recent: recent.items,
      pendingReceipts: await pendingReceipts(rt),
      failedReceipts: await failedReceipts(rt),
      threads: await lastTriggers(rt, storage, options.threads ?? STATUS_THREADS),
      jobs: await runningJobs(rt),
    };
  } finally {
    await harness.close(CTX);
  }
}
