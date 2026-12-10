// The completion continuation of a judged Ready (P2b): the stored report, the durable request and the card decide the
// period's result and its relay. It runs in the Report's own call and, after a crash between the request and the verdict,
// in the boot reconcile; the result commit is guarded by the attempt's sequence and `state.result === null`, so it records
// exactly once. The ending attention effects land only in that commit: a rejected attempt never closes the period's open
// questions.

import type { JsonObject, TaskId, Tx } from "@earendil-works/pi-durable";
import type { Report, ReportState } from "@pivot/extension-api";
import type { PlanCriterion, PlanCriterionResult, PlanJudgement, ReportResult } from "./api.ts";
import { applyReport, statusOf, type ReportEffect } from "./attention.ts";
import { CTX } from "./ctx.ts";
import { TicketRecordDoc, TicketStateDoc, TicketThreadsDoc, type StoredReport, type TicketStateValue } from "./docs.ts";
import { answerHow, NOTE_MARK, titleOf } from "./messages.ts";
import type { Runtime } from "./runtime-context.ts";
import { settleKeyOf, TicketSettled } from "./settle-signal.ts";
import { displayIdOf, slugOfTicket } from "./slug.ts";
import { checkpointOf, findTicketIn, inputOf, isEnded, type TicketRecord } from "./ticket-lookup.ts";
import { verdictOf } from "./plan-check-evaluate.ts";

// A Report as the core takes it. The stored form (`StoredReport`) is this plus what the core adds; the completion
// reconstructs it from storage so a recovery in another process has the same input as the call that carried it.
export type Attempt = Report & { readonly heartbeat?: boolean; readonly note?: boolean };

// The Report as stored, rebuilt as the Report the reducer and the relay take.
export function attemptOf(ticketId: string, stored: StoredReport): Attempt {
  return {
    ticketId,
    state: stored.state as ReportState,
    text: stored.text,
    ...(stored.evidence === null ? {} : { evidence: stored.evidence }),
    ...(stored.question === undefined || stored.question === null ? {} : { question: stored.question }),
    ...(stored.blocking === undefined ? {} : { blocking: stored.blocking }),
    ...(stored.withdraw === undefined ? {} : { withdraw: stored.withdraw }),
    ...(stored.parts === undefined ? {} : { parts: stored.parts as unknown as Report["parts"] }),
    ...(stored.picture === undefined ? {} : { picture: stored.picture as unknown as Report["picture"] }),
    ...(stored.interview === undefined ? {} : { interview: stored.interview as unknown as Report["interview"] }),
    ...(stored.heartbeat === true ? { heartbeat: true } : {}),
    ...(stored.note === true ? { note: true } : {}),
  };
}

/**
 * The judged Ready's decision: an unmet required criterion returns its reasons (and, past the Assignment's
 * `planRetryLimit`, opens the Inbox question); otherwise the period's result is recorded with its `unchecked` criteria
 * and the completion relayed. The result commit requires this exact attempt (its sequence) and no recorded result, so a
 * retried call or the boot reconcile records it once.
 */
