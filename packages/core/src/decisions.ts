// #693: Main's pending decisions and scoped approvals are durable records, not notes kept in conversation context. A
// pending request is never an approval: it records the source, scope and resulting action of a decision the person has
// not granted, links to the Main question (#306) that asks it, and becomes `answered` when that question closes. An
// explicit approval is a separate record whose source is a person's actual message (quote-checked, never an ambiguous
// reply, a schedule or a watchdog notice), whose scope is matched exactly when used, and which is marked used or
// revoked. Everything lives in `DecisionsDoc` and is copied to display-only `pivot.decision` entries, so a compaction,
// `/clear` or restart never removes the ledger.

import type { JsonObject, SubmissionId, Tx } from "@earendil-works/pi-durable";
import { DEFAULT_TIME_ZONE, formatTime } from "@pivot/extension-api";
import type {
  ApprovalView,
  DecisionLedger,
  DecisionRecord,
  DecisionScope,
  PendingDecisionView,
} from "./api.ts";
import { CTX } from "./ctx.ts";
import {
  DecisionsDoc,
  MainQuestionsDoc,
  TriggerDoc,
  type ApprovalRecord,
  type ClosedQuestion,
  type DecisionScopeState,
  type DecisionSourceState,
  type DecisionsState,
  type MainQuestionsState,
  type PendingDecisionRecord,
  type QuestionState,
  type TriggerState,
} from "./docs.ts";
import { CoreError } from "./errors.ts";
import { parseTriggerRefs, triggerKeyOf } from "./ids.ts";
import { resolveLegacyExtension } from "./migrate-identity.ts";
import type { ReadRuntime, Runtime } from "./runtime-context.ts";

const invalid = (message: string): CoreError => new CoreError("invalid_input", `decide: ${message}`);
const MAX_DECISIONS = 64;
const MAX_LINES = 32;
const QUESTION_ID = /^m\d+$/;
const DECISION_ID = /^d\d+$/;
const APPROVAL_ID = /^a\d+$/;

/** Scope/action text the tools return and the ledger prints. */
export function decisionScopeText(scope: { readonly kind: string; readonly target: string; readonly into?: string }): string {
  return `${scope.kind} ${scope.target}${scope.into === undefined ? "" : ` into ${scope.into}`}`;
}

/** The source a decision or approval came from, as Main's ledger and tools print it. */
export function decisionSourceText(source: DecisionSourceState): string {
  if (source.kind === "question") return `question ${source.questionId}`;
  if (source.kind === "message") return `message ${source.triggerRef}${source.threadKey === undefined ? "" : ` (thread ${source.threadKey})`}`;
  if (source.kind === "ticket") return `ticket ${source.ticketId}${source.reportSeq === undefined ? "" : ` report ${source.reportSeq}`}`;
  return "main";
}

