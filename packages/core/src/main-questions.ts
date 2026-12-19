// The session owns Main questions through closure. Conversation entries mark their positions.
import type { InterviewInput, QuestionContext } from "@pivot/extension-api";
import type { QuestionRecord } from "./api.ts";
import { checkObservation } from "./completion.ts";
import { checkQuestionContext, questionContextFields } from "./question-context.ts";
import type { Tx } from "@earendil-works/pi-durable";
import { MAX_IDS, MAX_OPEN_QUESTIONS, answerQuestions, closeQuestion, questionRecord } from "./questions.ts";
import { CTX } from "./ctx.ts";
import { cardThreadsOf } from "./reply-threads.ts";
import { threadDocKeyOf } from "./ids.ts";
import { TriggerDoc, ThreadDoc, threadChannelOf, DecisionsDoc, MainQuestionsDoc, type DecisionsState, type MainQuestionsState, type QuestionState } from "./docs.ts";
import { grantSelection, updateDecisionsForClosedQuestions } from "./decisions.ts";
import { CoreError } from "./errors.ts";
import { checkInterviewInput } from "./interview-surface.ts";
import type { Runtime } from "./runtime-context.ts";

const invalid = (message: string): CoreError => new CoreError("invalid_input", `ask: ${message}`);

function appendEntry(tx: Tx, rt: Runtime, event: QuestionRecord["event"], ref: string) {
  return tx.appendEntry(rt.root.id, { kind: "pivot.question", data: { event, ref } });
}

/** Pre-reference entries carry their own fields, including options absent from old closed records. */
export function questionEntryOf(value: unknown, doc?: MainQuestionsState): QuestionRecord | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const { event, id, ref } = value as Record<string, unknown>;
  if (event !== "asked" && event !== "closed") return undefined;
  if (typeof ref !== "string") return typeof id === "string" && id ? value as QuestionRecord : undefined;
  const closed = doc?.closed.find(item => item.id === ref);
  if (event === "closed") return closed && { event, id: ref, at: closed.at, by: closed.by };
  const item = closed ?? doc?.open.find(item => item.id === ref);
  if (!item) return undefined;
  const { text, number, kind, options, input, blocking, askedAt } = item;
  return { event, id: ref, text, ...questionContextFields(item.context),
    ...(number === undefined ? {} : { number }), ...(kind && { kind }), ...(options && { options }), ...(input && { input }),
    ...(blocking === undefined ? {} : { blocking }), ...(askedAt === undefined ? {} : { askedAt }),
  };
}

/** Only the open rows of the current ask in its original messenger thread can be sent or answered. */
export function currentMainBatch(doc: MainQuestionsState, pv: number, thread: string | undefined) {
  if (!thread || doc.cardThread !== thread || pv !== doc.seq) return [];
  const batch = Object.values(doc.done ?? {}).find(ids => ids.at(-1) === `m${pv}`);
  return doc.open.filter(item => batch?.includes(item.id));
}

/** What one ask call did: the records it opened (or had already opened, on a replay) and their ids. */
export interface AskOutcome {
  readonly asked: readonly QuestionState[];
  readonly ids: readonly string[];
  // The call already asked these (a replayed tool call): nothing new was recorded and no second entry written.
  readonly replayed: boolean;
  readonly thread?: string | undefined;
}

/**
 * Opens one record per question of one batch (#162's shape, the one an Interview uses: text with options, at most one
 * recommended). Asking three at once yields three records with distinct ids. Throws `invalid_input` before it writes
 * anything: the batch is validated whole, by the same rules an Interview is, and the open cap holds for the whole set.
 * `key` names the tool call (`<taskId>:<callId>`), so a replay of it opens nothing twice.
 */