export async function finishAttempt(rt: Runtime, ticketId: string, assignment: number): Promise<ReportResult> {
  const record = await rt.harness.snapshot(TicketRecordDoc, ticketId, CTX);
  const request = record?.planJudgements?.[String(assignment)];
  // Only a settled verdict decides; a request still running is finished by its own runner and this continuation is the
  // reconcile's next pass (or the same call's, after the processor returned).
  if (request === undefined || (request.status !== "done" && request.status !== "interrupted") || request.seq === undefined) {
    return { result: "ignored", stage: "open" };
  }
  const state = record === undefined ? undefined : await rt.harness.snapshot(TicketStateDoc, request.taskId as TaskId, CTX);
  const stored = state?.latestReport;
  // A newer Ready replaced this attempt while it was judged: its own request decides that period.
  if (stored === undefined || stored === null || stored.seq === undefined || stored.seq !== request.seq) return { result: "ignored", stage: "open" };
  if (state !== undefined && state.result !== null) return { result: "ignored", stage: "open" };
  const attempt = attemptOf(ticketId, stored);
  const results = request.results ?? {};
  const { unmet, unchecked } = verdictOf(request.criteria, results);
  // The gate is required by default: a card exists to be satisfied, and only an instance that explicitly records instead
  // (`planGate: "off"`) completes with the failure carried as `unverified`.
  const gate = rt.options.planGate ?? "required";
  if (unmet.length > 0 && gate === "required") {
    // A rejection already applied to this attempt is reported as it stands: a reopen reschedules the same settled verdict,
    // and must not consume another return or open the Inbox question again.
    return state?.lastRejectedSeq === request.seq ? rejectedOf(request, results, state.attention) : await returnUnmet(rt, ticketId, request, unmet, results);
  }
  // A required owner criterion with no person's judgement yet holds the completion: the period stays open, the Ticket
  // waits in attention, and the ready Report is not recorded until the person confirms or rejects it on the card.
  const awaiting = request.criteria.filter((criterion) => criterion.kind === "owner" && criterion.required !== false && (results[criterion.id]?.status ?? "pending") === "pending");
  if (gate === "required" && awaiting.length > 0) return await holdForOwner(rt, ticketId, request, awaiting, stored);
  const unverified = unmet.map((criterion) => ({ id: criterion.id, text: criterion.statement, ...(results[criterion.id]?.detail === undefined ? {} : { detail: results[criterion.id]?.detail }) }));
  const settled = await rt.harness.commit(async (tx) => {
    const found = await findTicketIn(tx, ticketId);
    if (!found || isEnded(found) || checkpointOf(found)?.phase !== "settle") return undefined;
    const state = await tx.doc(TicketStateDoc, found.id as TaskId);
    // The same stop invariant the Report's own commit holds: a Stop decided while the checks ran wins, and nothing reaches
    // the Main Session for this period.
    if (state.stopping === true || state.result !== null) return undefined;
    const current = state.latestReport;
    if (current?.seq === undefined || current.seq !== request.seq) return undefined;
    const now = rt.now();
    // The ending Report's own effects (closing the period's questions, withdrawing the listed ones) land only here, with
    // the accepted completion; the attempt's commit left them for this decision.
    const effect = applyReport(state, attempt, request.seq, now);
    const evidence = stored.evidence;
    state.result = { state: "ready", text: stored.text, evidence, at: now, seq: request.seq, ...(unchecked.length === 0 ? {} : { unchecked }), ...(unverified.length === 0 ? {} : { unverified }) };
    const { replyThreads, threadsLine } = await relayThreads(tx, attempt, state, found);
    await rt.root.admit(tx, {
      type: "input",
      content: relayContent(rt, found, state, attempt, evidence, [], threadsLine, unverified),
      requestId: `report:${ticketId}:${request.seq}`,
      whenBusy: "followUp", onAbort: "keep",
      entry: {
        kind: "pivot.report",
        data: reportEntryData(
          attempt,
          { evidence, picture: stored.picture, surface: stored.surface, interviewSurface: stored.interviewSurface, seq: request.seq, startThread: inputOf(found).startThread, replyThreads, at: now },
          effect,
          state,
        ),
      },
    });
    return found.id as number;
  }, CTX);
  if (settled === undefined) return { result: "ignored", stage: "open" };
  await rt.failpoint("report.after-commit");
  await rt.harness.signal(settled as TaskId, TicketSettled, settleKeyOf(settled), {}, CTX);
  return { result: "accepted", stage: "completed" };
}

// The question one owner criterion asks: `<assignment>-<criterion>` under `qo`, so a reopen finds it and a person's
// decision closes exactly this one.
export function ownerQuestionId(assignment: number, criterionId: string): string {
  return `qo${assignment}-${criterionId}`;
}

// A Ready held for its owner: no result is recorded, the held request records the criterion ids (the console's plan read
// and a reopen find the hold), and each criterion opens one non-blocking question carrying the evidence a person judges
// it by — the criterion's own, and the Executor's report evidence. A question already open or answered is not asked
// twice.
async function holdForOwner(rt: Runtime, ticketId: string, request: PlanJudgement, awaiting: readonly PlanCriterion[], stored: StoredReport): Promise<ReportResult> {
  const evidence = stored.evidence ?? "";
  const declared = awaiting.map((criterion) => ({
    id: criterion.id,
    text: criterion.statement,
    evidence: ownerEvidenceOf(criterion, evidence),
  }));
  const held = await rt.harness.commit(async (tx) => {
    const record = await findTicketIn(tx, ticketId);
    if (!record || isEnded(record) || checkpointOf(record)?.phase !== "settle") return undefined;
    const state = await tx.doc(TicketStateDoc, record.id as TaskId);
    if (state.stopping === true || state.result !== null) return undefined;
    const current = state.latestReport;
    if (request.seq === undefined || current?.seq !== request.seq) return undefined;
    const recordDoc = await tx.doc(TicketRecordDoc, ticketId, null);
    const judgement = recordDoc.planJudgements?.[String(request.assignment)];
    if (judgement !== undefined) recordDoc.planJudgements = { ...recordDoc.planJudgements, [String(request.assignment)]: { ...judgement, ownerHold: declared.map((item) => item.id) } };
    // The one active hold: this attempt's identity. An older hold (a superseded attempt) is replaced, so a decision can
    // only ever name the Report the person is looking at.
    recordDoc.planHold = { assignment: request.assignment, rev: request.rev, seq: request.seq ?? 0, criteria: declared.map((item) => item.id), at: rt.now() };
    const attention = state.attention ?? { open: [], closed: [] };
    const now = rt.now();
    for (const item of declared) {
      const id = ownerQuestionId(request.assignment, item.id);
      if (attention.open.some((question) => question.id === id) || attention.closed.some((question) => question.id === id)) continue;
      attention.open.push({ id, text: `C${item.id} 확인 필요: ${item.text} — ${item.evidence}`, blocking: false, seq: request.seq, askedAt: now });
    }
    state.attention = { open: [...attention.open], closed: [...attention.closed] };
    return true;
  }, CTX);
  if (held === undefined) return { result: "ignored", stage: "open" };
  return { result: "held", stage: "open", awaiting: declared };
}

