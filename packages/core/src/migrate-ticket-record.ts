// Upgrading a store whose Tickets have no record of their own. Before this, a Ticket's whole history was the set of
// `pivot.ticket` tasks carrying its id, and every read walked them; now one session-scoped document per Ticket
// (`TicketRecordDoc`) names the newest task and carries the Assignment count, and a Ticket without one reads as unknown.
// So an existing store needs a record for every Ticket it already holds, or its Tickets would disappear from every read.
//
// Runs once per open, directly against the raw Storage, for the same reason `migrate-latch.ts` and `migrate-identity.ts`
// do: it must happen before anything reads a Ticket, and it writes a family document no typed call has created yet.
//
// Content-detected, so a second open writes nothing: a Ticket whose record already exists is skipped.
//
// The values derived here are the ones the record would have had:
//   - `latestTaskId`: the newest task carrying the id (the task an ended Ticket's follow-up must continue from);
//   - `generations`: the Assignments the Ticket has started, which is the newest task's `input.base` plus the
//     Assignments that task reported. A faulted newest task reported none, and its `base` still counts every earlier
//     generation, so the count never moves backwards;
//   - `lane`: the newest task's `input.lane`, else the first task's Executor conversation, which is what `laneIn` reads
//     for a period that created its own;
//   - `reportSeq`: the newest task's own relay count, floored to the start of the newest generation's range so a Report
//     already relayed is never relayed under the same key again.
import type { JsonValue } from "@earendil-works/chord/json";
import type { Cursor, DocumentId, Storage, StorageWrite, TaskRecord } from "@earendil-works/pi-durable";
import { CTX } from "./ctx.ts";
import { TICKET_INDEX_KIND, TICKET_RECORD_KIND } from "./docs.ts";

const PAGE = 200;

type AnyTask = TaskRecord<JsonValue, JsonValue, JsonValue>;
type TicketInputShape = {
  readonly ticketId?: string;
  readonly base?: number;
  readonly lane?: number | null;
};
type NewestTaskShape = {
  readonly input?: TicketInputShape;
  readonly state?: { readonly outcome?: { readonly status?: string; readonly result?: { readonly assignments?: number } } };
};

// The tasks a store can hold, whatever they are doing. The groups are concatenated, so their order says nothing about which
// task is newer: that comes from the id, which storage mints in increasing order.
const STATUSES = ["pending", "running", "waiting", "sleeping", "completing", "terminal"] as const;

async function allTickets(storage: Storage): Promise<AnyTask[]> {
  const found: AnyTask[] = [];
  for (const status of STATUSES) {
    let cursor: Cursor | undefined;
    do {
      const page = await storage.scanTasks({ kind: "pivot.ticket", status }, PAGE, cursor, CTX);
      found.push(...page.items);
      cursor = page.next;
    } while (cursor !== undefined);
  }
  return found;
}

// Every page, not the first: a record past it reads as absent, and creating it again collides with the incumbent at the
// same session/kind/key address, which storage refuses — before `Harness.open`, so the store would not start at all.
async function recorded(storage: Storage, ticketId: string): Promise<boolean> {
  let cursor: Cursor | undefined;
  do {
    const page = await storage.scanDocuments({ scope: { kind: "session" }, at: "current", kind: TICKET_RECORD_KIND }, PAGE, cursor, CTX);
    if (page.items.some((record) => record.key === ticketId)) return true;
    cursor = page.next;
  } while (cursor !== undefined);
  return false;
}

