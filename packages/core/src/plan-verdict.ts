// The judged completion: a ready Report whose Assignment started with an approved card is not recorded until the card's
// criteria are judged. Command and artifact checks run in the Assignment's own working directory; a required criterion that
// failed returns the Report (two returns, then the Inbox), and a required criterion that could not be judged at all — a
// person's owner criterion, a command the core could not run — keeps the completion from being recorded and asks the person
// in the Inbox. Only when nothing of either remains is the result recorded and relayed to Main.

import type { TaskId } from "@earendil-works/pi-durable";
import type { PlanCardCriterion, PlanCriterionResult, ReportResult } from "./api.ts";
import { applyReport, statusOf } from "./attention.ts";
import { CTX } from "./ctx.ts";
import { TicketRecordDoc, TicketStateDoc, TicketThreadsDoc, type StoredReport } from "./docs.ts";
import { answerHow, titleOf } from "./messages.ts";
import type { Runtime } from "./runtime-context.ts";
import { settleKeyOf, TicketSettled } from "./settle-signal.ts";
import { displayIdOf, slugOfTicket } from "./slug.ts";
import { checkpointOf, findTicketIn, inputOf, isEnded } from "./ticket-lookup.ts";
import { judgeCriterion, verdictOf } from "./plan-check-evaluate.ts";

/** Judge a ready Report against the card its Assignment started with, and decide the period. */
export async function settleCard(rt: Runtime, ticketId: string, seq: number, taskId: number): Promise<ReportResult> {
  const record = await rt.harness.snapshot(TicketRecordDoc, ticketId, CTX);
  const card = record?.plan;
  if (record === undefined || record.latestTaskId !== taskId || card === undefined || card.state !== "approved" || card.criteria.length === 0) return { result: "ignored", stage: "open" };
  const state = await rt.harness.snapshot(TicketStateDoc, taskId as TaskId, CTX);
  const stored = state?.latestReport;
  // Only the newest ready Report in the period that accepted it may be judged.
  if (stored === undefined || stored === null || stored.state !== "ready" || stored.seq !== seq || state?.stopping === true || state?.result !== null) return { result: "ignored", stage: "open" };
  const results: Record<string, PlanCriterionResult> = {};
  for (const criterion of card.criteria) results[criterion.id] = await judgeCriterion(criterion, record.workingDir);
  const { unmet, pending } = verdictOf(card.criteria, results);
  if (unmet.length > 0) return await reject(rt, ticketId, seq, taskId, unmet, results);
  if (pending.length > 0) return await hold(rt, ticketId, seq, taskId, pending, stored);
  return await complete(rt, ticketId, seq, taskId, stored);
}

// The Report went back to the Executor: within two returns its failed criteria and reasons are the Report call's result;
// the third opens a blocking Inbox question and the counter starts over. No result is recorded.
async function reject(rt: Runtime, ticketId: string, seq: number, taskId: number, unmet: readonly PlanCardCriterion[], results: Readonly<Record<string, PlanCriterionResult>>): Promise<ReportResult> {
  const declared = unmet.map((criterion) => ({ id: criterion.id, text: criterion.statement, detail: results[criterion.id]?.detail ?? "unmet" }));
  const outcome = await rt.harness.commit(async (tx) => {
    const found = await findTicketIn(tx, ticketId);
    if (!found || found.id !== taskId || isEnded(found) || checkpointOf(found)?.phase !== "settle") return undefined;
    const state = await tx.doc(TicketStateDoc, found.id as TaskId);
    if (state.stopping === true || state.result !== null) return undefined;
    if (state.latestReport?.state !== "ready" || state.latestReport.seq !== seq) return undefined;
    // Preserve the original escalation when a Report call is replayed after its commit.
    if (state.lastRejectedSeq === seq) {
      const question = `q${seq}`;
      const escalated = [...(state.attention?.open ?? []), ...(state.attention?.closed ?? [])].some((item) => item.id === question);
      return escalated ? { retry: "escalated" as const, question } : { retry: "returned" as const };
    }
    state.lastRejectedSeq = seq;
    const returns = (state.cardReturns ?? 0) + 1;
    if (returns <= 2) {
      state.cardReturns = returns;
      return { retry: "returned" as const };
    }
    state.cardReturns = 0;
    const id = `q${seq}`;
    const text = `The card's required checks failed again, after the return to the Executor: ${declared.map((item) => `${item.id} (${item.text}): ${item.detail}`).join("; ")}. A person decides what to do next.`;
    state.attention = { open: [...(state.attention?.open ?? []), { id, text, blocking: true, seq, askedAt: rt.now() }], closed: [...(state.attention?.closed ?? [])] };
    return { retry: "escalated" as const, question: id };
  }, CTX);
  if (outcome === undefined) return { result: "ignored", stage: "open" };
  return { result: "rejected", stage: "open", unmet: declared, retry: outcome.retry, ...(outcome.question === undefined ? {} : { question: outcome.question }) };
}

