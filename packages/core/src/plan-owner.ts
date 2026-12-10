// A held ready Report's owner judgement: the attempt — not the card — is what a person judges. The decision names the
// held request's identity (assignment, card rev, report seq), so it can only touch the Report the person is looking at;
// past Assignments, a card revision that moved and a newer Report are refused, never rewritten. The card approval itself
// stays in plan-approval.ts.
//
// A rejection is a return to the Executor, and the Report call that carried the attempt returned long ago (held), so the
// return is a delivery in the period's ledger under a key derived from the attempt. The decision call delivers it, and the
// boot reconcile delivers it again after a crash; the ledger key makes that one delivery.

import type { TaskId } from "@earendil-works/pi-durable";
import type { PlanCriterionDecisionInput, PlanCriterionDecisionResult, PlanCriterionStatus, PlanJudgement, ReportResult } from "./api.ts";
import { applyAnswers } from "./attention.ts";
import { CTX } from "./ctx.ts";
import { driveDeliveries } from "./deliver.ts";
import { PlanLedgerDoc, TicketRecordDoc, TicketStateDoc } from "./docs.ts";
import { CoreError } from "./errors.ts";
import { finishAttempt, ownerQuestionId } from "./plan-verdict.ts";
import type { Runtime } from "./runtime-context.ts";
import { checkpointOf, findTicketIn, inputOf, isEnded } from "./ticket-lookup.ts";

const checked = (input: PlanCriterionDecisionInput): PlanCriterionDecisionInput => {
  if (
    typeof input?.ticketId !== "string" ||
    input.ticketId === "" ||
    typeof input.criterionId !== "string" ||
    input.criterionId.trim() === "" ||
    (input.decision !== "confirm" && input.decision !== "reject") ||
    !Number.isInteger(input.assignment) ||
    input.assignment < 1 ||
    !Number.isInteger(input.rev) ||
    input.rev < 1 ||
    !Number.isInteger(input.seq) ||
    input.seq < 1 ||
    (input.reason !== undefined && typeof input.reason !== "string")
  ) {
    throw new CoreError(
      "invalid_input",
      "planCriterionDecision: ticketId, the held request (assignment, rev, seq), criterionId and decision (confirm or reject) are required",
    );
  }
  if (input.decision === "reject" && (input.reason ?? "").trim() === "") {
    throw new CoreError("invalid_input", "planCriterionDecision: a reject needs the reason the Executor is told");
  }
  return { ...input, criterionId: input.criterionId.trim() };
};

/**
 * A person's judgement of one owner criterion on the one held ready Report. The commit updates only that attempt's
 * results (the request the hold names), the question it opened, and the plan ledger; when it was the last criterion the
 * attempt waited on, the Report continues through `settleHeld`.
 */
export async function planCriterionDecision(rt: Runtime, raw: PlanCriterionDecisionInput): Promise<PlanCriterionDecisionResult> {
  const input = checked(raw);
  const applied = await rt.lock(`plan:${input.ticketId}`, async () => {
    await rt.failpoint("planCriterionDecision.before-commit");
    return rt.harness.commit(async (tx) => {
      const record = await tx.doc(TicketRecordDoc, input.ticketId, null);
      if (record.ticketId === "") throw new CoreError("unknown_ticket", `planCriterionDecision: no Ticket ${input.ticketId}`);
      const hold = record.planHold;
      if (hold === undefined) throw new CoreError("invalid_input", "planCriterionDecision: no held Report waits for an owner judgement");
      if (hold.assignment !== input.assignment || hold.rev !== input.rev || hold.seq !== input.seq) {
        throw new CoreError(
          "invalid_input",
          `planCriterionDecision: the held Report is assignment ${hold.assignment} rev ${hold.rev} report ${hold.seq}; the decision named assignment ${input.assignment} rev ${input.rev} report ${input.seq}`,
        );
      }
      if (!hold.criteria.includes(input.criterionId)) throw new CoreError("invalid_input", `planCriterionDecision: C${input.criterionId} is not waiting on this Report`);
      const judgement = record.planJudgements?.[String(hold.assignment)];
      if (judgement === undefined || judgement.status !== "done" || judgement.rev !== hold.rev || judgement.seq !== hold.seq) {
        throw new CoreError("invalid_input", "planCriterionDecision: the held request is gone or moved");
      }
      const prior = judgement.results?.[input.criterionId]?.status ?? "pending";
      if (prior !== "pending") throw new CoreError("invalid_input", `planCriterionDecision: C${input.criterionId} is already ${prior}`);
      const at = rt.now();
      const status: PlanCriterionStatus = input.decision === "confirm" ? "met" : "unmet";
      const detail = input.decision === "confirm" ? "confirmed by a person" : (input.reason ?? "").trim();
      const results = { ...(judgement.results ?? {}), [input.criterionId]: { status, detail } };
      record.planJudgements = { ...(record.planJudgements ?? {}), [String(hold.assignment)]: { ...judgement, results } };
      // A confirm is the card's verdict for this Assignment (a Resume resets the statuses); a reject belongs to the
      // attempt, so the card stays pending and a later ready Report asks the person again.
      if (input.decision === "confirm" && record.plan !== undefined) {
        record.plan = { ...record.plan, criteria: record.plan.criteria.map((each) => (each.id === input.criterionId ? { ...each, status } : each)) };
      }
      const remaining = hold.criteria.filter((id) => (results[id]?.status ?? "pending") === "pending");
      record.planHold = remaining.length === 0 ? undefined : { ...hold, criteria: remaining };
      const found = await findTicketIn(tx, input.ticketId);
      if (found === undefined) throw new CoreError("unknown_ticket", `planCriterionDecision: no Ticket ${input.ticketId}`);
      const state = await tx.doc(TicketStateDoc, found.id as TaskId);
      // The active attempt only: a newer ready Report supersedes the hold, and its own judgement asks again.
      if (state.latestReport?.seq !== hold.seq) throw new CoreError("invalid_input", "planCriterionDecision: a newer Report replaced this attempt");
      applyAnswers(state, [ownerQuestionId(hold.assignment, input.criterionId)], at);
      const ledger = await tx.doc(PlanLedgerDoc, input.ticketId, null);
      ledger.ticketId = input.ticketId;
      ledger.entries = [
        ...ledger.entries,
        { rev: hold.rev, at, from: record.plan?.state ?? "approved", to: record.plan?.state ?? "approved", by: "owner", assignment: hold.assignment, criteria: { [input.criterionId]: status } },
      ];
      return { status, assignment: hold.assignment, remaining: remaining.length };
    }, CTX);
  });
  if (applied === undefined) throw new CoreError("invalid_input", "planCriterionDecision: no such Ticket");
  // The decision is committed; a crash here leaves the criterion judged and the question closed, with the held Report's
  // completion still unrecorded — the boot reconcile finishes it and delivers a rejection once (settleHeld).
  await rt.failpoint("planCriterionDecision.after-commit");
  const answer = (outcome: PlanCriterionDecisionResult["outcome"], question?: string): PlanCriterionDecisionResult => ({
    rev: input.rev,
    criterionId: input.criterionId,
    status: applied.status,
    outcome,
    ...(question === undefined ? {} : { question }),
  });
  if (applied.remaining > 0) return answer("recorded");
  const settled = await settleHeld(rt, input.ticketId, applied.assignment);
  return answer(settled.outcome, settled.question);
}

