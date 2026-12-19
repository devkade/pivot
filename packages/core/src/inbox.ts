// What a person did with an Inbox item, kept in the core so the phone and the desktop read one list. One mark per Ticket:
// the newest Report it opened, the Report it handled (with the summary the 처리됨 view names after the Ticket moves on), and
// the open questions it set aside. The console derives the Inbox's sections from these marks and the Ticket list; this
// module owns the rules and the durable writes.
//
// Only result Reports (ready, failed, dropped) enter the Inbox. Interim Reports stay in Main and Ticket history;
// their open questions have independent Inbox items. A result waits for the 처리 action or an answer to Main.
// An explicit 처리 tells Main, and the Ticket's Executor while its period is still open; a reading
// tells nobody, since the run that reported need not be woken for news it can do nothing with. The one bulk sweep at
// deploy stays quiet too.

import { GenerationTask, hook, type HookRegistration } from "@earendil-works/pi-durable";
import type { InboxAction, InboxHow, InboxMark, InboxMarks, InboxReportRef, InboxWriteResult, TicketId } from "./api.ts";
import type { ReportState } from "@pivot/extension-api";
import { CTX } from "./ctx.ts";
import { deliverJobEnd } from "./deliver.ts";
import { endingOf } from "./attention.ts";
import { waitingQuestions } from "./questions.ts";
import { InboxMarksDoc, MainQuestionsDoc, TicketStateDoc, type InboxMarkState, type InboxMarksState, type StoredReport, type TicketStateValue } from "./docs.ts";
import { CoreError } from "./errors.ts";
import { automaticWhenBusy } from "./input-mode.ts";
import type { ReadRuntime, Runtime } from "./runtime-context.ts";
import { shownIn } from "./ticket-names.ts";
import { endedOf, findTicketIn, resultOf, type TicketRecord } from "./ticket-lookup.ts";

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
  if (endingOf(latest.state) === undefined) return undefined;
  return { state: latest.state as ReportState, text: latest.text, receivedAt: latest.receivedAt, ...(latest.seq === undefined ? {} : { seq: latest.seq }) };
}

const questionKey = (owner: string, id: string) => JSON.stringify([owner, id]);

type QuestionAction = Extract<InboxAction, { questionId: string }>;

/** Called only after the owner confirmed the question is still open in this transaction. */
function markQuestion(marks: InboxMarksState, action: QuestionAction, now: number): boolean {
  const key = questionKey(action.ticketId, action.questionId);
  const before = marks.questions?.[key];
  const legacy = marks.marks[action.ticketId]?.aside.includes(action.questionId) ?? false;
  const aside = action.kind === "aside";
  if (action.kind === "question-seen" ? before?.seenAt !== undefined : (before?.aside ?? legacy) === aside) return false;
  const update = action.kind === "question-seen" ? { seenAt: now } : { aside };
  marks.questions = { ...marks.questions, [key]: { ...before, ...update } };
  return true;
}

/** The marks as the page reads them. Reads only: nothing is created, so an untouched home answers with no marks. */
export async function readInbox(rt: ReadRuntime): Promise<InboxMarks> {
  const asOf = rt.now();
  const open = await waitingQuestions(rt);
  const stored = await rt.harness.snapshot(InboxMarksDoc, CTX);
  const marks = stored?.marks ?? {};
  const waiting = open.map(question => {
    const owner = question.source.kind === "main" ? "main" : question.source.ticketId;
    const mark = stored?.questions?.[questionKey(owner, question.id)];
    const legacy = question.source.kind === "ticket" && marks[owner]?.aside.includes(question.id);
    return { ...question, ...(legacy ? { aside: true } : {}), ...mark };
  });
  return { marks, waiting, asOf };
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
    case "question-seen":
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
      if (wasSeen) return { changed: false };
      mark.seen = ref;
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
      // Undo a quiet confirmation as well as its read mark.
      if (handledByRead) mark.handled = null;
      return { changed: true };
    }
  }
}