/** What a person judges an owner criterion by: the card's own evidence, then the Executor's report evidence. */
export function ownerEvidenceOf(criterion: PlanCriterion, reportEvidence: string): string {
  const own = "evidence" in criterion.check && typeof criterion.check.evidence === "string" ? criterion.check.evidence : "";
  const parts = [own === "" ? "" : `기준 evidence: ${own}`, `Executor 근거: ${reportEvidence === "" ? "없음" : reportEvidence}`];
  return parts.filter((part) => part !== "").join("; ");
}

// The rejection as this attempt already stands: the failed criteria with their reasons, and whether the attempt opened
// the Inbox question (`q<seq>`, open or answered) or merely returned.
function rejectedOf(request: PlanJudgement, results: Readonly<Record<string, PlanCriterionResult>>, attention: TicketStateValue["attention"]): Extract<ReportResult, { result: "rejected" }> {
  const declared = request.criteria.map((criterion) => ({ id: criterion.id, text: criterion.statement, detail: results[criterion.id]?.detail ?? "unmet" })).filter((item) => results[item.id]?.status === "unmet");
  const id = request.seq === undefined ? undefined : `q${request.seq}`;
  const escalated = id !== undefined && ((attention?.open ?? []).some((item) => item.id === id) || (attention?.closed ?? []).some((item) => item.id === id));
  return { result: "rejected", stage: "open", unmet: declared, retry: escalated ? "escalated" : "returned", ...(escalated && id !== undefined ? { question: id } : {}) };
}

// A Ready the card's required criteria stopped: the period stays open. Within the Assignment's `planRetryLimit` the
// reasons go back to the Executor; past it they open a blocking question (the Inbox) and the counter starts over. The
// attempt is marked rejected so the same summary may be reported again after the work changes, and none of the period's
// open questions are touched.
async function returnUnmet(rt: Runtime, ticketId: string, request: PlanJudgement, unmet: readonly PlanCriterion[], results: Readonly<Record<string, PlanCriterionResult>>): Promise<ReportResult> {
  const limit = rt.options.planRetryLimit ?? 2;
  const declared = unmet.map((criterion) => ({ id: criterion.id, text: criterion.statement, detail: results[criterion.id]?.detail ?? "unmet" }));
  const outcome = await rt.harness.commit(async (tx) => {
    const record = await findTicketIn(tx, ticketId);
    if (!record || isEnded(record) || checkpointOf(record)?.phase !== "settle") return undefined;
    const state = await tx.doc(TicketStateDoc, record.id as TaskId);
    // A Stop decided while the checks ran wins here too, and a rejection this attempt already has is not applied twice.
    if (state.stopping === true || state.result !== null) return undefined;
    const current = state.latestReport;
    if (request.seq === undefined || current?.seq !== request.seq) return undefined;
    if (state.lastRejectedSeq === request.seq) {
      const prior = rejectedOf(request, results, state.attention);
      return { retry: prior.retry, ...(prior.question === undefined ? {} : { question: prior.question }) };
    }
    state.lastRejectedSeq = request.seq;
    const returns = (state.criteriaReturns ?? 0) + 1;
    if (returns <= limit) {
      state.criteriaReturns = returns;
      return { retry: "returned" as const };
    }
    state.criteriaReturns = 0;
    const seq = request.seq;
    const id = `q${seq}`;
    const text = `The plan's required checks failed again, after the return to the Executor: ${declared.map((item) => `${item.id} (${item.text}): ${item.detail}`).join("; ")}. A person decides what to do next.`;
    state.attention = { open: [...(state.attention?.open ?? []), { id, text, blocking: true, seq, askedAt: rt.now() }], closed: [...(state.attention?.closed ?? [])] };
    return { retry: "escalated" as const, question: id };
  }, CTX);
  if (outcome === undefined) return { result: "ignored", stage: "open" };
  return { result: "rejected", stage: "open", unmet: declared, retry: outcome.retry, ...(outcome.question === undefined ? {} : { question: outcome.question }) };
}

