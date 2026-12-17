import { isDeepStrictEqual } from "node:util";
import type { Report } from "@pivot/extension-api";
import { questionContextFields } from "./question-context.ts";
import type { QuestionView, TicketStatus } from "./api.ts";
import type { AttentionState, EndingState, QuestionState, StoredReport, TicketStateValue } from "./docs.ts";
import { CoreError } from "./errors.ts";
import { checkReportPicture } from "./report-picture.ts";
import { endedAs, type Ended } from "./ticket-types.ts";

// The ending Report a state is, if it is one. Every other state leaves the period open.
export const endingOf = (state: string): EndingState | undefined => (state === "ready" || state === "dropped" || state === "failed" ? state : undefined);

// The pure model of S5: open questions, the idle flag, and the person-visible status. Nothing here touches storage; the
// callers (report, deliver, read, candidates) apply it inside their own commits.

export const MAX_OPEN_QUESTIONS = 8;
export const QUESTION_MAX = 2000;
// Most ids a single Report may withdraw or a single deliver may answer.
export const MAX_IDS = 8;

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
  return { open: [...(attention?.open ?? [])].map((item) => ({ ...item })), closed: [...(attention?.closed ?? [])] };
}

// The reducer of section 1.4, applied to the document in place. Order inside one Report: withdraw, the ending rule, the
// question, the `blocked` rule, the `idle` flag. It throws `invalid_input` before it changes anything.
export function applyReport(state: TicketStateValue, input: Report, seq: number, now: number): ReportEffect {
  const work = attentionOf(state);
  const close = (item: QuestionState, by: "answer" | "withdrawn"): void => {
    work.open.splice(work.open.indexOf(item), 1);
    work.closed.push({ id: item.id, text: item.text, at: now, by });
  };

  const withdrawn: QuestionState[] = [];
  for (const id of input.withdraw ?? []) {
    const item = work.open.find((open) => open.id === id);
    if (item) {
      close(item, "withdrawn");
      withdrawn.push(item);
    }
  }

  if (input.body !== undefined && input.state === "ready" && work.open.length) throw invalid("report: answer or explicitly withdraw open questions before ready");
  let changed = withdrawn.length > 0;
  const ending = endingOf(input.state) !== undefined;
  if (ending) {
    changed ||= work.open.length > 0;
    for (const item of [...work.open]) close(item, "withdrawn");
  }

  const opened: QuestionState[] = [];
  const escalated: string[] = [];
  // Opens one item, or escalates the open item with the same text. Both a plain question and each interview question go
  // through it; only the interview may reopen a text that was already answered or withdrawn.
  const open = (text: string, blocking: boolean, make: () => QuestionState, reopenClosed = false): void => {
    const known = work.open.find((item) => item.text === text);
    if (known) {
      if (input.context !== undefined && !isDeepStrictEqual(known.context, input.context)) {
        known.context = input.context;
        changed = true;
      }
      if (input.interview !== undefined) {
        const next = make();
        if (next.options) known.options = next.options;
        else delete known.options;
        if (next.kind) known.kind = next.kind;
        if (next.number !== undefined) known.number = next.number;
        else delete known.number;
        if (next.input) known.input = next.input;
        else delete known.input;
        if (next.interviewId) known.interviewId = next.interviewId;
      }
      if (blocking && !known.blocking) {
        known.blocking = true;
        escalated.push(known.id);
      }
      return;
    }
    // A plain question is not re-asked after an answer; a new Interview may ask it again, as #5.6 says a changed
    // question arrives as a new Report and a new Interview.
    if (!reopenClosed && work.closed.some((item) => item.text === text)) return;
    const item = make();
    if (input.context !== undefined) item.context = input.context;
    work.open.push(item);
    opened.push(item);
  };

  const text = questionOf(input);
  if (text !== null && !ending) {
    const blocking = input.blocking === true || input.state === "blocked";
    open(text, blocking, () => ({ id: `q${seq}`, text, blocking, seq, askedAt: now, number: 1 }));
  }
  if (input.interview !== undefined && !ending) {
    input.interview.questions.forEach((question, index) => {
      const questionText = question.text.trim();
      const blocking = question.blocking === true || input.state === "blocked";
      const kind = question.kind ?? (question.options === undefined ? "text" : "choice");
      open(questionText, blocking, () => ({
        id: index === 0 ? `q${seq}` : `q${seq}.${index + 1}`,
        text: questionText,
        blocking,
        seq,
        askedAt: now,
        kind,
        ...(kind === "text" && question.number !== undefined ? { number: question.number } : {}),
        ...(kind === "choice"
          ? {
              options: question.options?.map(({ preview: _preview, ...choice }) => choice),
            }
          : {}),
        ...(question.input === undefined ? {} : { input: question.input }),
        interviewId: `interview:${input.ticketId}:${seq}`,
      }), true);
    });
  }

  if (input.state === "blocked") {
    for (const item of work.open) {
      if (!item.blocking) {
        item.blocking = true;
        escalated.push(item.id);
      }
    }
    if (work.open.length === 0) {
      const item = { id: `q${seq}`, text: input.text, blocking: true, seq, askedAt: now, number: 1 };
      work.open.push(item);
      opened.push(item);
    }
  }

  if (work.open.length > MAX_OPEN_QUESTIONS) throw invalid(`report: at most ${MAX_OPEN_QUESTIONS} open questions per ticket`);

  state.attention = work.open.length > 0 || work.closed.length > 0 || state.attention !== null ? work : null;
  state.idle = input.state === "idle";
  return { ...(opened[0] === undefined ? {} : { opened: opened[0] }), openedQuestions: opened, escalated, withdrawn, changed: changed || opened.length > 0 || escalated.length > 0 };
}

// Moves the named open items to `closed` (by `answer`) and returns them. The caller validated the ids. Clears `idle`.
export function applyAnswers(state: TicketStateValue, ids: readonly string[], now: number): QuestionState[] {
  const attention = state.attention;
  const answered: QuestionState[] = [];
  if (attention !== null) {
    attention.closed ??= [];
    for (const id of ids) {
      const index = attention.open.findIndex((item) => item.id === id);
      if (index < 0) continue;
      const [item] = attention.open.splice(index, 1);
      attention.closed.push({ id: item!.id, text: item!.text, at: now, by: "answer" });
      answered.push(item!);
    }
  }
  state.idle = false;
  return answered;
}

// Any delivery ends Idle; it never touches the open items.
export function applyDelivery(state: TicketStateValue): void {
  state.idle = false;
}

export const openQuestions = (state: TicketStateValue | null | undefined): QuestionState[] => state?.attention?.open ?? [];

export const questionViews = (state: TicketStateValue | null | undefined): QuestionView[] =>
  [...openQuestions(state)]
    .sort((a, b) => a.seq - b.seq)
    .map((item) => ({
      id: item.id, text: item.text, blocking: item.blocking, askedAt: item.askedAt, reportSeq: item.surfaceSeq ?? item.seq,
      ...questionContextFields(item.context),
      ...(item.options === undefined ? {} : { options: item.options.map(({ number: _number, ...option }) => option) }),
    }));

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
