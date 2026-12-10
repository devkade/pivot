// What a person did with an Inbox item, kept in the core so the phone and the desktop read one list. One mark per Ticket:
// the newest Report it opened, the Report it handled (with the summary the 처리됨 view names after the Ticket moves on), and
// the open questions it set aside. The console derives the Inbox's sections from these marks and the Ticket list; this
// module owns the rules and the durable writes.
//
// Two rules come from the owner's decisions (research/pivot-inbox-design/decisions.md): a progress Report (any state that
// is not an ending one) is handled by being opened, and a result Report (ready, failed, dropped) waits for the 처리 action
// or an answer to Main. An explicit 처리 tells Main, and the Ticket's Executor while its period is still open; a reading
// tells nobody, since the run that reported need not be woken for news it can do nothing with. The one bulk sweep at
// deploy stays quiet too.

import type { InboxAction, InboxHow, InboxMarks, InboxReportRef, TicketId } from "./api.ts";
import type { ReportState } from "@pivot/extension-api";
import { CTX } from "./ctx.ts";
import { deliverJobEnd } from "./deliver.ts";
import { InboxMarksDoc, TicketStateDoc, type InboxMarkState, type StoredReport, type TicketStateValue } from "./docs.ts";
import { CoreError } from "./errors.ts";
import type { ReadRuntime, Runtime } from "./runtime-context.ts";
import { shownIn } from "./ticket-names.ts";
import { endedOf, findTicketIn, resultOf, type TicketRecord } from "./ticket-lookup.ts";

// The Report states that end a period: only these wait for the explicit 처리. Every other state is news, and opening it is
// all the handling it needs.
const RESULT_STATES: Readonly<Record<string, true>> = { ready: true, failed: true, dropped: true };

export const isResult = (state: string): boolean => RESULT_STATES[state] === true;

const oneLine = (text: string): string => text.replace(/\s+/g, " ").trim();

const emptyMark = (): InboxMarkState => ({ seen: null, handled: null, aside: [] });

const refOf = (report: { readonly seq?: number; readonly receivedAt: number }): InboxReportRef => ({
  ...(report.seq === undefined ? {} : { seq: report.seq }),
  receivedAt: report.receivedAt,
});

// Two refs name one Report: the sequence when both have it (a Ticket's count never repeats it), else the accept time.
const sameReportRef = (a: InboxReportRef, b: InboxReportRef): boolean => (a.seq !== undefined && b.seq !== undefined ? a.seq === b.seq : a.receivedAt === b.receivedAt);

/** A Report as the latest of its Ticket: the open period's newest, or the ending result of a sealed one. */
type LatestReport = { readonly state: ReportState; readonly text: string; readonly receivedAt: number; readonly seq?: number };

function latestOf(record: TicketRecord, state: TicketStateValue | undefined): LatestReport | undefined {
  const result = resultOf(record);
  if (result !== undefined) return { state: result.state, text: result.text, receivedAt: result.receivedAt ?? result.endedAt, ...(result.seq === undefined ? {} : { seq: result.seq }) };
  const latest: StoredReport | null | undefined = state?.latestReport;
  if (latest === undefined || latest === null) return undefined;
  // Progress without a question is Main-only; asking while work continues still has a Report surface.
  if (latest.state === "progress" && !latest.question?.trim() && latest.interview === undefined) return undefined;
  return { state: latest.state as ReportState, text: latest.text, receivedAt: latest.receivedAt, ...(latest.seq === undefined ? {} : { seq: latest.seq }) };
}

/** The marks as the page reads them. Reads only: nothing is created, so an untouched home answers with no marks. */
export async function readInbox(rt: ReadRuntime): Promise<InboxMarks> {
  const stored = await rt.harness.snapshot(InboxMarksDoc, CTX);
  return { marks: stored?.marks ?? {}, asOf: rt.now() };
}

function invalid(message: string): CoreError {
  return new CoreError("invalid_input", `inbox: ${message}`);
}

function checked(action: InboxAction): InboxAction {
  if (typeof action !== "object" || action === null) throw invalid("an action is required");
  if (typeof action.ticketId !== "string" || action.ticketId === "") throw invalid("ticketId must be a non-empty string");
  switch (action.kind) {
    case "seen":
      return action;
    case "handle":
      if (action.how !== "read" && action.how !== "explicit" && action.how !== "reply") throw invalid('how must be "read", "explicit" or "reply"');
      return action;
    case "unhandle":
    case "unread":
      return action;
    case "aside":
    case "unaside":
      if (typeof action.questionId !== "string" || action.questionId === "") throw invalid("questionId must be a non-empty string");
      return action;
    default:
      throw invalid("unknown action");
  }
}

// The Report the page named must still be this Ticket's newest one, so a stale page cannot mark a Report the person never
// saw. An action that names none (the handled view's undo) applies to whatever the Ticket holds now.
function named(action: InboxAction): InboxReportRef | undefined {
  return "report" in action ? action.report : undefined;
}

type Handled = {
  readonly ticketId: TicketId;
  readonly displayId: string;
  readonly state: string;
  readonly text: string;
  readonly how: InboxHow;
  readonly receivedAt: number;
  readonly seq?: number;
};

function handledOf(ticketId: TicketId, displayId: string, report: LatestReport, how: InboxHow): Handled {
  return {
    ticketId,
    displayId,
    state: report.state,
    text: report.text,
    how,
    receivedAt: report.receivedAt,
    ...(report.seq === undefined ? {} : { seq: report.seq }),
  };
}

function noteKey(note: Handled): string {
  return `inbox:${note.ticketId}:${note.seq ?? note.receivedAt}:${note.how}`;
}

