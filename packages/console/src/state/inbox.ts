// What the Inbox lists, as plain values: one row per Ticket, in the section its most urgent reason names, plus the
// handled Reports the 처리됨 view keeps and the questions a person set aside. No DOM, no React: the pane only draws what
// these say. One Ticket appears once in the open list: a waiting question wins over its Report, a blocking one over a
// plain one.

import type { ReportRef } from "./store.ts";
import type { Entry, InboxHow, InboxMark, InboxMarks, InboxReportRef, PlanCard, Question, Ticket } from "./types.ts";

/** The states that end a period: only these wait for the explicit 처리. Every other Report is handled by being opened. */
const RESULT_STATES: Readonly<Record<string, true>> = { ready: true, failed: true, dropped: true };
export const isResult = (state: string): boolean => RESULT_STATES[state] === true;

/** A question row, in a Ticket's open section or under 나중에. */
export interface InboxQuestionRow {
  readonly id: string;
  readonly kind: "question";
  readonly ticket: Ticket;
  readonly question: Question;
  /** When the question was asked; the oldest waits longest. */
  readonly at: number;
}

/** A Ticket's newest Report, as the 보고 section shows it. */
export interface InboxReportRow {
  readonly id: string;
  readonly kind: "report";
  readonly ticket: Ticket;
  readonly state: string;
  readonly text: string;
  readonly receivedAt: number;
  /** The accepted Report's place in the Ticket's count; absent on a record from before it. */
  readonly seq?: number;
  /** Opened, not yet handled. A result Report stays here, not bold, until 처리. */
  readonly read: boolean;
}

/** One Report the person handled, as the 처리됨 view names it after its Ticket has moved on. */
export interface InboxHandledRow {
  readonly id: string;
  readonly ticketId: string;
  readonly title: string;
  readonly state: string;
  readonly text: string;
  readonly receivedAt: number;
  /** The accepted Report's place in the Ticket's count; absent on a record from before it. */
  readonly seq?: number;
  readonly handledAt: number;
  readonly how: InboxHow;
  /** The Ticket has reported again since; this handled Report is history. */
  readonly superseded: boolean;
}

/**
 * A plan card waiting for a person, as the Inbox lists it: its own row, not a Ticket's and not a faked Ticket status. The
 * row names the card; the body pane draws the whole of it, and the decision is the card's own.
 */
export interface InboxPlanRow {
  readonly id: string;
  readonly kind: "plan";
  readonly plan: PlanCard;
  /** When the card was last written: the card that has waited longest comes first, like a question. */
  readonly at: number;
}

/** What a wait on a person is: a question it must answer, or a plan card it must decide. */
export type InboxWaitingRow = InboxQuestionRow | InboxPlanRow;

/** The id a decision names the card by: a standalone plan's own id, or the Ticket whose card it proposes to change. */
export const planIdOf = (plan: PlanCard): string => (plan.source === "plan" ? plan.planId : plan.ticketId) ?? "";

/** One card, named by where it came from, its id and the revision a decision applies to. */
export const planRowId = (plan: PlanCard): string => `plan:${plan.source}:${planIdOf(plan)}:${plan.rev}`;

/** Whether two cards are the one waiting plan: the same id at the same revision. */
export function samePlan(a: PlanCard | undefined, b: PlanCard | undefined): boolean {
  return a !== undefined && b !== undefined && a.source === b.source && planIdOf(a) === planIdOf(b) && a.rev === b.rev;
}

interface InboxSections {
  /** Blocking questions: an Executor waits. Longest wait first. */
  readonly stop: readonly InboxQuestionRow[];
  /** Card rows waiting for a decision: the longest-pending card first. */
  readonly plan: readonly InboxPlanRow[];
  /** Open questions that do not block. Longest wait first. */
  readonly decide: readonly InboxQuestionRow[];
  /** Newest Report first. */
  readonly report: readonly InboxReportRow[];
  /** Open questions put away for later; still unanswered. Longest wait first. */
  readonly aside: readonly InboxQuestionRow[];
  /** Newest handled first. */
  readonly handled: readonly InboxHandledRow[];
}

const REPORT_TITLE_MAX = 100;

/** The Report's first line of prose: whitespace collapsed, cut at a word-free character so it stays one row. */
export function reportTitle(text: string): string {
  const line = (text.split("\n").find((part) => part.trim() !== "") ?? "").replace(/\s+/g, " ").trim();
  if (line === "") return "보고서";
  return line.length > REPORT_TITLE_MAX ? `${line.slice(0, REPORT_TITLE_MAX - 1)}\u2026` : line;
}

/** Two marks name one Report: the sequence when both have it (a Ticket's count never repeats it), else the accept time. */
export const sameReport = (a: InboxReportRef, b: InboxReportRef): boolean => (a.seq !== undefined && b.seq !== undefined ? a.seq === b.seq : a.receivedAt === b.receivedAt);

/**
 * Whether an entry's Report is the one `ref` names. Only the place in the Ticket's count names a card: a row from
 * before the count carries none, and Main then opens without focusing one rather than guessing by time or text.
 */
export function sameReportEntry(report: Pick<NonNullable<Entry["report"]>, "ticketId" | "seq">, ref: ReportRef): boolean {
  return ref.seq !== undefined && report.ticketId === ref.ticketId && report.seq === ref.seq;
}

/** The newest Report the entries hold that `ref` names, or `undefined` while the history has not read back to it. */
export function reportEntryOf(entries: readonly Entry[], ref: ReportRef): Entry | undefined {
  let found: Entry | undefined;
  for (const entry of entries) {
    if (entry.kind === "report" && entry.report !== undefined && sameReportEntry(entry.report, ref)) found = entry;
  }
  return found;
}

