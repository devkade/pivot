import type { Tx } from "@earendil-works/pi-durable";
import type { TicketStage } from "./api.ts";
import type { TicketCheckpoint, TicketInput } from "./ticket-types.ts";

export type TicketRecord = NonNullable<Awaited<ReturnType<Tx["task"]>>>;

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

export async function findTicketIn(tx: Tx, ticketId: string): Promise<TicketRecord | undefined> {
  let cursor: Awaited<ReturnType<Tx["scanTasks"]>>["next"];
  do {
    const page = await tx.scanTasks({ kind: "pivot.ticket", order: "ascending" }, PAGE, cursor);
    const match = page.items.find((record) => inputOf(record).ticketId === ticketId);
    if (match) return match;
    cursor = page.next;
  } while (cursor !== undefined);
  return undefined;
}

export function isEnded(record: TicketRecord): boolean {
  return record.state.status === "terminal" || record.state.status === "completing";
}

export function isFaulted(record: TicketRecord): boolean {
  return record.state.status === "terminal" && record.state.outcome.status === "faulted";
}

export function checkpointOf(record: TicketRecord): TicketCheckpoint | undefined {
  const state = record.state;
  if (state.status === "terminal" || state.status === "completing") return undefined;
  return state.checkpoint as unknown as TicketCheckpoint;
}

// An open task whose ready result is already recorded counts as Completed: the Ticket's fate is decided, only the seal is left.
export function stageOf(record: TicketRecord, resultRecorded: boolean): TicketStage {
  const state = record.state;
  if (state.status === "terminal" || state.status === "completing") {
    if (state.outcome.status === "completed") return "completed";
    return state.outcome.status === "aborted" ? "stopped" : "open";
  }
  return resultRecorded ? "completed" : "open";
}