/** The note Main reads: which Report the person dealt with and how. It asks for no answer, as a job's end does not. */
function noteToMain(note: Handled): string {
  return `[inbox] ${note.displayId}: the person handled the ${note.state} Report ("${oneLine(note.text)}") by ${note.how}.`;
}

/** The note an open period's Executor receives: its Report was dealt with, so it need not wait for a person. */
function noteToExecutor(note: Handled): string {
  return `The person handled your report (${note.state}): "${oneLine(note.text)}". No reply is needed.`;
}

function applyReportMark(mark: InboxMarkState, report: LatestReport, action: Extract<InboxAction, { kind: "seen" | "handle" | "unhandle" | "unread" }>, now: number): { changed: boolean; handled?: InboxHow } {
  const ref = refOf(report);
  switch (action.kind) {
    case "seen": {
      const wasSeen = mark.seen !== null && sameReportRef(mark.seen, ref);
      const wasHandled = mark.handled !== null && sameReportRef(mark.handled, ref);
      if (wasSeen && (wasHandled || isResult(report.state))) return { changed: false };
      mark.seen = ref;
      // A progress Report is handled by the reading itself; a result Report stays in the list, read, until 처리.
      if (!isResult(report.state) && !wasHandled) {
        mark.handled = { ...ref, state: report.state, text: report.text, at: now, how: "read" };
        return { changed: true, handled: "read" };
      }
      return { changed: true };
    }
    case "handle": {
      if (mark.handled !== null && sameReportRef(mark.handled, ref)) return { changed: false };
      mark.seen = ref;
      mark.handled = { ...ref, state: report.state, text: report.text, at: now, how: action.how };
      return { changed: true, handled: action.how };
    }
    case "unhandle": {
      if (mark.handled === null) return { changed: false };
      mark.handled = null;
      return { changed: true };
    }
    case "unread": {
      const handledByRead = mark.handled?.how === "read";
      if (mark.seen === null && !handledByRead) return { changed: false };
      mark.seen = null;
      // A progress Report was handled by the reading; making it unread returns it to the list too.
      if (handledByRead) mark.handled = null;
      return { changed: true };
    }
  }
}

/**
 * One Inbox write. The mark and Main's note commit together; the Executor's delivery follows the commit and is
 * best-effort, because a sealed period has nobody to tell and a closing core may fail the hand-over. A mark handled by a
 * reading has neither: it commits alone.
 */
export async function inboxAction(rt: Runtime, input: InboxAction): Promise<InboxMarks> {
  const action = checked(input);
  const outcome = await rt.harness.commit(async (tx): Promise<Handled | undefined> => {
    const record = await findTicketIn(tx, action.ticketId);
    if (record === undefined) throw new CoreError("unknown_ticket", `inbox: no Ticket ${action.ticketId}`);
    // A terminal task's state document cannot be read in a write transaction; its ending Report is in the task's result.
    const state = record.state.status === "terminal" ? undefined : await tx.doc(TicketStateDoc, record.id);
    const latest = latestOf(record, state);
    const now = rt.now();
    const marks = await tx.doc(InboxMarksDoc);
    const stored = marks.marks[action.ticketId];
    // A copy, assigned back only when it changed: a document is written by assigning its properties, not by mutating a
    // nested object a reader already held.
    const mark: InboxMarkState = { ...(stored ?? emptyMark()), aside: [...(stored?.aside ?? [])] };

    switch (action.kind) {
      case "seen":
      case "handle": {
        if (latest === undefined) return undefined;
        const target = named(action);
        if (target !== undefined && !sameReportRef(target, refOf(latest))) return undefined;
        const applied = applyReportMark(mark, latest, action, now);
        if (!applied.changed) return undefined;
        marks.marks[action.ticketId] = mark;
        // A reading is the whole of the handling and says nothing. A note to Main is another turn and another cache read
        // for news it took no part in, and a note to the Executor wakes a run that had reported and stopped, which reports
        // again and refreshes the Inbox for the next reading to wake it once more.
        if (applied.handled === undefined || applied.handled === "read") return undefined;
        const note = handledOf(action.ticketId, await shownIn(tx, action.ticketId), latest, applied.handled);
        await rt.root.admit(tx, {
          type: "input",
          content: noteToMain(note),
          requestId: noteKey(note),
          whenBusy: "followUp",
          onAbort: "keep",
          entry: { kind: "pivot.inbox", data: { ticketId: note.ticketId, ...(note.seq === undefined ? {} : { seq: note.seq }), how: note.how } },
        });
        return note;
      }
      case "unhandle":
      case "unread": {
        if (latest === undefined) return undefined;
        if (!applyReportMark(mark, latest, action, now).changed) return undefined;
        marks.marks[action.ticketId] = mark;
        return undefined;
      }
      case "aside":
      case "unaside": {
        // Only an open question can be put away or brought back; a question the Executor withdrew meanwhile is a no-op.
        if (endedOf(record) !== undefined || !(state?.attention?.open ?? []).some((question) => question.id === action.questionId)) return undefined;
        const at = mark.aside.indexOf(action.questionId);
        if (action.kind === "aside" && at >= 0) return undefined;
        if (action.kind === "unaside" && at < 0) return undefined;
        if (action.kind === "aside") mark.aside.push(action.questionId);
        else mark.aside.splice(at, 1);
        marks.marks[action.ticketId] = mark;
        return undefined;
      }
    }
  }, CTX);

  if (outcome !== undefined && outcome.how !== "bulk") void deliverJobEnd(rt, outcome.ticketId, noteToExecutor(outcome), noteKey(outcome)).catch(rt.reportExtension);
  return readInbox(rt);
}
