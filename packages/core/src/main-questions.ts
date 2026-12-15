// #306: Main's questions to the person are records with ids, not prose. One Main tool opens one or more of them at once
// (each a record of its own), a person's answer that names an id closes exactly that one, Main can withdraw one it no
// longer needs, and one list says what is waiting on the person — Main's questions and the Tickets' open ones together.
//
// The records live in the session document `MainQuestionsDoc` (docs.ts) with the same shape a Ticket's open question has
// (attention.ts), so a reader that knows one model knows both. Each ask and close also appends a display-only entry to
// Main's conversation, which is how the Console draws the list without a route of its own: the entries outlive a
// compaction or `/clear`, and nothing about the record depends on the model's context.
//
// A Durable transaction reads every table before its first write and admits a submission before any write, so a caller
// that also admits one (`receive`) picks what it closes here first, admits, and only then closes.

import type { InterviewInput, InterviewOption, InterviewQuestion } from "@pivot/extension-api";
import type { JsonObject, Tx } from "@earendil-works/pi-durable";
import { MAX_IDS, MAX_OPEN_QUESTIONS } from "./attention.ts";
import type { QuestionView, WaitingQuestion } from "./api.ts";
import { CTX } from "./ctx.ts";
import { DecisionsDoc, MainQuestionsDoc, type ClosedQuestion, type DecisionsState, type MainQuestionsState, type QuestionState } from "./docs.ts";
import { updateDecisionsForClosedQuestions } from "./decisions.ts";
import { CoreError } from "./errors.ts";
import { checkInterviewInput } from "./interview-surface.ts";
import type { ReadRuntime, Runtime } from "./runtime-context.ts";
import { allTicketsRead, isEnded, type TicketPair } from "./ticket-lookup.ts";
import { ticketView } from "./ticket-view.ts";

const invalid = (message: string): CoreError => new CoreError("invalid_input", `ask: ${message}`);

/** Main's question ids: `m1`, `m2`, `m3` — one count for every record Main ever opened. */
export const MAIN_QUESTION_ID = /^m\d+$/;
// An id a person's message names. A word boundary in front keeps a longer word that ends in these letters (`form3`) out;
// the caller only takes ids that are open now, so prose that happens to say `m3` about something else closes nothing
// that is not waiting.
const NAMED_ID = /\bm\d+\b/g;

const kindOf = (question: InterviewQuestion): "choice" | "text" => question.kind ?? (question.options === undefined ? "text" : "choice");

/** One Main question as the Console reads it from the entry the core wrote for it. */
export type MainQuestionEntry = {
  readonly event: "asked" | "closed";
  readonly id: string;
  readonly text?: string;
  readonly kind?: "choice" | "text";
  readonly options?: readonly Omit<InterviewOption, "preview">[];
  readonly input?: "short" | "long" | "number" | "date";
  readonly blocking?: boolean;
  readonly askedAt?: number;
  readonly at?: number;
  readonly by?: "answer" | "withdrawn";
};

const entryOf = (item: QuestionState): MainQuestionEntry => ({
  event: "asked",
  id: item.id,
  text: item.text,
  ...(item.kind === undefined ? {} : { kind: item.kind }),
  ...(item.options === undefined ? {} : { options: item.options }),
  ...(item.input === undefined ? {} : { input: item.input }),
  blocking: item.blocking,
  askedAt: item.askedAt,
});

const closedEntryOf = (closed: ClosedQuestion): MainQuestionEntry => ({ event: "closed", id: closed.id, at: closed.at, by: closed.by });

// The display-only entry a reader of Main's conversation sees: no model message, so Main's context holds the tool call
// and its result and not a second copy of the question. Appended to Main's own conversation, where the Console's follow
// stream and history both read it.
function appendEntry(tx: Tx, rt: Runtime, entry: MainQuestionEntry) {
  return tx.appendEntry(rt.root.id, { kind: "pivot.question", data: JSON.parse(JSON.stringify(entry)) as JsonObject });
}

/** A stored `pivot.question` entry's payload, if it still reads as one; a record another version wrote draws nothing. */
export function questionEntryOf(value: unknown): MainQuestionEntry | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const data = value as Record<string, unknown>;
  const { event, id } = data;
  if ((event !== "asked" && event !== "closed") || typeof id !== "string" || id === "") return undefined;
  return data as unknown as MainQuestionEntry;
}