// The threads a relay names: the Start Thread, the attached ones, and the one the person last wrote in (a progress Report
// names none: it belongs to the Start Thread).
export async function relayThreads(tx: Tx, attempt: Attempt, state: TicketStateValue, record: TicketRecord): Promise<{ replyThreads: string[]; threadsLine: string }> {
  const startThread = inputOf(record).startThread;
  const threads = (await tx.doc(TicketThreadsDoc, attempt.ticketId, null)).threads;
  const attached = threads.filter((thread) => thread.kind === "attached").map((thread) => thread.threadKey);
  const latestMessage = latestMessageOf(attempt.state, state.deliveries?.at(-1)?.threadKey ?? inputOf(record).resume?.threadKey);
  const replyThreads = [startThread, ...attached, ...(latestMessage === undefined ? [] : [latestMessage])];
  const threadsLine = [
    `threads: start ${startThread}`,
    ...(attached.length > 0 ? [`attached ${attached.join(", ")}`] : []),
    ...(latestMessage === undefined ? [] : [`latest message from ${latestMessage}`]),
  ].join("; ");
  return { replyThreads, threadsLine };
}

// The content Main reads for an accepted Report. `status` is read at relay time: a completion relayed after its judgement
// already holds its result.
export function relayContent(
  rt: Runtime,
  record: TicketRecord,
  state: TicketStateValue,
  attempt: Attempt,
  evidence: string | null,
  questionLines: readonly string[],
  threadsLine: string,
  unverified: readonly { readonly id: string; readonly detail?: string }[] = [],
): string {
  return [
    `[report ticket ${displayIdOf(attempt.ticketId, slugOfTicket(inputOf(record)))}] state: ${attempt.state}${attempt.note === true ? NOTE_MARK : ""}; ${answerHow(inputOf(record).startThread, rt.channel(inputOf(record).source.entry) !== undefined)}`,
    attempt.text,
    ...(evidence === null ? [] : [`evidence: ${evidence}`]),
    ...questionLines,
    ...(unverified.length === 0 ? [] : [`unverified (failed criteria: ${unverified.map((item) => `${item.id}${item.detail === undefined ? "" : ` — ${item.detail}`}`).join("; ")})`]),
    `status: ${statusOf(undefined, state)}`,
    `title: ${titleOf(inputOf(record).brief)}`,
    threadsLine,
  ].join("\n");
}

// The Ticket's live state document is task-scoped and goes when the period ends; this entry is kept for ever, so it
// carries what a later reader needs to tell how long a Ticket waited on a person: when the Report was accepted (the
// entry's own timestamp is when Main's queue placed it, later while Main is busy), the question asked, whether it
// blocks, which questions it opened, escalated or withdrew, and which stay open after it.
export function reportEntryData(
  attempt: Attempt,
  fields: {
    readonly evidence: string | null;
    readonly picture: JsonObject | undefined;
    readonly surface: JsonObject | undefined;
    readonly interviewSurface: JsonObject | undefined;
    readonly seq: number;
    readonly startThread: string;
    readonly replyThreads: string[];
    readonly at: number;
  },
  effect: ReportEffect,
  state: { readonly attention: TicketStateValue["attention"] },
) {
  return {
    ticketId: attempt.ticketId,
    state: attempt.state,
    text: attempt.text,
    evidence: fields.evidence,
    seq: fields.seq,
    startThread: fields.startThread,
    replyThreads: fields.replyThreads,
    at: fields.at,
    ...(fields.surface === undefined ? {} : { surface: fields.surface }),
    ...(fields.interviewSurface === undefined ? {} : { interview: fields.interviewSurface }),
    ...(fields.picture === undefined ? {} : { picture: fields.picture }),
    question: attempt.question?.trim() ?? null,
    blocking: attempt.blocking === true,
    ...(effect.opened === undefined ? {} : { opened: effect.opened.id }),
    ...(effect.openedQuestions.length < 2 ? {} : { openedQuestions: effect.openedQuestions.map((item) => item.id) }),
    ...(effect.escalated.length === 0 ? {} : { escalated: [...effect.escalated] }),
    ...(effect.withdrawn.length === 0 ? {} : { withdrawn: effect.withdrawn.map((item) => item.id) }),
    open: (state.attention?.open ?? []).map((item) => ({ id: item.id, blocking: item.blocking })),
    ...(attempt.heartbeat === true ? { heartbeat: true } : {}),
    ...(attempt.note === true ? { note: true } : {}),
  };
}

// A progress Report (a heartbeat or a note) belongs in the Ticket's own threads: naming where the person last wrote sent
// heartbeats to that thread, which can be the channel the request came from. Only a Report that answers names it.
function latestMessageOf(state: string, thread: string | undefined): string | undefined {
  return state === "progress" ? undefined : thread;
}