const questionRow = (ticket: Ticket, question: Question): InboxQuestionRow => ({
  id: `question:${ticket.ticketId}:${question.id ?? question.askedAt}`,
  kind: "question",
  ticket,
  question,
  at: question.askedAt,
});

function reportRow(ticket: Ticket, mark: InboxMark | undefined): InboxReportRow | undefined {
  const report = ticket.latestReport;
  if (report === undefined || report.receivedAt <= 0) return undefined;
  // A handled Report left the list; a newer one returns the Ticket to it, fresh.
  if (mark?.handled !== null && mark?.handled !== undefined && sameReport(mark.handled, report)) return undefined;
  const ref: InboxReportRef = { ...(report.seq === undefined ? {} : { seq: report.seq }), receivedAt: report.receivedAt };
  return {
    id: `report:${ticket.ticketId}`,
    kind: "report",
    ticket,
    state: report.state,
    text: report.text,
    receivedAt: report.receivedAt,
    ...(report.seq === undefined ? {} : { seq: report.seq }),
    read: mark?.seen !== null && mark?.seen !== undefined && sameReport(mark.seen, ref),
  };
}

/**
 * The Inbox's lists from the Ticket list, the marks and the plan cards waiting (GET /api/plans). A Ticket in 멈춤 or 결정
 * shows that question instead of its Report; a set-aside question leaves its section but stays under 나중에. A card is a
 * row of its own in 계획, so it is listed once and opened like any other row. The handled list keeps a Report after its
 * Ticket moves on, and marks it superseded when a newer Report has arrived.
 */
export function inboxSections(tickets: readonly Ticket[], marks: InboxMarks, plans: readonly PlanCard[] = []): InboxSections {
  const stop: InboxQuestionRow[] = [];
  const plan: InboxPlanRow[] = [];
  const decide: InboxQuestionRow[] = [];
  const report: InboxReportRow[] = [];
  const aside: InboxQuestionRow[] = [];
  for (const ticket of tickets) {
    const mark = marks.marks[ticket.ticketId];
    const away = new Set(mark?.aside ?? []);
    const waiting: Question[] = [];
    for (const question of ticket.questions ?? []) {
      if (question.id !== undefined && away.has(question.id)) aside.push(questionRow(ticket, question));
      else waiting.push(question);
    }
    waiting.sort((a, b) => a.askedAt - b.askedAt);
    // The strongest reason decides the section: a blocking question, else any open question, else the Report.
    const blocker = waiting.find((question) => question.blocking === true);
    if (blocker !== undefined) stop.push(questionRow(ticket, blocker));
    else if (waiting[0] !== undefined) decide.push(questionRow(ticket, waiting[0]));
    else {
      const row = reportRow(ticket, mark);
      if (row !== undefined) report.push(row);
    }
  }

  const byId = new Map(tickets.map((ticket) => [ticket.ticketId, ticket]));
  for (const card of plans) plan.push({ id: planRowId(card), kind: "plan", plan: card, at: card.updatedAt });
  const handled: InboxHandledRow[] = [];
  for (const [ticketId, mark] of Object.entries(marks.marks)) {
    if (mark.handled === null) continue;
    const ticket = byId.get(ticketId);
    const latest = ticket?.latestReport;
    handled.push({
      id: `handled:${ticketId}`,
      ticketId,
      title: ticket?.title ?? ticketId,
      state: mark.handled.state,
      text: mark.handled.text,
      receivedAt: mark.handled.receivedAt,
      ...(mark.handled.seq === undefined ? {} : { seq: mark.handled.seq }),
      handledAt: mark.handled.at,
      how: mark.handled.how,
      superseded: latest !== undefined && !sameReport(mark.handled, latest),
    });
  }

  const oldest = (a: InboxQuestionRow, b: InboxQuestionRow): number => a.at - b.at || (a.ticket.ticketId < b.ticket.ticketId ? -1 : a.ticket.ticketId > b.ticket.ticketId ? 1 : 0);
  const newest = (a: InboxReportRow, b: InboxReportRow): number => b.receivedAt - a.receivedAt || (a.ticket.ticketId < b.ticket.ticketId ? -1 : a.ticket.ticketId > b.ticket.ticketId ? 1 : 0);
  const pending = (a: InboxPlanRow, b: InboxPlanRow): number => a.at - b.at || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  return {
    stop: stop.sort(oldest),
    plan: plan.sort(pending),
    decide: decide.sort(oldest),
    report: report.sort(newest),
    aside: aside.sort(oldest),
    handled: handled.sort((a, b) => b.handledAt - a.handledAt || b.receivedAt - a.receivedAt || (a.ticketId < b.ticketId ? -1 : a.ticketId > b.ticketId ? 1 : 0)),
  };
}

/** The rail's rows: what a person must act on (멈춤, 계획 and 결정), as the design counts them. */
export function inboxRows(sections: InboxSections): readonly InboxWaitingRow[] {
  return [...sections.stop, ...sections.plan, ...sections.decide];
}

/** What the open Inbox draws when no row is left: a failed plan read is a failure first (quiet or not), then the empty
 * line, or nothing in a shell that folds the Inbox. */
export type InboxEmptyView = "rows" | "plan-read-failed" | "empty" | "quiet";
export function inboxEmptyView(sections: InboxSections, plansReadFailed: boolean, quiet: boolean): InboxEmptyView {
  const rows = sections.stop.length + sections.plan.length + sections.decide.length + sections.report.length + sections.aside.length;
  if (rows > 0) return "rows";
  if (plansReadFailed) return "plan-read-failed";
  return quiet ? "quiet" : "empty";
}
