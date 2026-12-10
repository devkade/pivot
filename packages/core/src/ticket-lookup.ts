import type { TaskId, Tx } from "@earendil-works/pi-durable";
import type { TicketStage } from "./api.ts";
import { TicketIndexDoc, TicketRecordDoc, type EndingState } from "./docs.ts";
import type { Harness } from "@earendil-works/pi-durable";
import { CTX } from "./ctx.ts";
import { endedAs, type Ended, type TicketCheckpoint, type TicketInput, type TicketResult } from "./ticket-types.ts";

export type TicketRecord = NonNullable<Awaited<ReturnType<Tx["task"]>>>;

export const inputOf = (record: TicketRecord): TicketInput => record.input as unknown as TicketInput;

// Every period of the Ticket, oldest first. Only the probe asks for the whole history: it walks back from the newest task
// through each generation's `prev`, so a Ticket costs its own generations rather than every task in the store.
export async function periodsIn(tx: Tx, ticketId: string): Promise<TicketRecord[]> {
  const found: TicketRecord[] = [];
  let next: TicketRecord | undefined = await findTicketIn(tx, ticketId);
  while (next !== undefined) {
    found.unshift(next);
    const prev = inputOf(next).prev;
    next = typeof prev === "number" && prev > 0 ? ((await tx.task(prev as TaskId)) as TicketRecord | undefined) : undefined;
  }
  return found;
}

// Every Ticket the session holds a record for. One document read and one task read per Ticket, where the old read walked
// every task the store ever held. The list is written in the same commit as each record, so it cannot name a Ticket that
// has none.
export async function allTicketsIn(tx: Tx): Promise<TicketPair[]> {
  const index = await tx.doc(TicketIndexDoc);
  const tickets: TicketPair[] = [];
  for (const ticketId of index.ticketIds) {
    const snapshot = await ticketPairIn(tx, ticketId);
    if (snapshot !== undefined) tickets.push(snapshot);
  }
  return tickets;
}

// The same list where the caller may not write: a family document read creates its seed, so a read-only pass uses the
// Harness snapshots, which report absence instead.
export async function allTicketsRead(harness: Harness): Promise<TicketPair[]> {
  const index = await harness.snapshot(TicketIndexDoc, CTX);
  if (index === undefined) return [];
  const tickets: TicketPair[] = [];
  for (const ticketId of index.ticketIds) {
    const snapshot = await ticketPairRead(harness, ticketId);
    if (snapshot !== undefined) tickets.push(snapshot);
  }
  return tickets;
}

// The newest generation's task and the record that named it, read as one pair. A view needs both, and reading them apart
// can pair an ended task with a count a concurrent retry has already moved: a combination that never existed. A Ticket
// with no record reads as unknown, which is what a repeating createTicket needs.
export type TicketPair = { readonly record: TicketRecord; readonly generations: number };

export async function findTicketIn(tx: Tx, ticketId: string): Promise<TicketRecord | undefined> {
  return (await ticketPairIn(tx, ticketId))?.record;
}

// Pending Tickets have no task yet. Copy their start facts while the document overlay is live: callers may use this
// read after the transaction settles (including during executor reconciliation on reopen).
function pendingRecordOf(start: Omit<TicketInput, "prev" | "lane" | "base" | "resume">, cancelled: boolean): TicketRecord {
  const input: TicketInput = {
    ...start,
    source: { ...start.source },
    ...(start.workspace === undefined ? {} : { workspace: { ...start.workspace } }),
    prev: null,
    lane: null,
    base: 0,
    resume: null,
  };
  return { id: 0, input, state: cancelled ? { status: "terminal", outcome: { status: "aborted" } } : { status: "open" } } as unknown as TicketRecord;
}

async function ticketPairIn(tx: Tx, ticketId: string): Promise<TicketPair | undefined> {
  const doc = await tx.doc(TicketRecordDoc, ticketId, null);
  if (doc.latestTaskId === 0) return doc.pendingStart === undefined ? undefined : { record: pendingRecordOf(doc.pendingStart, doc.plan?.state === "cancelled"), generations: 0 };
  const record = (await tx.task(doc.latestTaskId as TaskId)) as TicketRecord | undefined;
  return record === undefined ? undefined : { record, generations: doc.generations };
}

// The same pair where the caller may not write: a family document read creates its seed, so a read-only pass uses the
// Harness snapshot, which reports absence instead.
export async function findTicketRead(harness: Harness, ticketId: string): Promise<TicketRecord | undefined> {
  return (await ticketPairRead(harness, ticketId))?.record;
}

export async function ticketPairRead(harness: Harness, ticketId: string): Promise<TicketPair | undefined> {
  const doc = await harness.snapshot(TicketRecordDoc, ticketId, CTX);
  if (doc === undefined) return undefined;
  if (doc.latestTaskId === 0) return doc.pendingStart === undefined ? undefined : { record: pendingRecordOf(doc.pendingStart, doc.plan?.state === "cancelled"), generations: 0 };
  const record = (await harness.getTask(doc.latestTaskId as TaskId, CTX)) as TicketRecord | undefined;
  return record === undefined ? undefined : { record, generations: doc.generations };
}

export function isEnded(record: TicketRecord): boolean {
  return record.state.status === "terminal" || record.state.status === "completing";
}

export function isFaulted(record: TicketRecord): boolean {
  return record.state.status === "terminal" && record.state.outcome.status === "faulted";
}

// The result an ended period completed with; undefined for an open, stopped or faulted one.
export function resultOf(record: TicketRecord): TicketResult | undefined {
  const state = record.state;
  if (state.status !== "terminal" && state.status !== "completing") return undefined;
  return state.outcome.status === "completed" ? (state.outcome.result as unknown as TicketResult) : undefined;
}

// The Executor conversation of a period: the one it reuses, else the first one it owns; null before a first period's start phase.
export async function laneIn(tx: Tx, record: TicketRecord): Promise<number | null> {
  return inputOf(record).lane ?? (await tx.scanConversations({ ownerTaskId: record.id }, 1)).items[0]?.id ?? null;
}

// undefined: the period is open.
export function endedOf(record: TicketRecord): Ended | undefined {
  const state = record.state;
  if (state.status !== "terminal" && state.status !== "completing") return undefined;
  const result = resultOf(record);
  if (result !== undefined) return endedAs(result.state);
  return state.outcome.status === "aborted" ? "stopped" : "faulted";
}

export function checkpointOf(record: TicketRecord): TicketCheckpoint | undefined {
  const state = record.state;
  if (state.status === "terminal" || state.status === "completing") return undefined;
  return state.checkpoint as unknown as TicketCheckpoint;
}

// An open task whose result is already recorded counts as ended: the Ticket's fate is decided, only the seal is left.
// A failed or faulted period reads `open`: the Ticket can be retried (the status and the Candidate cards tell it apart).
export function stageOf(record: TicketRecord, result: { readonly state: EndingState } | null): TicketStage {
  const ended = endedOf(record) ?? (result === null ? undefined : endedAs(result.state));
  return ended === undefined || ended === "faulted" || ended === "failed" ? "open" : ended;
}