export async function migrateTicketRecords(storage: Storage): Promise<void> {
  const tickets = await allTickets(storage);
  if (tickets.length === 0) return;
  // Newest by id, never by the order the scans returned: an older ended generation is terminal, which sorts last, and
  // picking the last match would point the record at a generation that has already finished.
  const newest = new Map<string, AnyTask>();
  const first = new Map<string, AnyTask>();
  for (const task of tickets) {
    const id = (task.input as unknown as TicketInputShape | undefined)?.ticketId;
    if (typeof id !== "string" || id === "") continue;
    const seen = newest.get(id);
    if (seen === undefined || task.id > seen.id) newest.set(id, task);
    const earliest = first.get(id);
    if (earliest === undefined || task.id < earliest.id) first.set(id, task);
  }

  const writes: StorageWrite[] = [];
  for (const [ticketId, task] of newest) {
    if (await recorded(storage, ticketId)) continue;
    const input = (task.input as unknown as TicketInputShape) ?? {};
    const shape = task as unknown as NewestTaskShape;
    const reported = shape.state?.outcome?.status === "completed" ? (shape.state.outcome.result?.assignments ?? 0) : 0;
    const base = input.base ?? 0;
    const generations = Math.max(base + reported, base + 1);
    const lane = input.lane ?? (await firstLane(storage, first.get(ticketId) ?? task));
    // The count this generation reached, not its range's start: a Report relayed under `report:<ticketId>:<seq>` must not
    // be relayed again under the same key, and Durable answers a repeated request key with the first submission.
    const reportSeq = await currentReportSeq(storage, task.id);
    const id = (await storage.mintId()) as DocumentId;
    writes.push({
      type: "document.create",
      record: {
        id,
        kind: TICKET_RECORD_KIND,
        key: ticketId,
        scope: { kind: "session" },
      },
      content: {
        version: 1,
        kind: "base",
        value: { ticketId, latestTaskId: task.id as number, generations, lane, reportSeq },
      },
    });
  }
  // The list every reader that asks "which Tickets exist" consults. Written in the same commit as the records, so it
  // names exactly the Tickets that now have one.
  const index = await ticketIndex(storage);
  const merged = index.ids.slice();
  for (const ticketId of newest.keys()) if (!merged.includes(ticketId)) merged.push(ticketId);
  if (merged.length !== index.ids.length) {
    if (index.id === undefined) {
      writes.push({
        type: "document.create",
        record: { id: (await storage.mintId()) as DocumentId, kind: TICKET_INDEX_KIND, scope: { kind: "session" } },
        content: { version: 1, kind: "base", value: { ticketIds: merged } },
      });
    } else {
      // An index already exists: change it in place. Creating a second one at the same address is refused, which would
      // stop Pivot from opening — this is a store that ran this build, went back to a build without the list, created a
      // Ticket, and came forward again.
      writes.push({
        type: "document.change",
        id: index.id,
        content: { version: 1, kind: "base", value: { ticketIds: merged } },
      });
    }
  }
  if (writes.length === 0) return;
  const result = await storage.commit([writes], () => {}, CTX);
  if (result.kind === "refused") throw new Error(`the Ticket-record migration was refused: ${String(result.refused)}`);
}

// The list as it stands: its document (undefined when none was ever written) and the ids it holds. Every page, because a
// Ticket past the first page would otherwise be dropped from the list this is about to rewrite.
async function ticketIndex(storage: Storage): Promise<{ readonly id: DocumentId | undefined; readonly ids: string[] }> {
  let cursor: Cursor | undefined;
  let id: DocumentId | undefined;
  const ids: string[] = [];
  do {
    const page = await storage.scanDocuments({ scope: { kind: "session" }, at: "current", kind: TICKET_INDEX_KIND }, PAGE, cursor, CTX);
    for (const record of page.items) {
      id ??= record.id as DocumentId;
      const stored = await storage.document(record.id as DocumentId, "current", CTX);
      const value = stored?.value as { readonly ticketIds?: unknown } | undefined;
      // Appended one at a time: a spread passes one argument per Ticket, and a long-lived store's list can reach the
      // engine's argument limit, which would fail the open.
      if (Array.isArray(value?.ticketIds)) for (const ticketId of value.ticketIds as string[]) ids.push(ticketId);
    }
    cursor = page.next;
  } while (cursor !== undefined);
  return { id, ids };
}

async function firstLane(storage: Storage, task: AnyTask): Promise<number | null> {
  const found = await storage.scanConversations({ ownerTaskId: task.id }, 1, undefined, CTX);
  return found.items[0]?.id ?? null;
}

// The newest task's own relay count, if it wrote one.
async function currentReportSeq(storage: Storage, taskId: number): Promise<number> {
  const found = await storage.scanDocuments(
    { scope: { kind: "task", taskId: taskId as never }, at: "current", kind: "pivot.ticket-state" },
    1,
    undefined,
    CTX,
  );
  const record = found.items[0];
  if (record === undefined) return 0;
  const stored = await storage.document(record.id, "current", CTX);
  const value = stored?.value as { readonly reportSeq?: unknown } | undefined;
  return typeof value?.reportSeq === "number" ? value.reportSeq : 0;
}
