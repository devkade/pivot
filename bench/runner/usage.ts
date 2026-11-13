// Tokens per role and per Ticket, read from the session's own pivot.sqlite after it closed.
//
// Neither cheaper source is exact. A model request names a model, not a role, so when Main and an Executor share one
// model the Models wrapper cannot split them (it reported every request as Main's); and a rendered conversation entry
// carries the turn's usage only on its text parts, so a turn that answered with a tool call alone would count as no
// tokens at all. Every assistant turn is stored with its full usage under its conversation, and a Ticket's Executor
// conversation records the `pivot.ticket` task that owns it (which names the Ticket), so this file reads that.
//
// The conversation table is Durable's: a conversation with no owner is Main's, and a Ticket's Executor conversation
// has an owner task chain that reaches a `pivot.ticket` task carrying `input.ticketId`. Requests that produced no
// assistant turn (a failed attempt, compaction) are not counted here; the runner's turn total counts them.
import { DatabaseSync } from "node:sqlite";

export interface UsageTotals {
  requests: number;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  cost: number;
}

export interface UsageSplit {
  readonly main: UsageTotals;
  // Every Executor conversation together, whether or not it names a Ticket.
  readonly executor: UsageTotals;
  // One entry per Ticket, keyed by its Ticket id: one Executor Session.
  readonly tickets: Record<string, UsageTotals>;
}

const emptyTotals = (): UsageTotals => ({ requests: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 });

const addTo = (totals: UsageTotals, part: UsageTotals): UsageTotals => ({
  requests: totals.requests + part.requests,
  input: totals.input + part.input,
  output: totals.output + part.output,
  cacheRead: totals.cacheRead + part.cacheRead,
  cacheWrite: totals.cacheWrite + part.cacheWrite,
  cost: totals.cost + part.cost,
});

const objectOf = (value: unknown): Record<string, unknown> | undefined =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;

function parsed(record: unknown): Record<string, unknown> | undefined {
  if (typeof record !== "string") return undefined;
  try {
    return objectOf(JSON.parse(record));
  } catch {
    return undefined;
  }
}

// One stored `pi.assistant` entry's usage; undefined for any other kind, and for an entry that carries none.
function usageOfRecord(record: Record<string, unknown> | undefined): UsageTotals | undefined {
  if (record?.kind !== "pi.assistant") return undefined;
  const message = Array.isArray(record.model) ? record.model[0] : undefined;
  const usage = objectOf(objectOf(message)?.usage);
  if (usage === undefined) return undefined;
  const amounts = ["input", "output", "cacheRead", "cacheWrite"] as const;
  if (amounts.some((key) => typeof usage[key] !== "number")) return undefined;
  const cost = objectOf(usage.cost);
  return {
    requests: 1,
    input: usage.input as number,
    output: usage.output as number,
    cacheRead: usage.cacheRead as number,
    cacheWrite: usage.cacheWrite as number,
    cost: typeof cost?.total === "number" ? cost.total : 0,
  };
}

// Walks a conversation's owner task up to the `pivot.ticket` task that names its Ticket. A conversation Durable owns
// through another task (a retry, a latch) still resolves; the bound stops a malformed record from looping.
function ticketOfTaskChain(taskId: number | undefined, ticketOfTask: ReadonlyMap<number, string>, parentOfTask: ReadonlyMap<number, number>): string | undefined {
  let task = taskId;
  for (let step = 0; task !== undefined && step < 32; step++) {
    const ticketId = ticketOfTask.get(task);
    if (ticketId !== undefined) return ticketId;
    task = parentOfTask.get(task);
  }
  return undefined;
}

export function usageFromPivotDatabase(path: string): UsageSplit {
  const db = new DatabaseSync(path, { readOnly: true });
  let entries: readonly { conversation_id: number; record: string }[];
  let conversations: readonly { id: number; owner_conversation_id: number | null; owner_task_id: number | null }[];
  let tasks: readonly { id: number; record: string }[];
  try {
    // Rows are read field by field: `node:sqlite` hands back one record per row and nothing guarantees its shape.
    entries = db
      .prepare("SELECT conversation_id, record FROM entries")
      .all()
      .flatMap((row) => (typeof row.conversation_id === "number" && typeof row.record === "string" ? [{ conversation_id: row.conversation_id, record: row.record }] : []));
    conversations = db
      .prepare("SELECT id, owner_conversation_id, owner_task_id FROM conversations")
      .all()
      .flatMap((row) =>
        typeof row.id === "number"
          ? [
              {
                id: row.id,
                owner_conversation_id: typeof row.owner_conversation_id === "number" ? row.owner_conversation_id : null,
                owner_task_id: typeof row.owner_task_id === "number" ? row.owner_task_id : null,
              },
            ]
          : [],
      );
    tasks = db
      .prepare("SELECT id, record FROM tasks")
      .all()
      .flatMap((row) => (typeof row.id === "number" && typeof row.record === "string" ? [{ id: row.id, record: row.record }] : []));
  } finally {
    db.close();
  }

  const byConversation = new Map<number, UsageTotals>();
  for (const entry of entries) {
    const usage = usageOfRecord(parsed(entry.record));
    if (usage === undefined) continue;
    byConversation.set(entry.conversation_id, addTo(byConversation.get(entry.conversation_id) ?? emptyTotals(), usage));
  }

  const ticketOfTask = new Map<number, string>();
  const parentOfTask = new Map<number, number>();
  for (const task of tasks) {
    const record = parsed(task.record);
    const input = objectOf(record?.input);
    if (record?.kind === "pivot.ticket" && typeof input?.ticketId === "string") ticketOfTask.set(task.id, input.ticketId);
    if (typeof record?.owner === "number") parentOfTask.set(task.id, record.owner);
  }

  let main = emptyTotals();
  let executor = emptyTotals();
  const tickets: Record<string, UsageTotals> = {};
  for (const conversation of conversations) {
    const totals = byConversation.get(conversation.id);
    if (totals === undefined) continue;
    if (conversation.owner_conversation_id === null) {
      main = addTo(main, totals);
      continue;
    }
    executor = addTo(executor, totals);
    const ticketId = ticketOfTaskChain(conversation.owner_task_id ?? undefined, ticketOfTask, parentOfTask);
    if (ticketId !== undefined) tickets[ticketId] = addTo(tickets[ticketId] ?? emptyTotals(), totals);
  }
  return { main, executor, tickets };
}
