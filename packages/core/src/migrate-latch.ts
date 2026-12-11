// Upgrading from a build whose period waited on a `pivot.latch` child task to one that sleeps on the settle signal
// (`settle-signal.ts`). Runs once per open, directly against the raw Storage, for the same reason `migrate-identity.ts`
// does: `Harness.open` must not see a live latch (its definition is gone, so nothing can ever end it), and no typed `Tx`
// API writes a task's scheduling state.
//
// Three writes, all content-detected so a clean second open finds nothing:
//   - every live `pivot.latch` record becomes terminal `aborted`. Nothing reads it any more; it exists only to hold a
//     join open, and a record whose definition is unregistered never reaches terminal by itself.
//   - a `pivot.ticket` parked in `waiting` on such a latch, with no result recorded in its state document, is rewritten to
//     the sleep the new start phase commits: the same settle checkpoint (lane included, the old `latch` field dropped),
//     the same meaning (an ending Report or Recovery decides it), on the new key. Neither wait has a deadline, so nothing
//     a person was waiting for expires.
//   - a parked one whose result is already recorded is left `waiting`. Durable's own join ends it as soon as the latch
//     above is terminal, and its settle phase seals the recorded result. Rewriting it onto a key would need a delivery
//     nobody makes: only report.ts and recovery.ts send it, and neither has a reason to deliver to this period again.
//
// The host releases its previous writer before it opens the next generation (packages/host/src/main.ts), so this scan
// and the commit that follows it see no concurrent writer; the commit checks IDs, not a task's previous state.
import type { JsonValue } from "@earendil-works/chord/json";
import type { Cursor, DocumentId, Storage, StorageWrite, TaskQuery, TaskRecord } from "@earendil-works/pi-durable";
import { CTX } from "./ctx.ts";
import { settleKeyOf, TicketSettled } from "./settle-signal.ts";

const LEGACY_LATCH = "pivot.latch";
const PAGE = 200;

type AnyTask = TaskRecord<JsonValue, JsonValue, JsonValue>;
type TaskState = AnyTask["state"];
type LegacyState = { readonly status?: string; readonly checkpoint?: { readonly phase?: string; readonly lane?: number | null } };

// Only the states that can still be migrated, so an open after the upgrade reads no historical Ticket: `status` is a
// storage-level filter (one query per live status), not a pass over every record the store ever held.
const LIVE: readonly NonNullable<TaskQuery["status"]>[] = ["pending", "running", "waiting", "sleeping", "completing"];

async function liveTasks(storage: Storage, kind: string, statuses: readonly NonNullable<TaskQuery["status"]>[]): Promise<AnyTask[]> {
  const found: AnyTask[] = [];
  for (const status of statuses) {
    let cursor: Cursor | undefined;
    do {
      const page = await storage.scanTasks({ kind, status }, PAGE, cursor, CTX);
      found.push(...page.items);
      cursor = page.next;
    } while (cursor !== undefined);
  }
  return found;
}

// Whether the period's state document holds an ending result, read at the raw Storage the Harness has not wrapped yet.
async function resultRecorded(storage: Storage, taskId: number): Promise<boolean> {
  const found = await storage.scanDocuments({ scope: { kind: "task", taskId: taskId as never }, at: "current", kind: "pivot.ticket-state" }, 1, undefined, CTX);
  const record = found.items[0];
  if (record === undefined) return false;
  const stored = await storage.document(record.id as DocumentId, "current", CTX);
  const value = stored?.value as { readonly result?: unknown } | undefined;
  return value?.result !== null && value?.result !== undefined;
}

export async function migrateLatchWaits(storage: Storage): Promise<void> {
  const writes: StorageWrite[] = [];
  for (const latch of await liveTasks(storage, LEGACY_LATCH, LIVE)) {
    // A terminal state carries neither memos nor a restart count, as Durable's own `withState` drops them.
    const { memos: _memos, restarts: _restarts, ...rest } = latch;
    const state: TaskState = { status: "terminal", outcome: { status: "aborted" } };
    writes.push({ type: "task", value: { ...rest, state } });
  }
  for (const ticket of await liveTasks(storage, "pivot.ticket", ["waiting"])) {
    const legacy = ticket.state as unknown as LegacyState;
    if (legacy.checkpoint?.phase !== "settle") continue;
    if (await resultRecorded(storage, ticket.id)) continue;
    const state: TaskState = {
      status: "sleeping",
      signals: [TicketSettled.key(settleKeyOf(ticket.id))],
      checkpoint: { phase: "settle", lane: legacy.checkpoint.lane ?? null },
    };
    writes.push({ type: "task", value: { ...ticket, state } });
  }
  if (writes.length === 0) return;
  const result = await storage.commit([writes], () => {}, CTX);
  if (result.kind === "refused") throw new Error(`the settle-signal migration was refused: ${String(result.refused)}`);
}