const openQuestionsOf = (doc: { readonly open: readonly QuestionState[] }): QuestionState[] => doc.open.map((item) => ({ ...item }));

/** Main's open questions, oldest first; `[]` when it asks none. Reads only: nothing is created. */
export async function openMainQuestions(rt: ReadRuntime): Promise<QuestionState[]> {
  const stored = await rt.harness.snapshot(MainQuestionsDoc, CTX);
  return stored === undefined ? [] : openQuestionsOf(stored);
}

/** What one ask call did: the records it opened (or had already opened, on a replay) and their ids. */
export interface AskOutcome {
  readonly asked: readonly QuestionState[];
  readonly ids: readonly string[];
  // The call already asked these (a replayed tool call): nothing new was recorded and no second entry written.
  readonly replayed: boolean;
}

/**
 * Opens one record per question of one batch (#162's shape, the one an Interview uses: text with options, at most one
 * recommended). Asking three at once yields three records with distinct ids. Throws `invalid_input` before it writes
 * anything: the batch is validated whole, by the same rules an Interview is, and the open cap holds for the whole set.
 * `key` names the tool call (`<taskId>:<callId>`), so a replay of it opens nothing twice.
 */
export async function askMainQuestions(rt: Runtime, input: Omit<InterviewInput, "title">, key: string): Promise<AskOutcome> {
  const interview = checkInterviewInput(input);
  const now = rt.now();
  return rt.harness.commit(async (tx): Promise<AskOutcome> => {
    const doc = await tx.doc(MainQuestionsDoc);
    const done = doc.done?.[key];
    if (done !== undefined) {
      // A copy of each record still open, never the document's own: the caller reads the result once the commit settled.
      return { asked: done.flatMap((id) => {
        const item = doc.open.find((open) => open.id === id);
        return item === undefined ? [] : [{ ...item }];
      }), ids: [...done], replayed: true };
    }
    if (doc.open.length + interview.questions.length > MAX_OPEN_QUESTIONS) {
      throw invalid(`at most ${MAX_OPEN_QUESTIONS} questions may be open at once and ${doc.open.length} already are; withdraw some first`);
    }
    const asked = interview.questions.map((question, index): QuestionState => {
      const kind = kindOf(question);
      return {
        id: `m${doc.seq + index + 1}`,
        text: question.text,
        blocking: question.blocking === true,
        seq: doc.seq + index + 1,
        askedAt: now,
        kind,
        ...(kind === "choice" ? { options: question.options?.map(({ preview: _preview, ...choice }) => choice) ?? [] } : {}),
        ...(question.input === undefined ? {} : { input: question.input }),
      };
    });
    // Every read is done; from here on the commit only writes.
    for (const item of asked) await appendEntry(tx, rt, entryOf(item));
    doc.seq += asked.length;
    doc.open.push(...asked);
    doc.done = { ...(doc.done ?? {}), [key]: asked.map((item) => item.id) };
    return { asked, ids: asked.map((item) => item.id), replayed: false };
  }, CTX);
}

/** The open records `ids` names, and the ones that are not open now. Reads the document as it stands; closes nothing. */
export function pickOpenQuestions(doc: MainQuestionsState, ids: readonly string[]): { picked: QuestionState[]; missing: string[] } {
  const picked: QuestionState[] = [];
  const missing: string[] = [];
  for (const id of [...new Set(ids)]) {
    const item = doc.open.find((open) => open.id === id);
    if (item === undefined) missing.push(id);
    // A copy, not the document's own record: a caller reads the result after the commit that wrote it has settled.
    else picked.push({ ...item });
  }
  return { picked, missing };
}

/**
 * Closes the picked records in `doc` and appends one entry per close. Writes only: a caller that also admits a
 * submission (`receive`) admits it first, and picks what it closes before that.
 */