/**
 * The continuation of a held attempt once its owner criteria are judged: record the completion, or return the attempt
 * under the retry rules. A held attempt's rejection is delivered to the Executor as a follow-up in the period's ledger
 * (keyed by the attempt), so the decision call and the boot reconcile both deliver it, and the key keeps it to one.
 */
export async function settleHeld(rt: Runtime, ticketId: string, assignment: number): Promise<{ outcome: PlanCriterionDecisionResult["outcome"]; question?: string }> {
  const finished: ReportResult = await finishAttempt(rt, ticketId, assignment);

  if (finished.result === "accepted") return { outcome: "completed" };
  if (finished.result !== "rejected") return { outcome: "recorded" };
  const judgement = (await rt.harness.snapshot(TicketRecordDoc, ticketId, CTX))?.planJudgements?.[String(assignment)];
  // Only a held attempt's rejection is delivered here: a normal attempt's rejection was the Report call's own result.
  if (judgement?.ownerHold !== undefined) await deliverHeldReturn(rt, ticketId, judgement, finished);
  return { outcome: finished.retry === "escalated" ? "escalated" : "returned", ...(finished.question === undefined ? {} : { question: finished.question }) };
}

// The rejection the Executor reads, delivered under `owner-return:<assignment>:<seq>`: the ledger key is the attempt, so
// a repeated call or a reconcile after a crash delivers exactly once.
async function deliverHeldReturn(rt: Runtime, ticketId: string, judgement: PlanJudgement, finished: Extract<ReportResult, { result: "rejected" }>): Promise<void> {
  const unmet = finished.unmet.map((item) => `${item.id} (${item.text}): ${item.detail}`).join("; ");
  const text =
    finished.retry === "escalated"
      ? `report rejected: the ticket is open in the Inbox (question ${finished.question}) because the required criteria failed again: ${unmet}; wait for the person's answer before reporting ready again`
      : `report rejected: the ticket is still open and its result was not recorded; unmet required criteria: ${unmet}; fix the work and report ready again. If a criterion itself is wrong, say so in your report: the card belongs to its owner, and you cannot change it`;
  const key = `owner-return:${judgement.assignment}:${judgement.seq ?? 0}`;
  // Recorded in the period's own delivery ledger under the attempt's key (so a repeated decision or a boot reconcile
  // pushes it once), then driven like any follow-up: the Executor's extension joins a run or starts the next one.
  const period = await rt.lock(ticketId, async () =>
    rt.harness.commit(async (tx) => {
      const record = await findTicketIn(tx, ticketId);
      if (!record || isEnded(record)) return "nobody" as const;
      const state = await tx.doc(TicketStateDoc, record.id as TaskId);
      if (state.stopping === true || checkpointOf(record)?.phase !== "settle") return "later" as const;
      const input = inputOf(record);
      state.deliveries ??= [];
      if (!state.deliveries.some((entry) => entry.key === key)) {
        state.deliveries.push({ key, threadKey: state.deliveries.at(-1)?.threadKey ?? input.resume?.threadKey ?? input.startThread, text, at: rt.now() });
      }
      return record.id as number;
    }, CTX),
  );

  if (typeof period === "string") return;
  await driveDeliveries(rt, ticketId, period as TaskId);
}