/** Resolve queued replies from durable placement even after the sending page closes. */
export function createInboxReplyHook(runtimeOf: () => Runtime): HookRegistration {
  return hook(GenerationTask, {
    async beforeRequest(_request, api, context) {
      const rt = runtimeOf();
      if (api.conversationId !== rt.root.id) return undefined;
      try {
        const pending = (await api.snapshot(InboxMarksDoc, context))?.replies ?? [];
        for (const { requestId, ticketId, report } of pending) {
          await inboxAction(rt, { kind: "handle", how: "reply", ticketId, report }, requestId);
        }
      } catch (error) {
        rt.reportExtension(error);
      }
      return undefined;
    },
  });
}

/**
 * One Inbox write. The mark and Main's note commit together; the Executor's delivery follows the commit and is
 * best-effort, because a sealed period has nobody to tell and a closing core may fail the hand-over. A mark handled by a
 * quiet confirmation has neither: it commits alone.
 */
export async function inboxAction(rt: Runtime, input: InboxAction, requestId?: string): Promise<InboxWriteResult> {
  const action = checked(input);
  // The mark this write leaves, so a page can be told one mark instead of the whole Inbox.
  let changed: InboxMark | undefined;
  const outcome = await rt.harness.commit(async (tx): Promise<Handled | undefined> => {
    const marks = await tx.doc(InboxMarksDoc);
    if (requestId !== undefined) {
      if (!marks.replies?.some((reply) => reply.requestId === requestId)) return undefined;
      const submission = await tx.submissionByRequest(rt.root.id, requestId);
      if (submission?.status === "queued") return undefined;
      marks.replies = marks.replies.filter((reply) => reply.requestId !== requestId);
      if (submission?.entry === undefined) return undefined;
    }
    if ("questionId" in action && action.ticketId === "main") {
      const main = await tx.doc(MainQuestionsDoc);
      if (!main.open.some(item => item.id === action.questionId)) return undefined;
      markQuestion(marks, action, rt.now());
      return undefined;
    }
    const record = await findTicketIn(tx, action.ticketId);
    if (record === undefined) throw new CoreError("unknown_ticket", `inbox: no Ticket ${action.ticketId}`);
    // A terminal task's state document cannot be read in a write transaction; its ending Report is in the task's result.
    const state = record.state.status === "terminal" ? undefined : await tx.doc(TicketStateDoc, record.id);
    const latest = latestOf(record, state);
    const now = rt.now();
    // #701: the mode the note to Main joins a run that is going with, read here with the commit's other reads (the mark
    // and the admission are its writes): `followUp` while Main's run is young, `steer` once it has outlasted the budget.
    const whenBusy = await automaticWhenBusy(tx, rt.root.id, now);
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
        changed = mark;
        // Reading and quiet confirmation send no news to Main and never wake an Executor.
        if (applied.handled === undefined || applied.handled === "read") return undefined;
        const note = handledOf(action.ticketId, await shownIn(tx, action.ticketId), latest, applied.handled);
        // The submission record takes its mode from this admission (#695).
        rt.observations.admitted(noteKey(note), { whenBusy });
        await rt.root.admit(tx, {
          type: "input",
          content: noteToMain(note),
          requestId: noteKey(note),
          whenBusy,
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
        changed = mark;
        return undefined;
      }
      case "question-seen":
      case "aside":
      case "unaside": {
        // Only an open question can be put away or brought back; a question the Executor withdrew meanwhile is a no-op.
        if (endedOf(record) !== undefined || !(state?.attention?.open ?? []).some((question) => question.id === action.questionId)) return undefined;
        if (!markQuestion(marks, action, now) || action.kind === "question-seen") return undefined;
        // Older Console versions read the Ticket's aside array and request just this mark.
        if (action.kind === "aside") mark.aside.push(action.questionId);
        else mark.aside = mark.aside.filter(id => id !== action.questionId);
        marks.marks[action.ticketId] = mark;
        changed = mark;
        return undefined;
      }
    }
  }, CTX);

  if (outcome !== undefined && outcome.how !== "bulk") void deliverJobEnd(rt, outcome.ticketId, noteToExecutor(outcome), noteKey(outcome)).catch(rt.reportExtension);
  const inbox = await readInbox(rt);
  return { ...inbox, changed: changed === undefined ? null : { ticketId: action.ticketId, mark: changed } };
}
