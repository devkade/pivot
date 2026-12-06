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
import { TICKET_RECORD_KIND } from "./docs.ts";

const PAGE = 200;
const REPORT_SEQ_STRIDE = 1_000_000;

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

// The tasks a store can hold, whatever they are doing: an ended Ticket's newest task is terminal, an open one is not.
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

async function recorded(storage: Storage, ticketId: string): Promise<boolean> {
  const found = await storage.scanDocuments(
    { scope: { kind: "session" }, at: "current", kind: TICKET_RECORD_KIND },
    PAGE,
    undefined,
    CTX,
  );
  return found.items.some((record) => record.key === ticketId);
}

export async function migrateTicketRecords(storage: Storage): Promise<void> {
  const tickets = await allTickets(storage);
  if (tickets.length === 0) return;
  // Oldest first, so the newest task per id is the last one seen.
  const newest = new Map<string, AnyTask>();
  const first = new Map<string, AnyTask>();
  for (const task of tickets) {
    const id = (task.input as unknown as TicketInputShape | undefined)?.ticketId;
    if (typeof id !== "string" || id === "") continue;
    if (!first.has(id)) first.set(id, task);
    newest.set(id, task);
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
    const reportSeq = Math.floor(((await currentReportSeq(storage, task.id)) || 0) / REPORT_SEQ_STRIDE) * REPORT_SEQ_STRIDE;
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
  if (writes.length === 0) return;
  const result = await storage.commit([writes], () => {}, CTX);
  if (result.kind === "refused") throw new Error(`the Ticket-record migration was refused: ${String(result.refused)}`);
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