// A required criterion nobody could judge: the completion is not recorded, and a blocking Inbox question names every
// criterion with why it waits and what the Executor reported as its evidence.
async function hold(rt: Runtime, ticketId: string, seq: number, taskId: number, pending: readonly { id: string; text: string; detail: string }[], stored: StoredReport): Promise<ReportResult> {
  const evidence = stored.evidence ?? "";
  const held = await rt.harness.commit(async (tx) => {
    const found = await findTicketIn(tx, ticketId);
    if (!found || found.id !== taskId || isEnded(found) || checkpointOf(found)?.phase !== "settle") return undefined;
    const state = await tx.doc(TicketStateDoc, found.id as TaskId);
    if (state.stopping === true || state.result !== null) return undefined;
    if (state.latestReport?.state !== "ready" || state.latestReport.seq !== seq) return undefined;
    const id = `q${seq}`;
    if ((state.attention?.open ?? []).some((question) => question.id === id) || (state.attention?.closed ?? []).some((question) => question.id === id)) return true;
    const text = `The card's required criteria could not be judged, so the Ticket is not complete: ${pending.map((item) => `${item.id} (${item.text}): ${item.detail}`).join("; ")}${evidence === "" ? "" : `; the Executor's evidence: ${evidence}`}. A person must decide how to resolve these criteria. The Ticket remains incomplete.`;
    state.attention = { open: [...(state.attention?.open ?? []), { id, text, blocking: true, seq, askedAt: rt.now() }], closed: [...(state.attention?.closed ?? [])] };
    return true;
  }, CTX);
  if (held === undefined) return { result: "ignored", stage: "open" };
  return { result: "held", stage: "open", awaiting: pending.map((item) => ({ id: item.id, text: item.text, detail: item.detail })) };
}

// Every required criterion met: record the result and relay it to Main, in one commit; then wake the period's settle phase.
async function complete(rt: Runtime, ticketId: string, seq: number, taskId: number, stored: StoredReport): Promise<ReportResult> {
  const completed = await rt.harness.commit(async (tx) => {
    const found = await findTicketIn(tx, ticketId);
    if (!found || found.id !== taskId || isEnded(found) || checkpointOf(found)?.phase !== "settle") return undefined;
    const state = await tx.doc(TicketStateDoc, found.id as TaskId);
    // A Stop decided while the checks ran wins, and a result already recorded is not recorded again.
    if (state.stopping === true || state.result !== null) return undefined;
    if (state.latestReport?.state !== "ready" || state.latestReport.seq !== seq) return undefined;
    const now = rt.now();
    const effect = applyReport(state, { ticketId, state: "ready", text: stored.text }, seq, now);
    state.result = { state: "ready", text: stored.text, evidence: stored.evidence, at: now, seq };
    const input = inputOf(found);
    const threads = (await tx.doc(TicketThreadsDoc, ticketId, null)).threads;
    const attached = threads.filter((thread) => thread.kind === "attached").map((thread) => thread.threadKey);
    const replyThreads = [input.startThread, ...attached];
    await rt.root.admit(tx, {
      type: "input",
      content: [
        `[report ticket ${displayIdOf(ticketId, slugOfTicket(input))}] state: ready; ${answerHow(input.startThread, rt.channel(input.source.entry) !== undefined)}`,
        stored.text,
        ...(stored.evidence === null ? [] : [`evidence: ${stored.evidence}`]),
        `status: ${statusOf(undefined, state)}`,
        `title: ${titleOf(input.brief)}`,
        `threads: start ${input.startThread}${attached.length === 0 ? "" : `; attached ${attached.join(", ")}`}`,
      ].join("\n"),
      requestId: `report:${ticketId}:${seq}`,
      whenBusy: "followUp",
      onAbort: "keep",
      entry: {
        kind: "pivot.report",
        data: {
          ticketId,
          state: "ready",
          text: stored.text,
          evidence: stored.evidence,
          seq,
          startThread: input.startThread,
          replyThreads,
          at: now,
          question: null,
          blocking: false,
          ...(stored.surface === undefined ? {} : { surface: stored.surface }),
          ...(stored.picture === undefined ? {} : { picture: stored.picture }),
          ...(effect.withdrawn.length === 0 ? {} : { withdrawn: effect.withdrawn.map((item) => item.id) }),
          open: (state.attention?.open ?? []).map((item) => ({ id: item.id, blocking: item.blocking })),
        },
      },
    });
    return found.id as number;
  }, CTX);
  if (completed === undefined) return { result: "ignored", stage: "open" };
  await rt.failpoint("report.after-commit");
  await rt.harness.signal(completed as TaskId, TicketSettled, settleKeyOf(completed), {}, CTX);
  return { result: "accepted", stage: "completed" };
}
