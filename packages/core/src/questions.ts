// Main and Ticket questions share a record and transitions. Each owner still commits its own document.
import type { InterviewQuestion } from "@pivot/extension-api";
import type { QuestionView, WaitingQuestion, WaitingSource } from "./api.ts";
import { CTX } from "./ctx.ts";
import { MainQuestionsDoc, TicketRecordDoc, TicketStateDoc, type AttentionState, type ClosedQuestion, type QuestionState, type TicketStateValue } from "./docs.ts";
import { questionContextFields } from "./question-context.ts";
import type { ReadRuntime } from "./runtime-context.ts";
import { allTicketsRead, inputOf, isEnded } from "./ticket-lookup.ts";
import { ticketIdentity } from "./ticket-names.ts";

/** Maximum open records per owner and questions per batch. */
export const MAX_OPEN_QUESTIONS = 8;
/** Maximum ids closed in one request. */
export const MAX_IDS = 8;
/** Maximum question text length for both ask and Report. */
export const QUESTION_MAX = 2000;

/** Older choices imply their kind by carrying options. */
export const questionKind = (question: InterviewQuestion): "choice" | "text" => question.kind ?? (question.options === undefined ? "text" : "choice");

// Main advances once per question. A Ticket advances once per Report, with a suffix for each additional question.
type Origin = { kind: "main" } | { kind: "ticket"; ticketId: string; blocked: boolean; index: number };

/** Build one record from a checked Interview question or a plain Report prompt. */
export function questionRecord(origin: Origin, seq: number, askedAt: number, question: InterviewQuestion | string): QuestionState {
  const id = origin.kind === "main" ? `m${seq}` : origin.index === 0 ? `q${seq}` : `q${seq}.${origin.index + 1}`;
  const blocked = origin.kind === "ticket" && origin.blocked;
  if (typeof question === "string") return { id, seq, askedAt, text: question, blocking: blocked, number: 1 };
  const kind = questionKind(question);
  return {
    id, seq, askedAt, text: question.text.trim(), blocking: blocked || question.blocking === true, kind,
    ...(kind === "choice" ? { options: question.options?.map(({ preview: _preview, ...choice }) => choice) ?? [] } : {}),
    ...(question.input === undefined ? {} : { input: question.input }),
    ...(origin.kind === "ticket" ? { interviewId: `interview:${origin.ticketId}:${seq}` } : {}),
    ...(kind === "text" && question.number !== undefined ? { number: question.number } : {}),
  };
}

/** Move an open record to history once, preserving the answering trigger for the ledger. */
export function closeQuestion(state: AttentionState, id: string, by: ClosedQuestion["by"], at: number, byTriggerRef?: string) {
  const index = state.open.findIndex((item) => item.id === id);
  const item = state.open[index];
  if (item === undefined) return undefined;
  state.open.splice(index, 1);
  const closed: ClosedQuestion = { id, text: item.text, at, by, ...(byTriggerRef === undefined ? {} : { byTriggerRef, question: item }) };
  state.closed.push(closed);
  return { item, closed };
}

/** Both owners close the validated batch inside the transaction that admits its answer. */
export function answerQuestions(state: AttentionState, ids: readonly string[], at: number, triggerRef?: string) {
  state.closed ??= [];
  return ids.flatMap(id => closeQuestion(state, id, "answer", at, triggerRef) ?? []);
}

/** Undo only the closes owned by this undelivered message. Preserve the original form and numbering. */
export function restoreAnswers(state: AttentionState, ids: readonly string[], ref: string): QuestionState[] {
  const restored: QuestionState[] = [];
  state.closed = state.closed.filter(close => {
    if (close.by !== "answer" || close.byTriggerRef !== ref || !close.question || !ids.includes(close.id)) return true;
    restored.push(close.question);
    return false;
  });
  state.open.push(...restored);
  state.open.sort((a, b) => bySequence(a, b) || a.id.localeCompare(b.id, "en", { numeric: true }));
  return restored;
}

// The stored array preserves order within an Interview. A later surface can change reportSeq but never the birth sequence.
const bySequence = (a: QuestionState, b: QuestionState) => a.seq - b.seq;

function recordOf({ id, text, blocking, askedAt, options, kind, surfaceSeq, seq }: QuestionState, owner: WaitingSource["kind"]) {
  const fields = { id, text, blocking, askedAt };
  if (owner === "main") return {
    ...fields,
    ...(kind === undefined ? {} : { kind }),
    ...(options === undefined ? {} : { options }),
  };
  return {
    ...fields, reportSeq: surfaceSeq ?? seq,
    ...(options === undefined ? {} : { options: options.map(({ number: _number, ...option }) => option) }),
  };
}

/** A period without attention state predates questions or has never asked one. */
export const openQuestions = (state: TicketStateValue | null | undefined): QuestionState[] => state?.attention?.open ?? [];

/** Project Ticket questions with their answer surface and context in original order. */
export function questionViews(state: TicketStateValue | null | undefined): QuestionView[] {
  return [...openQuestions(state)].sort(bySequence).map((item) => ({ ...recordOf(item, "ticket"), ...questionContextFields(item.context) }));
}

/** Only open records participate. Read each owner in place without materializing unrelated Ticket history. */
export async function waitingQuestions(rt: ReadRuntime): Promise<WaitingQuestion[]> {
  const list: { item: QuestionState; source: WaitingSource }[] = [];
  const main = await rt.harness.snapshot(MainQuestionsDoc, CTX);
  for (const item of main?.open ?? []) list.push({ item, source: { kind: "main" } });
  for (const { record } of await allTicketsRead(rt.harness)) {
    if (isEnded(record)) continue;
    const state = await rt.harness.snapshot(TicketStateDoc, record.id, CTX);
    const open = openQuestions(state);
    if (state?.result || !open.length) continue;
    const input = inputOf(record);
    const doc = await rt.harness.snapshot(TicketRecordDoc, input.ticketId, CTX);
    const source = { kind: "ticket", ...ticketIdentity(input, doc?.number) } as const;
    for (const item of open) list.push({ item, source });
  }
  list.sort((a, b) => a.item.askedAt - b.item.askedAt || bySequence(a.item, b.item));
  return list.map(({ item, source }) => ({ ...recordOf(item, source.kind), source }));
}
