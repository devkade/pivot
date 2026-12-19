import { isDeepStrictEqual } from "node:util";
import type { Report } from "@pivot/extension-api";
import { MAX_IDS, MAX_OPEN_QUESTIONS, QUESTION_MAX, answerQuestions, closeQuestion, questionRecord, openQuestions } from "./questions.ts";
import type { TicketStatus } from "./api.ts";
import type { AttentionState, EndingState, QuestionState, StoredReport, TicketStateValue } from "./docs.ts";
import { CoreError } from "./errors.ts";
import { checkReportPicture } from "./report-picture.ts";
import { endedAs, type Ended } from "./ticket-types.ts";

// The ending Report a state is, if it is one. Every other state leaves the period open.
export const endingOf = (state: string): EndingState | undefined => (state === "ready" || state === "dropped" || state === "failed" ? state : undefined);

// The pure model of S5: open questions, the idle flag, and the person-visible status. Nothing here touches storage; the
// callers (report, deliver, read, candidates) apply it inside their own commits.

const invalid = (message: string): CoreError => new CoreError("invalid_input", message);

// The question text as stored and compared: trimmed.
const questionOf = (input: Pick<Report, "question">): string | null =>
  typeof input.question === "string" ? input.question.trim() : null;

function checkIds(name: string, ids: unknown): void {
  if (!Array.isArray(ids)) throw invalid(`report: ${name} must be a list of question ids`);
  if (ids.length > MAX_IDS) throw invalid(`report: at most ${MAX_IDS} ids in ${name}`);
  if (ids.some((id) => typeof id !== "string" || id.trim() === "")) throw invalid(`report: every id in ${name} must be a non-empty string`);
}

// The Report fields of S5 that need no state to judge (the open-question cap is checked by applyReport).
export function checkReportFields(input: Report): void {
  const ending = endingOf(input.state) !== undefined;
  if (input.question !== undefined) {
    if (typeof input.question !== "string" || input.question.trim() === "") throw invalid("report: question must be a non-empty string");
    if (input.question.trim().length > QUESTION_MAX) throw invalid(`report: question is longer than ${QUESTION_MAX} characters`);
    if (ending) throw invalid(`report: a ${input.state} Report cannot carry a question`);
  }
  if (input.blocking !== undefined && typeof input.blocking !== "boolean") throw invalid("report: blocking must be a boolean");
  if (input.blocking === true && input.question === undefined && input.state !== "blocked") {
    throw invalid("report: blocking needs a question (or state blocked)");
  }
  if (input.question !== undefined && input.interview !== undefined) throw invalid("report: send a question or an interview, never both");
  if (input.interview !== undefined && ending) throw invalid(`report: a ${input.state} Report cannot carry an interview`);
  if (input.picture !== undefined) checkReportPicture(input.picture);
  if (input.withdraw !== undefined) checkIds("withdraw", input.withdraw);
}

// A Report that repeats the stored latest one in every field changes nothing and is not relayed again. The two marks the
// progress tool sets are compared too: a heartbeat relayed again is not the news report that shares its text.
export function sameReport(stored: StoredReport | null, input: Report & { readonly heartbeat?: boolean; readonly note?: boolean }): boolean {
  if (stored === null) return false;
  const withdraw = input.withdraw ?? [];
  const storedWithdraw = stored.withdraw ?? [];
  return (
    stored.state === input.state &&
    (stored.heartbeat ?? false) === (input.heartbeat === true) &&
    (stored.note ?? false) === (input.note === true) &&
    stored.text === input.text &&
    stored.evidence === (input.evidence ?? null) &&
    isDeepStrictEqual(stored.parts ?? null, input.parts ?? null) &&
    isDeepStrictEqual(stored.body ?? null, input.body ?? null) &&
    isDeepStrictEqual(stored.work, input.work) &&
    isDeepStrictEqual(stored.context ?? null, input.context ?? null) &&
    isDeepStrictEqual(stored.interview ?? null, input.interview ?? null) &&
    isDeepStrictEqual(stored.picture ?? null, input.picture ?? null) &&
    (stored.question ?? null) === questionOf(input) &&
    (stored.blocking ?? false) === (input.blocking === true) &&
    storedWithdraw.length === withdraw.length &&
    storedWithdraw.every((id, index) => id === withdraw[index])
  );
}

export interface ReportEffect {
  // The first item this Report opened (its only one, unless it carried an interview).
  readonly opened?: QuestionState;
  // Every item this Report opened: one for a plain question, one per interview question.
  readonly openedQuestions: QuestionState[];
  // Ids of existing items this Report turned blocking.
  readonly escalated: string[];
  // Items the `withdraw` list closed (the ending rule's closures are not listed: the result is the news).
  readonly withdrawn: QuestionState[];
  // Open items or their blocking flags changed.
  readonly changed: boolean;
}

function attentionOf(state: TicketStateValue): AttentionState {
  const attention = state.attention;
  return { open: [...(attention?.open ?? [])].map((item) => ({ ...item })), closed: (attention?.closed ?? []).map(item => ({ ...item })) };
}

