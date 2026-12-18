// What the Inbox lists, as plain values: one row per Ticket, in the section its most urgent reason names, plus the
// handled Reports the 처리됨 view keeps and the questions a person set aside. No DOM, no React: the pane only draws what
// these say. One Ticket appears once in the open list: a waiting question wins over its Report, a blocking one over a
// plain one.

import type { ReportRef } from "./store.ts";
import { foldMainQuestions, type MainQuestion } from "./main-questions.ts";
import type { Entry, InboxHow, InboxMark, InboxMarks, InboxReportRef, Question, StoredSurface, Ticket, View } from "./types.ts";

/** Only the states that end a period enter Report lists; interim bodies stay in Main, questions stay independent. */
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

/** One of Main's open questions (#306), folded from Main's question entries as an Inbox Report arrival. */
export interface InboxMainQuestionRow {
  readonly id: string;
  readonly kind: "main-question";
  readonly question: MainQuestion;
  /** When Main asked it: the arrival's time in 새 도착. */
  readonly receivedAt: number;
  /** Opened from Inbox, not bold. An open question stays until answered or withdrawn. */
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

interface InboxSections {
  /** Blocking questions: an Executor waits. Longest wait first. */
  readonly stop: readonly InboxQuestionRow[];
  /** Open questions that do not block. Longest wait first. */
  readonly decide: readonly InboxQuestionRow[];
  /** Newest Report first. */
  readonly report: readonly InboxReportRow[];
  /** Main's own open questions as Question Report arrivals (새 도착), newest first. */
  readonly main: readonly InboxMainQuestionRow[];
  /** Open questions put away for later; still unanswered. Longest wait first. */
  readonly aside: readonly InboxQuestionRow[];
  /** Newest handled first. */
  readonly handled: readonly InboxHandledRow[];
}

/** Main's open question records as Inbox Report arrivals, newest first: answered or withdrawn questions leave the list. */
export function inboxMainQuestions(entries: readonly Entry[], seen: ReadonlySet<string>): readonly InboxMainQuestionRow[] {
  return foldMainQuestions(entries).questions
    .filter((item) => item.question.state === "open")
    .map((item): InboxMainQuestionRow => ({
      id: `question:main:${item.id}`,
      kind: "main-question",
      question: item.question,
      receivedAt: item.question.askedAt,
      read: seen.has(item.id),
    }))
    .sort(newestMainQuestion);
}

const newestMainQuestion = (a: InboxMainQuestionRow, b: InboxMainQuestionRow): number =>
  b.receivedAt - a.receivedAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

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

const isStoredRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * The question ids a stored Interview surface names: one per Question component the core wrote. The state layer carries
 * the messages without a type of its own (parts/a2ui.tsx gates them and draws them), so a component's props are read as
 * the plain values the gate checked.
 */
function askedQuestionIds(messages: StoredSurface): string[] {
  const ids: string[] = [];
  for (const message of messages) {
    const update = isStoredRecord(message) ? message.updateComponents : undefined;
    if (!isStoredRecord(update) || !Array.isArray(update.components)) continue;
    for (const component of update.components) {
      if (isStoredRecord(component) && typeof component.questionId === "string") ids.push(component.questionId);
    }
  }
  return ids;
}

/**
 * The place in its Ticket's count of the newest Report the entries hold that asked `questionId`: its Interview surface
 * names the question. `undefined` when none of the entries read so far asked it; the question then opens its Ticket.
 */
function askingReportSeq(entries: readonly Entry[], ticketId: string, questionId: string | undefined): number | undefined {
  if (questionId === undefined) return undefined;
  let found: number | undefined;
  for (const entry of entries) {
    const report = entry.kind === "report" ? entry.report : undefined;
    if (report?.ticketId !== ticketId || report.seq === undefined) continue;
    const messages = report.interview?.messages;
    if (messages !== undefined && askedQuestionIds(messages).includes(questionId)) found = report.seq;
  }
  return found;
}

/** The document a waiting question opens: the Report that asked it, or its Ticket when no Report names it. */
export function questionView({ ticket, question }: InboxQuestionRow, entries: readonly Entry[]): View {
  const ticketId = ticket.ticketId;
  const seq = question.reportSeq ?? askingReportSeq(entries, ticketId, question.id);
  return seq === undefined ? { kind: "ticket", id: ticketId } : { kind: "report", ticketId, seq };
}

/** Whether a question belongs to that Report: by its own sequence, or the one the Report's entry names. */
export function belongsToReport(question: Question, ref: Extract<View, { kind: "report" }>, entry: Entry | undefined): boolean {
  return (question.reportSeq ?? (entry === undefined ? undefined : askingReportSeq([entry], ref.ticketId, question.id))) === ref.seq;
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
  if (report === undefined || !isResult(report.state) || report.receivedAt <= 0) return undefined;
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
 * The Inbox's lists from the Ticket list and the marks. A Ticket in 멈춤 or 결정 shows that question instead of its
 * Report; a set-aside question leaves its section but stays under 나중에. The handled list keeps a Report after its
 * Ticket moves on, and marks it superseded when a newer Report has arrived.
 */
export function inboxSections(tickets: readonly Ticket[], marks: InboxMarks, mainQuestions: readonly InboxMainQuestionRow[] = []): InboxSections {
  const stop: InboxQuestionRow[] = [];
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
  const handled: InboxHandledRow[] = [];
  for (const [ticketId, mark] of Object.entries(marks.marks)) {
    if (mark.handled === null || !isResult(mark.handled.state)) continue;
    const ticket = byId.get(ticketId);
    const latest = ticket?.latestReport;
    handled.push({
      id: `handled:${ticketId}`,
      ticketId,
      title: ticket?.title ?? "Ticket work report",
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
  return {
    stop: stop.sort(oldest),
    decide: decide.sort(oldest),
    report: report.sort(newest),
    main: mainQuestions.filter((row) => row.question.state === "open").sort(newestMainQuestion),
    aside: aside.sort(oldest),
    handled: handled.sort((a, b) => b.handledAt - a.handledAt || b.receivedAt - a.receivedAt || (a.ticketId < b.ticketId ? -1 : a.ticketId > b.ticketId ? 1 : 0)),
  };
}

/** One expanded Ticket group. A waiting Ticket keeps every question and its latest unhandled Report together. */
export interface InboxTicketGroup {
  readonly ticketId: string;
  readonly title: string;
  readonly displayId?: string;
  readonly questions: readonly InboxQuestionRow[];
  readonly report?: InboxReportRow;
  readonly handled?: InboxHandledRow;
  readonly attention: number;
  readonly unread: number;
}

/** Preserve section priority and ordering, while grouping all items by their canonical Ticket key. */
export function inboxGroups(tickets: readonly Ticket[], marks: InboxMarks, mainQuestions: readonly InboxMainQuestionRow[] = []): {
  readonly attention: readonly InboxTicketGroup[];
  readonly report: readonly InboxTicketGroup[];
  readonly aside: readonly InboxTicketGroup[];
  readonly handled: readonly InboxTicketGroup[];
  readonly main: readonly InboxMainQuestionRow[];
} {
  const sections = inboxSections(tickets, marks, mainQuestions);
  const group = (ticket: Ticket, questions: readonly InboxQuestionRow[], report?: InboxReportRow): InboxTicketGroup => ({
    ticketId: ticket.ticketId,
    title: ticket.title || "Ticket work report",
    ...(ticket.displayId === undefined ? {} : { displayId: ticket.displayId }),
    questions,
    ...(report === undefined ? {} : { report }),
    attention: questions.length,
    unread: report !== undefined && !report.read ? 1 : 0,
  });
  const attention = [...sections.stop, ...sections.decide].map(({ ticket }) => {
    const away = new Set(marks.marks[ticket.ticketId]?.aside ?? []);
    const questions = (ticket.questions ?? []).filter((item) => item.id === undefined || !away.has(item.id))
      .map((item) => questionRow(ticket, item))
      .sort((a, b) => Number(b.question.blocking === true) - Number(a.question.blocking === true) || a.at - b.at);
    return group(ticket, questions, reportRow(ticket, marks.marks[ticket.ticketId]));
  });
  const aside = new Map<string, InboxQuestionRow[]>();
  for (const row of sections.aside) {
    const rows = aside.get(row.ticket.ticketId) ?? [];
    rows.push(row);
    aside.set(row.ticket.ticketId, rows);
  }
  return {
    attention,
    report: sections.report.map((row) => group(row.ticket, [], row)),
    aside: [...aside.values()].flatMap((rows) => rows[0] === undefined ? [] : [group(rows[0].ticket, rows)]),
    handled: sections.handled.map((row) => ({
      ticketId: row.ticketId, title: row.title || "Ticket work report",
      displayId: tickets.find((ticket) => ticket.ticketId === row.ticketId)?.displayId,
      questions: [], handled: row, attention: 0, unread: 0,
    })),
    main: sections.main,
  };
}

/** The rail's rows: only the ones a person must act on (멈춤 and 결정), as the design counts them. */
export function inboxRows(sections: InboxSections): readonly InboxQuestionRow[] {
  return [...sections.stop, ...sections.decide];
}
