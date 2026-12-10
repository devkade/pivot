// Creating a Ticket's Durable task and its record: the one place that decides how a generation begins, so a Resume
// (`deliver.ts`), a retry (`retry.ts`) and the first start (`create-ticket.ts`) cannot drift apart on the parts they share
// — the ownership a Ticket task is created with, the Assignment number it continues from, and the record every generation
// keeps up to date. What the callers differ on stays theirs: why the generation began and what its Assignment reads.
import type { TaskId, Tx } from "@earendil-works/pi-durable";
import { TicketIndexDoc, TicketRecordDoc, TicketStateDoc } from "./docs.ts";
import type { Runtime } from "./runtime-context.ts";
import type { TicketInput } from "./ticket-types.ts";

// A Report is relayed under `report:<ticketId>:<reportSeq>`, and `TicketRecordDoc.reportSeq` carries the count across
// generations, so a resumed generation's first Report must not dedupe onto an earlier one's relay. Each generation opens a
// fresh range, which is why the record's value steps by this stride rather than by one.
const REPORT_SEQ_STRIDE = 1_000_000;

// The first generation of a new Ticket: the record that outlives it, the task, and the task's own document.
export async function createFirstPeriod(rt: Runtime, tx: Tx, ticket: TicketInput): Promise<TaskId> {
  const taskId = await tx.createTask(rt.ticketTask, ticket, {
    ownership: { kind: "conversation" },
    conversationId: rt.root.id,
    background: true,
  });
  await tx.doc(TicketStateDoc, taskId);
  const record = await tx.doc(TicketRecordDoc, ticket.ticketId, null);
  record.ticketId = ticket.ticketId;
  record.latestTaskId = taskId as number;
  record.generations = 1;
  record.lane = ticket.lane;
  // In the same commit as the record, so a reader that lists Tickets can never see one without its record.
  const index = await tx.doc(TicketIndexDoc);
  if (!index.ticketIds.includes(ticket.ticketId)) index.ticketIds = [...index.ticketIds, ticket.ticketId];
  return taskId;
}

// What a caller decides about the generation it asks for; everything else is derived here.
type NextPeriod = {
  // The generation this one follows, as a task id: the record names it, so a caller does not have to.
  readonly latestTaskId: TaskId;
  // That generation's input: the facts a new generation copies rather than re-derives.
  readonly previous: TicketInput;
  // The Executor conversation the new generation reuses; null when it must create one (a retry that switched Executor,
  // whose old conversation was set up for the other profile).
  readonly lane: number | null;
  // Only a retry may switch: the Executor the next generation runs on.
  readonly executor?: string;
  // Exactly one of these says why the generation began; the other stays null, which is what older records mean by absent.
  readonly resume?: TicketInput["resume"];
  readonly retry?: TicketInput["retry"];
};

// The Assignment number a new generation continues from. `record.generations` is the count every generation already
// started, so it is the base; the new generation's Assignment is that plus one. Reading it from the record, rather than
// from the newest task's result, is what makes a faulted generation (whose result records no count) safe to follow.
export async function createNextPeriod(rt: Runtime, tx: Tx, next: NextPeriod): Promise<{ readonly taskId: TaskId; readonly number: number }> {
  // Read before the first write: a transaction's table reads must all come first.
  const record = await tx.doc(TicketRecordDoc, next.previous.ticketId, null);
  const base = record.generations;
  const number = base + 1;
  const input: TicketInput = {
    ...next.previous,
    ...(next.executor === undefined ? {} : { executor: next.executor }),
    prev: next.latestTaskId as number,
    lane: next.lane,
    base,
    resume: next.resume ?? null,
    retry: next.retry ?? null,
  };
  const taskId = await tx.createTask(rt.ticketTask, input, {
    ownership: { kind: "conversation" },
    conversationId: rt.root.id,
    background: true,
  });
  // The generation counts as started the moment its task exists: the record is what a second retry reads for its base, so
  // a number assigned here can never be assigned again, even if the start phase crashes before it runs.
  record.ticketId = next.previous.ticketId;
  record.latestTaskId = taskId as number;
  record.generations = number;
  // A judgement belongs to its Assignment: a Resume starts with every criterion pending until its own ready Report.
  if (record.plan !== undefined) record.plan = { ...record.plan, criteria: record.plan.criteria.map((criterion) => ({ ...criterion, status: "pending" as const })) };
  // A new period supersedes any held ready Report: its hold names an Assignment that no longer decides anything.
  record.planHold = undefined;
  record.lane = next.lane;
  record.reportSeq = base * REPORT_SEQ_STRIDE;
  return { taskId, number };
}

// Where a Report relay's count has reached: the record is the Ticket's one counter, so a generation continues it.
export async function reportSeqOf(tx: Tx, ticketId: string): Promise<number> {
  return (await tx.doc(TicketRecordDoc, ticketId, null)).reportSeq;
}

// The count a Report at `seq` leaves behind, written in the commit that records it.
export async function setReportSeq(tx: Tx, ticketId: string, seq: number): Promise<void> {
  const record = await tx.doc(TicketRecordDoc, ticketId, null);
  record.ticketId = ticketId;
  record.reportSeq = seq;
}