// The reducer of section 1.4, applied to the document in place. Order inside one Report: withdraw, the ending rule, the
// question, the `blocked` rule, the `idle` flag. It throws `invalid_input` before it changes anything.
export function applyReport(state: TicketStateValue, input: Report, seq: number, now: number): ReportEffect {
  const work = attentionOf(state);
  const withdrawn: QuestionState[] = [];
  for (const id of input.withdraw ?? []) {
    const result = closeQuestion(work, id, "withdrawn", now);
    if (result) withdrawn.push(result.item);
  }

  if (input.completion && input.state === "ready" && work.open.length) throw invalid("report: answer or explicitly withdraw open questions before ready");
  let changed = withdrawn.length > 0;
  const ending = endingOf(input.state) !== undefined;
  if (ending) {
    changed ||= work.open.length > 0;
    for (const item of [...work.open]) closeQuestion(work, item.id, "withdrawn", now);
  }

  const opened: QuestionState[] = [];
  const escalated: string[] = [];
  // Opens one item, or escalates the open item with the same text. Both a plain question and each interview question go
  // through it; only the interview may reopen a text that was already answered or withdrawn.
  const open = (item: QuestionState): void => {
    const { text, blocking } = item;
    const known = work.open.find((existing) => existing.text === text);
    if (known) {
      if (input.context !== undefined && !isDeepStrictEqual(known.context, input.context)) {
        known.context = input.context;
        changed = true;
      }
      if (input.interview !== undefined) {
        if (item.options) known.options = item.options;
        else delete known.options;
        if (item.kind) known.kind = item.kind;
        if (item.number !== undefined) known.number = item.number;
        else delete known.number;
        if (item.input) known.input = item.input;
        else delete known.input;
        if (item.interviewId) known.interviewId = item.interviewId;
      }
      if (blocking && !known.blocking) {
        known.blocking = true;
        escalated.push(known.id);
      }
      return;
    }
    // A plain question is not re-asked after an answer; a new Interview may ask it again, as #5.6 says a changed
    // question arrives as a new Report and a new Interview.
    if (!input.interview && work.closed.some((closed) => closed.text === text)) return;
    if (input.context !== undefined) item.context = input.context;
    work.open.push(item);
    opened.push(item);
  };

  const origin = { kind: "ticket", ticketId: input.ticketId, blocked: input.state === "blocked", index: 0 } as const;
  const text = questionOf(input);
  if (!ending && text !== null) open(questionRecord({ ...origin, blocked: origin.blocked || input.blocking === true }, seq, now, text));
  if (!ending && input.interview) {
    for (const [index, question] of input.interview.questions.entries()) open(questionRecord({ ...origin, index }, seq, now, question));
  }

  if (input.state === "blocked") {
    for (const item of work.open) {
      if (!item.blocking) {
        item.blocking = true;
        escalated.push(item.id);
      }
    }
    if (work.open.length === 0) {
      const item = questionRecord(origin, seq, now, input.text);
      work.open.push(item);
      opened.push(item);
    }
  }

  if (work.open.length > MAX_OPEN_QUESTIONS) throw invalid(`report: at most ${MAX_OPEN_QUESTIONS} open questions per ticket`);

  // A later withdrawal or replacement controls the question even if that replacement has since closed.
  for (const closed of work.closed) {
    if (closed.byTriggerRef && (input.withdraw?.includes(closed.id) || opened.some(item => item.text === closed.text))) closed.superseded = true;
  }
  state.attention = work.open.length > 0 || work.closed.length > 0 || state.attention !== null ? work : null;
  state.idle = input.state === "idle";
  return { ...(opened[0] === undefined ? {} : { opened: opened[0] }), openedQuestions: opened, escalated, withdrawn, changed: changed || opened.length > 0 || escalated.length > 0 };
}

// A Ticket answer also resumes an idle Executor. Its ids were checked in the delivery transaction.
export function applyAnswers(state: TicketStateValue, ids: readonly string[], now: number, triggerRef?: string): QuestionState[] {
  applyDelivery(state);
  return state.attention ? answerQuestions(state.attention, ids, now, triggerRef).map(change => change.item) : [];
}

// Any delivery ends Idle; it never touches the open items.
export function applyDelivery(state: TicketStateValue): void {
  state.idle = false;
}

// The stage table (section 1.2). `ended` is `endedOf(newest period's task)`: undefined while the task is open. `state` is
// the open period's document; null or undefined before it exists, which counts as `working`.
export function statusOf(ended: Ended | undefined, state: TicketStateValue | null | undefined): TicketStatus {
  if (ended !== undefined) return ended;
  if (state?.result) return endedAs(state.result.state);
  const open = openQuestions(state);
  if (open.some((item) => item.blocking)) return "blocked";
  if (open.length > 0) return "attention";
  if (state?.idle === true) return "idle";
  return "working";
}
