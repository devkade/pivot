import type { Tx } from "@earendil-works/pi-durable";
import type { TicketStage } from "./api.ts";
import type { TicketCheckpoint, TicketInput, TicketResult } from "./ticket-types.ts";

export type TicketRecord = NonNullable<Awaited<ReturnType<Tx["task"]>>>;

export type Ended = "completed" | "dropped" | "stopped" | "faulted";

const PAGE = 100;

export const inputOf = (record: TicketRecord): TicketInput => record.input as unknown as TicketInput;

export async function scanTickets(tx: Tx): Promise<TicketRecord[]> {
  const found: TicketRecord[] = [];
  let cursor: Awaited<ReturnType<Tx["scanTasks"]>>["next"];
  do {
    const page = await tx.scanTasks({ kind: "pivot.ticket", order: "ascending" }, PAGE, cursor);
    found.push(...page.items);
    cursor = page.next;
  } while (cursor !== undefined);
  return found;
}

// Every period of the Ticket, oldest first: one Ticket task per period, all with the same ticketId.
export async function periodsIn(tx: Tx, ticketId: string): Promise<TicketRecord[]> {
  return (await scanTickets(tx)).filter((record) => inputOf(record).ticketId === ticketId);
}

// The newest period's task: the one that says whether the Ticket is open, ended or stopped now.
export async function findTicketIn(tx: Tx, ticketId: string): Promise<TicketRecord | undefined> {
  return (await periodsIn(tx, ticketId)).at(-1);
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
  if (result !== undefined) return result.state === "dropped" ? "dropped" : "completed";
  return state.outcome.status === "aborted" ? "stopped" : "faulted";
}

export function checkpointOf(record: TicketRecord): TicketCheckpoint | undefined {
  const state = record.state;
  if (state.status === "terminal" || state.status === "completing") return undefined;
  return state.checkpoint as unknown as TicketCheckpoint;
}

// An open task whose result is already recorded counts as ended: the Ticket's fate is decided, only the seal is left.
// A faulted period reads `open`, as before (the Candidate cards are the only place that tell it apart).
export function stageOf(record: TicketRecord, result: { readonly state: "ready" | "dropped" } | null): TicketStage {
  const ended = endedOf(record);
  if (ended === "completed" || ended === "dropped" || ended === "stopped") return ended;
  if (ended === "faulted") return "open";
  if (result === null) return "open";
  return result.state === "dropped" ? "dropped" : "completed";
}
