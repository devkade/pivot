// The request store: the durable side of P2a. A ready Report records a request on the Ticket record, keyed by its
// Assignment, holding the fixed card criteria, the revision, the task and the working directory it started with; the store
// claims one request, hands it to the evaluators, and settles the verdict. It never replaces a request's facts with the
// Ticket record's newest values (a later Assignment must not judge an earlier one), and a claim a dead process left
// running is recorded interrupted rather than re-run.

import type { TaskId } from "@earendil-works/pi-durable";
import type { PlanCriterionResult, PlanCriterionStatus, PlanJudgement } from "./api.ts";
import { CTX } from "./ctx.ts";
import { PlanLedgerDoc, TicketRecordDoc, TicketStateDoc } from "./docs.ts";
import { judgeCriterion } from "./plan-check-evaluate.ts";

import type { Runtime } from "./runtime-context.ts";
import { inputOf, type TicketRecord } from "./ticket-lookup.ts";

function statusesOf(results: Readonly<Record<string, PlanCriterionResult>>): Record<string, PlanCriterionStatus> {
  const statuses: Record<string, PlanCriterionStatus> = {};
  for (const [id, result] of Object.entries(results)) statuses[id] = result.status;
  return statuses;
}

/**
 * The oldest unclaimed request, made runnable: its own working directory is the evidence's home, so this never reads the
 * Ticket record's current dir (a later Assignment's value must not judge this one).
 */
export function claimOf(record: { readonly planJudgements?: Readonly<Record<string, PlanJudgement>> }): PlanJudgement | undefined {
  const next = Object.values(record.planJudgements ?? {})
    .filter((judgement) => judgement.status === "requested")
    .sort((a, b) => a.assignment - b.assignment)[0];
  return next === undefined ? undefined : { ...(JSON.parse(JSON.stringify(next)) as PlanJudgement), status: "running" };
}

async function claim(rt: Runtime, ticketId: string): Promise<PlanJudgement | undefined> {
  return rt.lock(ticketId, () =>
    rt.harness.commit(async (tx) => {
      const record = await tx.doc(TicketRecordDoc, ticketId, null);
      if (record.ticketId === "") return undefined;
      const next = claimOf(record);
      if (next === undefined) return undefined;
      record.planJudgements = { ...record.planJudgements, [String(next.assignment)]: next };
      return next;
    }, CTX),
  );
}

async function settle(rt: Runtime, ticketId: string, judged: PlanJudgement, results: Record<string, PlanCriterionResult>): Promise<void> {
  // A crash here leaves the claim `running`; the boot reconcile records it `interrupted` and never re-runs the commands.
  await rt.failpoint("judge.after-run");
  await rt.lock(ticketId, () =>
    rt.harness.commit(async (tx) => {
      const record = await tx.doc(TicketRecordDoc, ticketId, null);
      const current = record.planJudgements?.[String(judged.assignment)];
      if (current === undefined || current.status !== "running" || current.rev !== judged.rev) return;
      const at = rt.now();
      record.planJudgements = { ...record.planJudgements, [String(judged.assignment)]: { ...current, status: "done", results } };
      const card = record.plan;
      const ledger = await tx.doc(PlanLedgerDoc, ticketId, null);
      ledger.ticketId = ticketId;
      ledger.entries = [...ledger.entries, { rev: judged.rev, at, from: card?.state ?? "none", to: card?.state ?? "none", by: "auto", assignment: judged.assignment, criteria: statusesOf(results) }];
      // The verdict is history for this Assignment. The card takes its statuses only while it still holds that revision
      // and no later Assignment has started (a Resume resets them for its own ready Report).
      if (card === undefined || card.rev !== judged.rev || record.generations !== judged.assignment) return;
      record.plan = {
        ...card,
        criteria: card.criteria.map((criterion) => {
          const result = results[criterion.id];
          return result === undefined ? criterion : { ...criterion, status: result.status };
        }),
      };
    }, CTX),
  );
}

/** Runs every requested judgement for one Ticket, oldest Assignment first. Safe to call when there is none. */
export async function processJudgements(rt: Runtime, ticketId: string): Promise<void> {
  for (;;) {
    const claimed = await claim(rt, ticketId);
    if (claimed === undefined) return;
    const results: Record<string, PlanCriterionResult> = {};
    for (const criterion of claimed.criteria) results[criterion.id] = await judgeCriterion(criterion, claimed.workingDir);
    await settle(rt, ticketId, claimed, results);
  }
}

/**
 * The boot reconcile: a request no process claimed runs now; a claim whose process died is recorded `interrupted`, with
 * the reason, because its commands may have had side effects and are never repeated automatically.
 */
export async function reconcileJudgements(
  rt: Runtime,
  records: readonly TicketRecord[],
  // The continuation a settled verdict runs after a crash (plan-owner's settleHeld, injected so this store does not import
  // the module that delivers: deliver.ts -> place.ts -> this file would close a cycle).
  settle: (rt: Runtime, ticketId: string, assignment: number) => Promise<unknown>,
): Promise<void> {
  for (const record of records) {
    const ticketId = inputOf(record).ticketId;
    // Read first: an open whose Tickets have no judgement leaves the storage as it was.
    const snapshot = await rt.harness.snapshot(TicketRecordDoc, ticketId, CTX);
    const entries = Object.values(snapshot?.planJudgements ?? {});
    if (entries.some((judgement) => judgement.status === "running")) {
      await rt.lock(ticketId, () =>
        rt.harness.commit(async (tx) => {
          const doc = await tx.doc(TicketRecordDoc, ticketId, null);
          const running = Object.values(doc.planJudgements ?? {}).filter((judgement) => judgement.status === "running");
          if (running.length === 0) return;
          const next = { ...doc.planJudgements };
          for (const judgement of running) {
            next[String(judgement.assignment)] = { ...judgement, status: "interrupted", detail: "the process stopped while the checks ran; the commands are not repeated automatically" };
          }
          doc.planJudgements = next;
        }, CTX),
      );
    }
    // A settled verdict whose completion never committed (a crash between the verdict and the result) finishes from
    // storage; a requested one runs first and its completion follows the same chain, so a dead Report call is completed
    // once, by this pass, instead of leaving the period open with a met card.
    const settled = (await rt.harness.snapshot(TicketRecordDoc, ticketId, CTX))?.planJudgements ?? {};
    const state = await rt.harness.snapshot(TicketStateDoc, record.id as TaskId, CTX);
    if (state !== undefined && state.result === null) {
      for (const judgement of Object.values(settled)) {
        if ((judgement.status === "done" || judgement.status === "interrupted") && judgement.seq !== undefined && state.latestReport?.seq === judgement.seq) {
          rt.background(settle(rt, ticketId, judgement.assignment).then(() => undefined));
        }
      }
    }
    for (const judgement of Object.values(settled)) {
      if (judgement.status !== "requested") continue;
      // Start the runner under a managed lifetime, never waiting for it: a slow check must not delay the open, and a
      // graceful close still settles it. The completion continuation is part of the same lifetime (P2b).
      rt.background(processJudgements(rt, ticketId).then(() => settle(rt, ticketId, judgement.assignment)).then(() => undefined));
    }
  }
}
