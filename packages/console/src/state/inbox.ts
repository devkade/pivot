// What the Inbox lists, as plain values: each blocking question a person must decide, and each Ticket's newest Report
// as an arrival. A Report newer than the one that Ticket's read mark names is fresh; the rest are kept under a folded
// "읽은 보고". No DOM, no React: the pane only draws what these say.

import { sortInFlight } from "./model.ts";
import type { Question, Ticket } from "./types.ts";

/** One blocking question of a blocked or attention Ticket. */
export interface InboxDecision {
  readonly ticket: Ticket;
  readonly question: Question;
}

/** One Ticket's newest Report as the Inbox lists it. */
export interface InboxReport {
  readonly ticket: Ticket;
  readonly state: string;
  readonly text: string;
  readonly receivedAt: number;
  /** The accepted Report's place in the Ticket's count; absent on a record from before it. */
  readonly seq?: number;
  readonly unread: boolean;
}

export interface InboxGroups {
  /** Blocked then attention, each longest-waiting question first, as the Ticket list orders them. */
  readonly decisions: readonly InboxDecision[];
  /** Newest report first, not yet read. */
  readonly fresh: readonly InboxReport[];
  /** Newest report first, already read; kept, folded, so the arrival can be opened again. */
  readonly seen: readonly InboxReport[];
}

const REPORT_TITLE_MAX = 100;

/** The Report's first line of prose: whitespace collapsed, cut at a word-free character so it stays one row. */
export function reportTitle(text: string): string {
  const line = (text.split("\n").find((part) => part.trim() !== "") ?? "").replace(/\s+/g, " ").trim();
  if (line === "") return "보고서";
  return line.length > REPORT_TITLE_MAX ? `${line.slice(0, REPORT_TITLE_MAX - 1)}\u2026` : line;
}

/** Each blocking question of a blocked or attention Ticket, in the list's own order. */
export function decisionRows(tickets: readonly Ticket[]): InboxDecision[] {
  const rows: InboxDecision[] = [];
  for (const ticket of sortInFlight(tickets)) {
    if (ticket.status !== "blocked" && ticket.status !== "attention") continue;
    for (const question of ticket.questions ?? []) if (question.blocking) rows.push({ ticket, question });
  }
  return rows;
}

/** One row per Ticket that reported, its newest Report; `read` maps a Ticket id to the receivedAt it was read at. */
export function reportRows(tickets: readonly Ticket[], read: ReadonlyMap<string, number>): InboxReport[] {
  const rows: InboxReport[] = [];
  for (const ticket of tickets) {
    const report = ticket.latestReport;
    if (report === undefined) continue;
    rows.push({ ticket, state: report.state, text: report.text, receivedAt: report.receivedAt, ...(report.seq === undefined ? {} : { seq: report.seq }), unread: report.receivedAt > (read.get(ticket.ticketId) ?? 0) });
  }
  return rows.sort((a, b) => b.receivedAt - a.receivedAt || (a.ticket.ticketId < b.ticket.ticketId ? -1 : a.ticket.ticketId > b.ticket.ticketId ? 1 : 0));
}

/** The Inbox's three lists: decisions and a Ticket's newest Report, split by whether the person has read it. */
export function inboxGroups(tickets: readonly Ticket[], read: ReadonlyMap<string, number>): InboxGroups {
  const reports = reportRows(tickets, read);
  return {
    decisions: decisionRows(tickets),
    fresh: reports.filter((row) => row.unread),
    seen: reports.filter((row) => !row.unread),
  };
}