export async function closePickedQuestions(
  tx: Tx,
  rt: Runtime,
  doc: MainQuestionsState,
  picked: readonly QuestionState[],
  by: "answer" | "withdrawn",
  at: number,
  options: { readonly decisions?: DecisionsState; readonly triggerRef?: string } = {},
): Promise<void> {
  for (const item of picked) {
    const index = doc.open.findIndex((open) => open.id === item.id);
    if (index < 0) continue;
    doc.open.splice(index, 1);
    const record: ClosedQuestion = { id: item.id, text: item.text, at, by, ...(options.triggerRef === undefined ? {} : { byTriggerRef: options.triggerRef }) };
    doc.closed.push(record);
    await appendEntry(tx, rt, closedEntryOf(record));
  }
  // The questions are closed before their unchanged pending decisions move to answered/withdrawn: an answer is never an
  // approval, and the ledger keeps the state transition its own record.
  await updateDecisionsForClosedQuestions(tx, rt, options.decisions, picked.map((item) => item.id), by, at, options.triggerRef);
}

/**
 * Closes the named open records and says what did the closing: an answer a person gave (`answer`), or a question Main no
 * longer needs (`withdrawn`). Ids that are not open now are skipped and reported, so a repeated close changes nothing.
 * Throws `invalid_input` on a malformed id list before it writes anything.
 */
export async function closeMainQuestions(rt: Runtime, ids: readonly string[], by: "answer" | "withdrawn"): Promise<{ closed: QuestionState[]; missing: string[] }> {
  if (ids.length === 0 || ids.length > MAX_IDS) throw invalid(`give 1 to ${MAX_IDS} question ids`);
  if (ids.some((id) => typeof id !== "string" || id.trim() === "")) throw invalid("every question id must be a non-empty string");
  const now = rt.now();
  return rt.harness.commit(async (tx) => {
    const doc = await tx.doc(MainQuestionsDoc);
    const decisions = await tx.doc(DecisionsDoc);
    const { picked, missing } = pickOpenQuestions(doc, ids);
    await closePickedQuestions(tx, rt, doc, picked, by, now, { decisions });
    return { closed: picked, missing };
  }, CTX);
}

/**
 * The ids a person's message names among the open questions, in the order they appear, each once. Only ids that are open
 * now count: an id already closed is history, not an answer.
 */
export function namedQuestionIds(text: string, open: readonly { readonly id: string }[]): string[] {
  if (open.length === 0) return [];
  const known = new Set(open.map((item) => item.id));
  const found: string[] = [];
  for (const match of text.matchAll(NAMED_ID)) {
    const id = match[0];
    if (known.has(id) && !found.includes(id)) found.push(id);
  }
  return found;
}

/** One question waiting on the person, whoever asked it. */
export type { WaitingQuestion, WaitingSource } from "./api.ts";

const optionViews = (options: readonly Omit<InterviewOption, "preview">[] | undefined) => (options === undefined ? {} : { options });

function fromTicket(ticketId: string, displayId: string, title: string, question: QuestionView): WaitingQuestion {
  return {
    id: question.id,
    source: { kind: "ticket", ticketId, displayId, title },
    text: question.text,
    blocking: question.blocking,
    askedAt: question.askedAt,
    ...(question.options === undefined ? {} : { options: question.options }),
    ...(question.reportSeq === undefined ? {} : { reportSeq: question.reportSeq }),
  };
}

/**
 * Every question waiting on the person, Main's and the Tickets' together, oldest first: what the person has not
 * answered yet, whoever asked it. An ended Ticket waits on nobody, so its questions are left out. Reads only.
 */
export async function waitingQuestions(rt: ReadRuntime): Promise<WaitingQuestion[]> {
  const list: WaitingQuestion[] = [];
  for (const item of await openMainQuestions(rt)) {
    list.push({
      id: item.id,
      source: { kind: "main" },
      text: item.text,
      blocking: item.blocking,
      askedAt: item.askedAt,
      ...(item.kind === undefined ? {} : { kind: item.kind }),
      ...optionViews(item.options),
    });
  }
  const pairs: TicketPair[] = await allTicketsRead(rt.harness);
  for (const pair of pairs) {
    if (isEnded(pair.record)) continue;
    const view = await ticketView(rt, pair.record, pair.generations);
    for (const question of view.questions) list.push(fromTicket(view.ticketId, view.displayId, view.title, question));
  }
  return list.sort((a, b) => a.askedAt - b.askedAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}