export async function askMainQuestions(rt: Runtime, input: Omit<InterviewInput, "title"> & { context?: QuestionContext }, key: string, destination?: string): Promise<AskOutcome> {
  const now = rt.now();
  return rt.harness.commit(async (tx): Promise<AskOutcome> => {
    const doc = await tx.doc(MainQuestionsDoc);
    const done = doc.done?.[key];
    if (done !== undefined) {
      // A copy of each record still open, never the document's own: the caller reads the result once the commit settled.
      return { asked: done.flatMap((id) => {
        const item = doc.open.find((open) => open.id === id);
        return item === undefined ? [] : [{ ...item }];
      }), ids: [...done], replayed: true, thread: done.at(-1) === `m${doc.seq}` ? doc.cardThread : undefined };
    }
    const { context } = input;
    if (!context) throw invalid('questions require context {version:"question/1", goal, progress, issue, evidence, recommendation}');
    const interview = checkInterviewInput({ questions: input.questions });
    checkQuestionContext({ interview, context }, "ask");
    checkObservation("context.evidence", context.evidence, "ask");
    if (doc.open.length + interview.questions.length > MAX_OPEN_QUESTIONS) {
      throw invalid(`at most ${MAX_OPEN_QUESTIONS} questions may be open at once and ${doc.open.length} already are; withdraw some first`);
    }
    const routes = await cardThreadsOf(tx, rt.root.id, undefined, true);
    if (destination !== undefined && !routes?.has(destination)) throw invalid("threadKey must belong to this run");
    if (destination === undefined && routes && routes.size > 1) throw invalid("choose the question's threadKey from this run");
    const target = destination ?? routes?.values().next().value;
    const channel = target && await tx.doc(ThreadDoc, threadDocKeyOf(target), null);
    const thread = channel && rt.channel(threadChannelOf(channel)) ? target : undefined;
    const asked = interview.questions.map((question, index) => ({ ...questionRecord({ kind: "main" }, doc.seq + index + 1, now, question), context }));
    // Every read is done; from here on the commit only writes.
    for (const item of asked) await appendEntry(tx, rt, "asked", item.id);
    if (thread) doc.cardThread = thread;
    else delete doc.cardThread;
    doc.seq += asked.length;
    doc.open.push(...asked);
    doc.done = { ...(doc.done ?? {}), [key]: asked.map((item) => item.id) };
    return { asked, ids: asked.map((item) => item.id), replayed: false, thread };
  }, CTX);
}

/** Close only placed answers. A queued relay can still be taken back, including during recovery. */
export async function settleDecisionReplies(rt: Runtime) {
  if (!(await rt.harness.snapshot(DecisionsDoc, CTX))?.replies?.length) return;
  await rt.harness.commit(async tx => {
    const decisions = await tx.doc(DecisionsDoc);
    const questions = await tx.doc(MainQuestionsDoc);
    const waiting = [];
    const delivered = [];
    for (const reply of decisions.replies ?? []) {
      const submission = await tx.submissionByRequest(rt.root.id, `relay:${reply.triggerKey}`);
      if (submission?.status === "queued") {
        waiting.push(reply);
        continue;
      }
      if (submission?.entry === undefined) continue;
      const doc = await tx.doc(TriggerDoc, reply.triggerKey, null);
      if (doc?.withdrawn || doc?.disposition?.kind !== "main-session" || doc.automatic || doc.author.id === "schedule" || typeof doc.raw.scheduleId === "string") continue;
      delivered.push({ reply, doc });
    }
    decisions.replies = waiting;
    for (const { reply, doc } of delivered) {
      const decision = "decisionId" in reply ? decisions.decisions.find(item => item.id === reply.decisionId) : undefined;
      if ("decisionId" in reply && (!decision?.grant || decision.state !== "pending")) continue;
      const questionId = "questionId" in reply ? reply.questionId : decision?.questionId;
      if (!questionId || !doc.mainQuestions?.answered.includes(questionId)) continue;
      const question = questions.open.find(item => item.id === questionId);
      if (!question) continue;
      const now = rt.now();
      const { triggerRef } = reply;
      await closePickedQuestions(tx, rt, questions, [question], "answer", now, { decisions, triggerRef });
      if (decision && "optionKey" in reply && reply.optionKey) {
        await grantSelection(tx, rt, decisions, questions, decision, { triggerRef, doc }, reply.optionKey, now);
      }
    }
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
 * Close each picked record once and append its transcript reference after all submission reads.
 */
async function closePickedQuestions(
  tx: Tx,
  rt: Runtime,
  doc: MainQuestionsState,
  picked: readonly QuestionState[],
  by: "answer" | "withdrawn",
  at: number,
  options: { readonly decisions?: DecisionsState; readonly triggerRef?: string } = {},
): Promise<void> {
  const ids = picked.map(item => item.id);
  const changes = by === "answer" ? answerQuestions(doc, ids, at, options.triggerRef) : ids.flatMap(id => closeQuestion(doc, id, by, at) ?? []);
  for (const { closed } of changes) await appendEntry(tx, rt, "closed", closed.id);
  // Record the close separately even when a delivered grant follows in this transaction.
  await updateDecisionsForClosedQuestions(tx, rt, options.decisions, ids, by, at, options.triggerRef);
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