const flat = (text: string): string => text.replace(/\s+/g, " ").trim();
const isoOf = (ms: number, timeZone: string): string => formatTime(ms, timeZone);
function ageOf(since: number, now: number): string {
  const seconds = Math.max(0, Math.floor((now - since) / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m`;
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}
const normalized = (text: string): string => flat(text).toLowerCase();

function copySource(source: DecisionSourceState): DecisionSourceState {
  return { ...source };
}

function copyScope(scope: DecisionScopeState): DecisionScopeState {
  return { ...scope };
}

function copyDecision(item: PendingDecisionRecord): PendingDecisionRecord {
  return { ...item, source: copySource(item.source), scope: copyScope(item.scope), ...(item.grant && { grant: [...item.grant] }) };
}

function copyApproval(item: ApprovalRecord): ApprovalRecord {
  return {
    ...item,
    source: copySource(item.source),
    scope: copyScope(item.scope),
    ...(item.uses === undefined ? {} : { uses: item.uses.map((use) => ({ ...use, scope: copyScope(use.scope) })) }),
  };
}

function pendingView(item: PendingDecisionRecord): PendingDecisionView {
  return copyDecision(item);
}

function approvalView(item: ApprovalRecord): ApprovalView {
  return copyApproval(item);
}

function checkText(value: unknown, field: string, max: number): string {
  if (typeof value !== "string") throw invalid(`${field} must be a string`);
  const trimmed = value.trim();
  if (trimmed === "") throw invalid(`${field} must be non-empty`);
  if (trimmed.length > max) throw invalid(`${field} is longer than ${max} characters`);
  return trimmed;
}

function checkScope(value: unknown): DecisionScopeState {
  if (typeof value !== "object" || value === null) throw invalid("scope must name an action kind and an exact target");
  const raw = value as Record<string, unknown>;
  const kind = checkText(raw.kind, "scope.kind", 80);
  const target = checkText(raw.target, "scope.target", 200);
  const into = raw.into === undefined ? undefined : checkText(raw.into, "scope.into", 80);
  return { kind, target, ...(into === undefined ? {} : { into }) };
}

function sameScope(a: DecisionScopeState, b: DecisionScopeState): boolean {
  return normalized(a.kind) === normalized(b.kind) && normalized(a.target) === normalized(b.target) && (a.into === undefined ? b.into === undefined : b.into !== undefined && normalized(a.into) === normalized(b.into));
}

/** Whether a stored scope covers an action being used, with `*` covering every target of the same kind/destination. */
export function scopeCovers(scope: DecisionScopeState, requested: DecisionScopeState): boolean {
  if (normalized(scope.kind) !== normalized(requested.kind)) return false;
  if (scope.target !== "*" && normalized(scope.target) !== normalized(requested.target)) return false;
  return scope.into === undefined ? requested.into === undefined : requested.into !== undefined && normalized(scope.into) === normalized(requested.into);
}

type ResolvedTrigger = { readonly triggerRef: string; readonly doc: TriggerState };
async function resolveTrigger(tx: Tx, rt: Runtime, ref: string): Promise<ResolvedTrigger | undefined> {
  const readings = parseTriggerRefs(ref, (name) => resolveLegacyExtension(name, rt.options.migrateIdentity ?? {}));
  for (const reading of readings) {
    const doc = await tx.doc(TriggerDoc, triggerKeyOf(reading.source, reading.triggerId), null);
    if (doc.received) return { triggerRef: ref.trim(), doc };
  }
  return undefined;
}

function findQuestion(doc: MainQuestionsState, id: string): { open?: QuestionState; closed?: ClosedQuestion } | undefined {
  const open = doc.open.find((item) => item.id === id);
  if (open !== undefined) return { open };
  const closed = doc.closed.find((item) => item.id === id);
  return closed === undefined ? undefined : { closed };
}

function closedByAnswer(doc: MainQuestionsState, id: string): boolean {
  return doc.closed.some((item) => item.id === id && item.by === "answer");
}

/**
 * Refuse an approval or denial whose source is not an explicit, unambiguous person's message for the question it links.
 * This is the guard behind "ambiguous replies and unrelated work never become approvals": an unbound message
 * while several questions were open, a message that did not answer this question, a schedule's fire and a Watchdog's
 * notice are all refused before any ledger write.
 */
function checkExplicitSource(trigger: TriggerState, triggerRef: string, quote: string, questions: MainQuestionsState, questionId: string | undefined): void {
  if (trigger.withdrawn) throw invalid(`the source ${triggerRef} was withdrawn`);
  if (trigger.automatic === true) throw invalid(`the source ${triggerRef} is an automatic notice, not a person's approval`);
  if (trigger.author.id === "schedule" || (typeof trigger.raw.scheduleId === "string")) throw invalid(`the source ${triggerRef} is a schedule fire, never an approval`);
  if (trigger.disposition?.kind !== "main-session") throw invalid(`the source ${triggerRef} was not delivered to Main as a person's message`);
  const quoted = normalized(quote);
  if (quoted === "" || !normalized(trigger.text).includes(quoted)) throw invalid(`quote does not appear in the source ${triggerRef}`);
  const info = trigger.mainQuestions;
  if (info?.ambiguous === true) {
    throw invalid(`the source ${triggerRef} is unbound or ambiguous and cannot be an approval`);
  }
  if (questionId === undefined) return;
  const question = findQuestion(questions, questionId);
  if (question === undefined) throw invalid(`unknown question ${questionId}`);
  if (info !== undefined) {
    if (info.answered.includes(questionId)) return;
    if (!info.open.includes(questionId)) throw invalid(`the source ${triggerRef} did not answer question ${questionId}; it was not open when the message arrived`);
    if (info.open.length === 1 && info.open[0] === questionId) {
      if (closedByAnswer(questions, questionId)) return;
      throw invalid(`question ${questionId} is still open; close it with ask answered before recording an approval from prose`);
    }
    throw invalid(`the source ${triggerRef} did not answer question ${questionId}`);
  }
  if (!closedByAnswer(questions, questionId)) throw invalid(`the source ${triggerRef} did not answer question ${questionId}`);
}

function sourceOfRequest(questionId: string | undefined, trigger: ResolvedTrigger | undefined, ticketId: string | undefined, reportSeq: number | undefined): DecisionSourceState {
  if (questionId !== undefined) return { kind: "question", questionId };
  if (trigger !== undefined) return { kind: "message", triggerRef: trigger.triggerRef, ...(trigger.doc.threadKeys[0] === undefined ? {} : { threadKey: trigger.doc.threadKeys[0] }) };
  if (ticketId !== undefined) return { kind: "ticket", ticketId, ...(reportSeq === undefined ? {} : { reportSeq }) };
  throw invalid("request needs a source: questionId, triggerRef or ticketId");
}

function pendingEntry(item: PendingDecisionRecord, at: number): DecisionRecord {
  return {
    record: "pending",
    id: item.id,
    source: copySource(item.source),
    scope: copyScope(item.scope),
    resultingAction: item.resultingAction,
    state: item.state,
    ...(item.questionId === undefined ? {} : { questionId: item.questionId }),
    askedAt: item.askedAt,
    updatedAt: item.updatedAt,
    at,
  };
}

function approvalEntry(item: ApprovalRecord, at: number): DecisionRecord {
  return {
    record: "approval",
    id: item.id,
    source: copySource(item.source),
    scope: copyScope(item.scope),
    resultingAction: item.resultingAction,
    state: item.state,
    ...(item.questionId === undefined ? {} : { questionId: item.questionId }),
    ...(item.decisionId === undefined ? {} : { decisionId: item.decisionId }),
    quote: item.quote,
    ...(item.standing === true ? { standing: true as const } : {}),
    grantedAt: item.grantedAt,
    updatedAt: item.updatedAt,
    at,
  };
}

// The display-only entry a reader of Main's conversation sees: no model message, so Main's context holds the tool call
// and its result and not a second copy of the ledger. Appended to Main's own conversation, where the Console's follow
// stream and history both read it.
/** Appends one display-only decision snapshot to Main's conversation, outside the model's context. */
export async function appendDecisionEntry(tx: Tx, rt: Runtime, entry: DecisionRecord): Promise<void> {
  await tx.appendEntry(rt.root.id, { kind: "pivot.decision", data: JSON.parse(JSON.stringify(entry)) as JsonObject });
}

/** A stored `pivot.decision` entry's payload, if it still reads as one; a record another version wrote draws nothing. */
export function decisionEntryOf(value: unknown): DecisionRecord | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const data = value as Record<string, unknown>;
  if (data.record !== "pending" && data.record !== "approval") return undefined;
  if (typeof data.id !== "string" || data.id === "") return undefined;
  if (typeof data.source !== "object" || data.source === null) return undefined;
  if (typeof data.scope !== "object" || data.scope === null) return undefined;
  if (typeof data.resultingAction !== "string" || typeof data.state !== "string" || typeof data.at !== "number") return undefined;
  return data as unknown as DecisionRecord;
}

/** Main's whole ledger, historical records included; `[]` when none was written. Reads only: nothing is created. */
export async function readDecisions(rt: ReadRuntime): Promise<DecisionLedger> {
  const stored = await rt.harness.snapshot(DecisionsDoc, CTX);
  if (stored === undefined) return { decisions: [], approvals: [] };
  return {
    decisions: stored.decisions.map(pendingView),
    approvals: stored.approvals.map(approvalView),
  };
}

/** What Main records when opening a pending decision: scope, resulting action and one source. */
export type RequestDecisionInput = {
  readonly grant?: readonly string[];
  readonly scope: DecisionScope;
  readonly resultingAction: string;
  readonly questionId?: string;
  readonly triggerRef?: string;
  readonly ticketId?: string;
  readonly reportSeq?: number;
};

/** The pending decision a request opened (or had already opened on replay). */
export type RequestDecisionOutcome = {
  readonly decision: PendingDecisionRecord;
  readonly replayed: boolean;
};

/**
 * Opens one pending request in the ledger, linked to an existing Main question (the usual case), a source message or a
 * Ticket Report. A pending request is distinct from an approval and changes nothing else. Throws `invalid_input` before
 * writing anything; a replay of the same tool call returns the record it already made.
 */
export async function requestDecision(rt: Runtime, input: RequestDecisionInput, key: string): Promise<RequestDecisionOutcome> {
  const scope = checkScope(input.scope);
  const resultingAction = checkText(input.resultingAction, "resultingAction", 1000);
  const rawQuestion = input.questionId === undefined ? undefined : checkText(input.questionId, "questionId", 40);
  const grant = input.grant;
  if (grant !== undefined && (!rawQuestion || scope.target === "*" || !Array.isArray(grant) || !grant.length || new Set(grant).size !== grant.length)) {
    throw invalid("grant needs distinct option keys, an open Main question and an exact target");
  }
  const rawTrigger = input.triggerRef === undefined ? undefined : checkText(input.triggerRef, "triggerRef", 500);
  const rawTicket = input.ticketId === undefined ? undefined : checkText(input.ticketId, "ticketId", 200);
  const sources = [rawQuestion, rawTrigger, rawTicket].filter((value) => value !== undefined).length;
  if (sources !== 1) throw invalid("request needs exactly one source: questionId, triggerRef or ticketId");
  if (rawQuestion !== undefined && !QUESTION_ID.test(rawQuestion)) throw invalid("questionId must look like m1, m2");
  if (input.reportSeq !== undefined && (!Number.isSafeInteger(input.reportSeq) || input.reportSeq < 1)) throw invalid("reportSeq must be a positive integer");
  if (input.reportSeq !== undefined && rawTicket === undefined) throw invalid("reportSeq only goes with ticketId");
  const now = rt.now();
  return rt.harness.commit(async (tx): Promise<RequestDecisionOutcome> => {
    const doc = await tx.doc(DecisionsDoc);
    const replayedId = doc.done?.[key];
    if (replayedId !== undefined) {
      const prior = doc.decisions.find((item) => item.id === replayedId);
      if (prior !== undefined) return { decision: copyDecision(prior), replayed: true };
    }
    const questions = rawQuestion !== undefined ? await tx.doc(MainQuestionsDoc) : undefined;
    const questionId: string | undefined = rawQuestion;
    let source: DecisionSourceState;
    let initialState: PendingDecisionRecord["state"] = "pending";
    let answeredAt: number | undefined;
    let answeredBy: string | undefined;
    let closedAt: number | undefined;
    if (questionId !== undefined && questions !== undefined) {
      if (doc.decisions.some((item) => item.questionId === questionId && (item.state === "pending" || item.state === "answered" || item.state === "approved"))) {
        throw invalid(`question ${questionId} already has an open decision`);
      }
      const found = findQuestion(questions, questionId);
      if (found === undefined) throw invalid(`unknown question ${questionId}`);
      if (grant?.some(key => typeof key !== "string" || !key.trim() || found.open?.options?.filter(option => option.key === key).length !== 1)) {
        throw invalid("grant must name unique options of the open question");
      }
      if (found.closed !== undefined) {
        if (found.closed.by === "answer") {
          initialState = "answered";
          answeredAt = found.closed.at;
          answeredBy = found.closed.byTriggerRef;
        } else {
          initialState = "withdrawn";
          closedAt = found.closed.at;
        }
      }
      source = { kind: "question", questionId };
    } else if (rawTrigger !== undefined) {
      const resolved = await resolveTrigger(tx, rt, rawTrigger);
      if (resolved === undefined) throw invalid(`no message ${JSON.stringify(rawTrigger)} was received`);
      source = sourceOfRequest(undefined, resolved, undefined, undefined);
    } else if (rawTicket !== undefined) {
      source = sourceOfRequest(undefined, undefined, rawTicket, input.reportSeq);
    } else {
      throw invalid("request needs a source: questionId, triggerRef or ticketId");
    }
    if (doc.decisions.filter((item) => item.state === "pending" || item.state === "answered").length >= MAX_DECISIONS) {
      throw invalid(`at most ${MAX_DECISIONS} pending decisions may be open at once`);
    }
    const seq = doc.seq + 1;
    const item: PendingDecisionRecord = {
      id: `d${seq}`,
      source,
      scope,
      resultingAction,
      state: initialState,
      ...(grant && { grant: [...grant] }),
      ...(questionId === undefined ? {} : { questionId }),
      askedAt: now,
      updatedAt: now,
      ...(answeredAt === undefined ? {} : { answeredAt }),
      ...(answeredBy === undefined ? {} : { answeredBy }),
      ...(closedAt === undefined ? {} : { closedAt }),
    };
    doc.seq = seq;
    doc.decisions.push(item);
    doc.done = { ...(doc.done ?? {}), [key]: item.id };
    await appendDecisionEntry(tx, rt, pendingEntry(item, now));
    return { decision: copyDecision(item), replayed: false };
  }, CTX);
}

/** What Main records for an explicit approval: scope, action, source message, quote and optional link. */
export type ApproveDecisionInput = {
  readonly scope: DecisionScope;
  readonly resultingAction: string;
  readonly triggerRef: string;
  readonly quote: string;
  readonly questionId?: string;
  readonly decisionId?: string;
  readonly standing?: boolean;
};

/** The explicit approval created (or replayed) and its linked pending decision, when any. */
export type ApproveDecisionOutcome = {
  readonly approval: ApprovalRecord;
  readonly decision?: PendingDecisionRecord;
  readonly replayed: boolean;
};

/**
 * Records an explicit, scoped approval from a person's actual message. The message must not be ambiguous, must contain
 * the quoted granting words, and when the approval answers a linked Main question (directly or through a pending
 * decision) must have answered that question. A linked pending decision's scope must match exactly. The approval is a
 * separate record; the pending decision only becomes `approved` alongside it.
 */
export async function approveDecision(rt: Runtime, input: ApproveDecisionInput, key: string): Promise<ApproveDecisionOutcome> {
  const scope = checkScope(input.scope);
  const resultingAction = checkText(input.resultingAction, "resultingAction", 1000);
  const triggerRef = checkText(input.triggerRef, "triggerRef", 500);
  const quote = checkText(input.quote, "quote", 500);
  const rawQuestion = input.questionId === undefined ? undefined : checkText(input.questionId, "questionId", 40);
  const rawDecision = input.decisionId === undefined ? undefined : checkText(input.decisionId, "decisionId", 40);
  if (rawQuestion !== undefined && !QUESTION_ID.test(rawQuestion)) throw invalid("questionId must look like m1, m2");
  if (rawDecision !== undefined && !DECISION_ID.test(rawDecision)) throw invalid("decisionId must look like d1, d2");
  const now = rt.now();
  return rt.harness.commit(async (tx): Promise<ApproveDecisionOutcome> => {
    const doc = await tx.doc(DecisionsDoc);
    const replayedId = doc.done?.[key];
    if (replayedId !== undefined) {
      const prior = doc.approvals.find((item) => item.id === replayedId);
      if (prior !== undefined) {
        const linked = prior.decisionId === undefined ? undefined : doc.decisions.find((item) => item.id === prior.decisionId);
        return { approval: copyApproval(prior), ...(linked === undefined ? {} : { decision: copyDecision(linked) }), replayed: true };
      }
    }
    const questions = await tx.doc(MainQuestionsDoc);
    const decision = rawDecision === undefined ? undefined : doc.decisions.find((item) => item.id === rawDecision);
    if (rawDecision !== undefined && decision === undefined) throw invalid(`unknown pending decision ${rawDecision}`);
    if (decision !== undefined) {
      if (decision.state === "approved" || decision.state === "denied" || decision.state === "withdrawn" || decision.state === "revoked") {
        throw invalid(`decision ${decision.id} is already ${decision.state}`);
      }
      if (!sameScope(decision.scope, scope)) throw invalid(`the approval scope (${decisionScopeText(scope)}) does not match decision ${decision.id}'s scope (${decisionScopeText(decision.scope)})`);
      if (rawQuestion !== undefined && decision.questionId !== undefined && rawQuestion !== decision.questionId) {
        throw invalid(`decision ${decision.id} is linked to question ${decision.questionId}, not ${rawQuestion}`);
      }
    }
    const questionId = rawQuestion ?? decision?.questionId;
    const resolved = await resolveTrigger(tx, rt, triggerRef);
    if (resolved === undefined) throw invalid(`no message ${JSON.stringify(triggerRef)} was received`);
    checkExplicitSource(resolved.doc, triggerRef, quote, questions, questionId);
    const info = resolved.doc.mainQuestions;
    if (doc.decisions.some(item => item.grant && item.questionId && (
      item.questionId === questionId || info?.answered.includes(item.questionId) ||
      (info?.open.includes(item.questionId) && scopeCovers(scope, item.scope))
    ))) {
      throw invalid("a grant-bound question requires its original option selection and cannot be approved manually");
    }
    if (resolved.doc.mainSubmissionId !== undefined && (await tx.submission(resolved.doc.mainSubmissionId as SubmissionId))?.entry === undefined) {
      throw invalid("the source was not placed in Main");
    }
    return recordApproval(tx, rt, doc, { scope, resultingAction, resolved, quote, questionId, decision, standing: input.standing, now, key });
  }, CTX);
}

async function recordApproval(tx: Tx, rt: Runtime, doc: DecisionsState, input: {
  scope: DecisionScopeState; resultingAction: string; resolved: ResolvedTrigger; quote: string;
  questionId: string | undefined; decision: PendingDecisionRecord | undefined; standing?: boolean | undefined; now: number; key?: string;
}): Promise<ApproveDecisionOutcome> {
  const { scope, resultingAction, resolved, quote, questionId, decision, now, key } = input;
  const id = `a${doc.approvalSeq + 1}`;
  const approval: ApprovalRecord = {
    id,
    source: sourceOfRequest(undefined, resolved, undefined, undefined),
    scope,
    resultingAction,
    state: "active",
    quote,
    grantedAt: now,
    updatedAt: now,
    ...(questionId === undefined ? {} : { questionId }),
    ...(decision === undefined ? {} : { decisionId: decision.id }),
    ...(input.standing === true ? { standing: true as const } : {}),
  };
  doc.approvalSeq += 1;
  doc.approvals.push(approval);
  if (decision !== undefined) {
    decision.state = "approved";
    decision.approvalId = id;
    decision.updatedAt = now;
  }
  if (key !== undefined) doc.done = { ...(doc.done ?? {}), [key]: id };
  if (decision !== undefined) await appendDecisionEntry(tx, rt, pendingEntry(decision, now));
  await appendDecisionEntry(tx, rt, approvalEntry(approval, now));
  return { approval: copyApproval(approval), ...(decision === undefined ? {} : { decision: copyDecision(decision) }), replayed: false };
}

/** Only the delivery transaction can supply a selection. Keep the human message verbatim and the request's exact scope. */
export async function grantSelection(tx: Tx, rt: Runtime, doc: DecisionsState, questions: MainQuestionsState, decision: PendingDecisionRecord, resolved: ResolvedTrigger, optionKey: string, now: number) {
  const { questionId, scope, resultingAction } = decision;
  if (!questionId || decision.state !== "answered" || decision.answeredBy !== resolved.triggerRef || !decision.grant?.includes(optionKey)) return;
  const quote = resolved.doc.text;
  checkExplicitSource(resolved.doc, resolved.triggerRef, quote, questions, questionId);
  await recordApproval(tx, rt, doc, { scope, resultingAction, resolved, quote, questionId, decision, now });
}

/** What Main records for an explicit denial of a pending decision from a person's message. */
export type DenyDecisionInput = {
  readonly decisionId: string;
  readonly triggerRef: string;
  readonly quote: string;
};

/** The pending decision a denial moved to denied, and whether it was already denied. */
export type DenyDecisionOutcome = {
  readonly decision: PendingDecisionRecord;
  readonly already: boolean;
};

/** Records an explicit denial of a pending request from a person's actual message. */
export async function denyDecision(rt: Runtime, input: DenyDecisionInput): Promise<DenyDecisionOutcome> {
  const decisionId = checkText(input.decisionId, "decisionId", 40);
  if (!DECISION_ID.test(decisionId)) throw invalid("decisionId must look like d1, d2");
  const triggerRef = checkText(input.triggerRef, "triggerRef", 500);
  const quote = checkText(input.quote, "quote", 500);
  const now = rt.now();
  return rt.harness.commit(async (tx): Promise<DenyDecisionOutcome> => {
    const doc = await tx.doc(DecisionsDoc);
    const questions = await tx.doc(MainQuestionsDoc);
    const decision = doc.decisions.find((item) => item.id === decisionId);
    if (decision === undefined) throw invalid(`unknown pending decision ${decisionId}`);
    if (decision.state === "denied") return { decision: copyDecision(decision), already: true };
    if (decision.state !== "pending" && decision.state !== "answered") throw invalid(`decision ${decision.id} is already ${decision.state}`);
    const resolved = await resolveTrigger(tx, rt, triggerRef);
    if (resolved === undefined) throw invalid(`no message ${JSON.stringify(triggerRef)} was received`);
    checkExplicitSource(resolved.doc, triggerRef, quote, questions, decision.questionId);
    decision.state = "denied";
    decision.closedAt = now;
    decision.updatedAt = now;
    decision.reason = quote;
    if (decision.answeredAt === undefined) {
      decision.answeredAt = now;
      decision.answeredBy = triggerRef;
    }
    await appendDecisionEntry(tx, rt, pendingEntry(decision, now));
    return { decision: copyDecision(decision), already: false };
  }, CTX);
}

/** The approval id, exact action scope and resulting action Main asks to cover before acting. */
export type UseApprovalInput = {
  readonly id: string;
  readonly scope: DecisionScope;
  readonly resultingAction: string;
};

/** Whether an approval covered the action, its updated record and the refusal or success line. */
export type UseApprovalOutcome = {
  readonly approval: ApprovalRecord;
  readonly used: boolean;
  readonly message: string;
};

/**
 * Checks an approval against the exact action's scope and, only when it covers it, records the use. A refusal changes
 * nothing: an approval for merging one PR never covers another PR, a back-merge or a restart, and a used or revoked
 * approval covers no further action. A standing approval stays active and records every use.
 */
export async function useApproval(rt: Runtime, input: UseApprovalInput): Promise<UseApprovalOutcome> {
  const id = checkText(input.id, "id", 40);
  if (!APPROVAL_ID.test(id)) throw invalid("id must be an approval id like a1");
  const scope = checkScope(input.scope);
  const resultingAction = checkText(input.resultingAction, "resultingAction", 1000);
  const now = rt.now();
  return rt.harness.commit(async (tx): Promise<UseApprovalOutcome> => {
    const doc = await tx.doc(DecisionsDoc);
    const approval = doc.approvals.find((item) => item.id === id);
    if (approval === undefined) throw invalid(`unknown approval ${id}`);
    if (approval.state === "revoked") {
      return { approval: copyApproval(approval), used: false, message: `not approved: approval ${id} was revoked${approval.revokeReason === undefined ? "" : ` (${approval.revokeReason})`}; it covers no action` };
    }
    if (approval.state === "used") {
      return { approval: copyApproval(approval), used: false, message: `not approved: approval ${id} was already used for ${flat(approval.usedFor ?? "")}; it covers no further action` };
    }
    if (!scopeCovers(approval.scope, scope)) {
      return {
        approval: copyApproval(approval),
        used: false,
        message: `not approved: approval ${id} covers ${decisionScopeText(approval.scope)} and does not cover ${decisionScopeText(scope)}; unrelated work needs a new explicit approval`,
      };
    }
    const usage = { at: now, scope: copyScope(scope), resultingAction };
    approval.uses = [...(approval.uses ?? []), usage];
    approval.usedAt = now;
    approval.usedFor = resultingAction;
    approval.updatedAt = now;
    if (approval.standing !== true) approval.state = "used";
    await appendDecisionEntry(tx, rt, approvalEntry(approval, now));
    return {
      approval: copyApproval(approval),
      used: true,
      message: approval.standing === true
        ? `approval ${id} used for ${resultingAction}; standing scope stays active for ${decisionScopeText(approval.scope)}`
        : `approval ${id} used for ${resultingAction}; it is now used and covers no further action`,
    };
  }, CTX);
}

/** The approval revoked (or already revoked) and its linked pending decision, when any. */
export type RevokeApprovalOutcome = {
  readonly approval: ApprovalRecord;
  readonly decision?: PendingDecisionRecord;
  readonly already: boolean;
};

/** Revokes an active approval, and the pending decision linked to it, so neither covers any action afterwards. */
export async function revokeApproval(rt: Runtime, input: { readonly id: string; readonly reason: string }): Promise<RevokeApprovalOutcome> {
  const id = checkText(input.id, "id", 40);
  if (!APPROVAL_ID.test(id)) throw invalid("id must be an approval id like a1");
  const reason = checkText(input.reason, "reason", 500);
  const now = rt.now();
  return rt.harness.commit(async (tx): Promise<RevokeApprovalOutcome> => {
    const doc = await tx.doc(DecisionsDoc);
    const approval = doc.approvals.find((item) => item.id === id);
    if (approval === undefined) throw invalid(`unknown approval ${id}`);
    if (approval.state === "revoked") {
      const linked = approval.decisionId === undefined ? undefined : doc.decisions.find((item) => item.id === approval.decisionId);
      return { approval: copyApproval(approval), ...(linked === undefined ? {} : { decision: copyDecision(linked) }), already: true };
    }
    if (approval.state === "used") throw invalid(`approval ${id} was already used; only an active approval can be revoked`);
    approval.state = "revoked";
    approval.revokedAt = now;
    approval.revokeReason = reason;
    approval.updatedAt = now;
    const decision = approval.decisionId === undefined ? undefined : doc.decisions.find((item) => item.id === approval.decisionId);
    if (decision !== undefined && decision.state === "approved") {
      decision.state = "revoked";
      decision.closedAt = now;
      decision.reason = reason;
      decision.updatedAt = now;
    }
    if (decision !== undefined) await appendDecisionEntry(tx, rt, pendingEntry(decision, now));
    await appendDecisionEntry(tx, rt, approvalEntry(approval, now));
    return { approval: copyApproval(approval), ...(decision === undefined ? {} : { decision: copyDecision(decision) }), already: false };
  }, CTX);
}

/** The pending decisions still waiting on the person that a message just answered or Main just withdrew. Reads only. */
export function pendingDecisionsForQuestions(doc: DecisionsState, questionIds: readonly string[]): PendingDecisionRecord[] {
  if (questionIds.length === 0) return [];
  return doc.decisions.filter((item) => item.questionId !== undefined && questionIds.includes(item.questionId) && item.state === "pending");
}

/**
 * Moves the pending decisions linked to just-closed Main questions to `answered` (not an approval) or `withdrawn`, and
 * appends one display entry per change. Called inside the same commit that closed the questions; writes only.
 */
export async function updateDecisionsForClosedQuestions(
  tx: Tx,
  rt: Runtime,
  doc: DecisionsState | undefined,
  questionIds: readonly string[],
  by: "answer" | "withdrawn",
  at: number,
  triggerRef?: string,
): Promise<PendingDecisionRecord[]> {
  if (doc === undefined || questionIds.length === 0) return [];
  const changed: PendingDecisionRecord[] = [];
  for (const item of doc.decisions) {
    if (item.questionId === undefined || !questionIds.includes(item.questionId) || item.state !== "pending") continue;
    if (by === "answer") {
      item.state = "answered";
      item.answeredAt = at;
      if (triggerRef !== undefined) item.answeredBy = triggerRef;
    } else {
      item.state = "withdrawn";
      item.closedAt = at;
    }
    item.updatedAt = at;
    await appendDecisionEntry(tx, rt, pendingEntry(item, at));
    changed.push(copyDecision(item));
  }
  return changed;
}

/**
 * The ledger as Main reads it: pending requests and active approvals by default, or the full history with `all`.
 * Continue after the last visible record, in decision then approval order.
 */
export function formatDecisions(ledger: DecisionLedger, now: number, timeZone: string = DEFAULT_TIME_ZONE, all = false, cursor?: string): string {
  const pendingCount = ledger.decisions.filter((item) => item.state === "pending").length;
  const activeCount = ledger.approvals.filter((item) => item.state === "active").length;
  const header = `decisions: ${pendingCount} pending, ${activeCount} active approvals${all ? " (full ledger)" : ""}; asof ${isoOf(now, timeZone)}`;
  const decisions = ledger.decisions.filter((item) => all || item.state === "pending" || item.state === "answered");
  const approvals = ledger.approvals.filter((item) => all || item.state === "active");
  const records = [...decisions, ...approvals];
  const start = cursor === undefined ? 0 : records.findIndex((item) => item.id === cursor) + 1;
  if (cursor !== undefined && start === 0) throw new CoreError("invalid_input", "read_decisions: cursor not in this view, restart without cursor");
  const page = records.slice(start, start + MAX_LINES);
  const lines = [header];
  for (const item of page) {
    if ("askedAt" in item) {
      const state = item.state === "answered" ? (item.grant ? "answered (not an approval; request a new selection)" : "answered (not an approval; record an explicit approval with decide approve)") : item.state;
      lines.push(`- ${item.id} ${state} (source ${decisionSourceText(item.source)}; scope ${decisionScopeText(item.scope)}; resulting action ${flat(item.resultingAction)}; asked ${isoOf(item.askedAt, timeZone)}, waited ${ageOf(item.askedAt, now)}${item.questionId === undefined ? "" : `; question ${item.questionId}`}${item.approvalId === undefined ? "" : `; approval ${item.approvalId}`})`);
    } else {
      lines.push(`- ${item.id} ${item.state}${item.standing === true ? " standing" : ""} (source ${decisionSourceText(item.source)}; quote ${JSON.stringify(item.quote)}; scope ${decisionScopeText(item.scope)}; resulting action ${flat(item.resultingAction)}; granted ${isoOf(item.grantedAt, timeZone)}${item.usedAt === undefined ? "" : `; used ${isoOf(item.usedAt, timeZone)} for ${flat(item.usedFor ?? "")}`}${item.revokedAt === undefined ? "" : `; revoked ${isoOf(item.revokedAt, timeZone)}: ${flat(item.revokeReason ?? "")}`}${item.questionId === undefined ? "" : `; question ${item.questionId}`}${item.decisionId === undefined ? "" : `; decision ${item.decisionId}`})`);
    }
  }
  const left = records.length - start - page.length;
  if (left > 0) lines.push(`+${left} more; call read_decisions ${JSON.stringify({ all, cursor: page.at(-1)?.id })}`);
  return lines.join("\n");
}
