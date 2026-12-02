// What the top of an ended Ticket's view says (#153), as plain values: the outcome in a word, when it ended, how long
// it ran, how many Assignments it took, what its answers cost, and the outcome text with its evidence. Read from the
// core's Ticket view (`/api/tickets/<id>`) and the conversation's entries the page holds; no DOM.

import { TICKET_SECTION } from "./model.ts";
import { stateLabel } from "./tools.ts";
import type { Entry, Ticket, TicketDetail } from "./types.ts";

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

/** A span of time in the largest two units that say it: "45분", "3시간 12분", "2일 4시간"; under a minute, "1분 미만". */
export function duration(ms: number): string {
  if (!(ms >= MINUTE_MS)) return "1분 미만";
  const days = Math.floor(ms / DAY_MS);
  const hours = Math.floor((ms % DAY_MS) / HOUR_MS);
  const minutes = Math.floor((ms % HOUR_MS) / MINUTE_MS);
  if (days > 0) return hours > 0 ? `${days}일 ${hours}시간` : `${days}일`;
  if (hours > 0) return minutes > 0 ? `${hours}시간 ${minutes}분` : `${hours}시간`;
  return `${minutes}분`;
}

/** Whether sending to a Ticket in `status` reopens it (GLOSSARY: Resume): Completed and Dropped do; Stopped never does. */
export const resumesOnSend = (status: string | undefined): boolean => status === "completed" || status === "dropped";

/**
 * The key a Ticket's view read is good for: the Ticket's id, its status and its last activity, as the list (or a read
 * on its own) gives them. A Ticket that resumed and ended again has the same id and status but newer activity, so the
 * outcome read before it no longer holds. `undefined` for no Ticket.
 */
export const readKey = (ticket: Ticket | TicketDetail | undefined): string | undefined =>
  ticket === undefined ? undefined : `${ticket.ticketId}\u0000${ticket.status}\u0000${ticket.updatedAt}`;

export interface EndedSummary {
  readonly word: string;
  readonly endedAt: number;
  readonly ranFor: string | undefined;
  readonly assignments: number;
  readonly cost: number;
  readonly partial: boolean;
  readonly text: string | undefined;
  readonly evidence: string | undefined;
  readonly resumes: boolean;
}

/**
 * The summary of `ticket` (a TicketDetail) once it has ended, else `undefined`. `entries`: the conversation's entries the
 * page holds; `complete`: whether they reach back to the first one. The cost is summed over the answers that carry usage,
 * and is a lower bound (`partial`) while older entries are not loaded. A Stopped Ticket has no outcome and no stored end
 * time, so its last activity (`updatedAt`) stands in for when it ended. Only a Completed or Dropped Ticket resumes when a
 * person sends to it (GLOSSARY: Resume); a Stopped one never does.
 */
export function endedSummary(ticket: TicketDetail | undefined, entries: readonly Entry[], complete: boolean): EndedSummary | undefined {
  if (ticket === undefined || TICKET_SECTION[ticket.status] !== "finished") return undefined;
  const endedAt = ticket.outcome?.endedAt ?? ticket.updatedAt;
  let cost = 0;
  for (const entry of entries) if (entry.kind === "assistant" && typeof entry.usage?.cost === "number") cost += entry.usage.cost;
  return {
    word: stateLabel(ticket.status),
    endedAt,
    ranFor: ticket.startedAt > 0 && endedAt >= ticket.startedAt ? duration(endedAt - ticket.startedAt) : undefined,
    assignments: ticket.assignments,
    cost,
    partial: !complete,
    text: ticket.outcome?.text,
    evidence: ticket.outcome?.evidence,
    resumes: resumesOnSend(ticket.status),
  };
}
