import type { PlanDecisionInput, PlanDecisionResult, PlanValue, PlanView } from "./api.ts";
import { CTX } from "./ctx.ts";
import { PlanDoc, PlanIndexDoc, PlanLedgerDoc, TicketIndexDoc, TicketRecordDoc } from "./docs.ts";
import { CoreError } from "./errors.ts";
import { resumeHeld } from "./hold.ts";
import { decidedPlan } from "./plan.ts";
import type { Runtime } from "./runtime-context.ts";

const checked = (input: PlanDecisionInput): PlanDecisionInput => {
  if ((input.source !== "plan" && input.source !== "ticket") || input.decision !== "approve" && input.decision !== "reject" || typeof input.id !== "string" || input.id.trim() === "") {
    throw new CoreError("invalid_input", "planDecision: source (plan or ticket), id and decision (approve or reject) are required");
  }
  return { ...input, id: input.id.trim() };
};

/**
 * A person's decision on a pending plan: a standalone plan waiting at the create gate, or a Ticket's proposed card change.
 * Approving a Ticket proposal puts that revision in force and drops the proposal; rejecting drops it. Both are the same
 * person action the console's approval list sends, and neither changes the revision number of the card itself.
 */
export async function planDecision(rt: Runtime, raw: PlanDecisionInput): Promise<PlanDecisionResult> {
  const input = checked(raw);
  const result = await rt.lock(`plan:${input.id}`, () =>
    rt.harness.commit(async (tx) => {
      if (input.source === "plan") {
        const doc = await tx.doc(PlanDoc, input.id, null);
        if (doc.planId === "") throw new CoreError("invalid_input", `planDecision: no plan ${input.id}`);
        const next = decidedPlan(doc, input.decision, rt.now());
        Object.assign(doc, next);
        return { planId: input.id, state: next.state };
      }
      const record = await tx.doc(TicketRecordDoc, input.id, null);
      if (record.ticketId === "" || record.planProposal === undefined) throw new CoreError("invalid_input", `planDecision: ticket ${input.id} has no proposed card`);
      const proposal = decidedPlan(record.planProposal, input.decision, rt.now());
      if (input.decision === "approve") record.plan = proposal;
      record.planProposal = undefined;
      const ledger = await tx.doc(PlanLedgerDoc, input.id, null);
      ledger.ticketId = input.id;
      ledger.entries = [...ledger.entries, { rev: proposal.rev, at: rt.now(), from: "proposed", to: proposal.state, by: "owner", assignment: record.generations }];
      return { planId: input.id, state: proposal.state };
    }, CTX),
  );
  // Approving a revision may be what a held Resume waited for; a goal that still does not match leaves it held.
  if (input.source === "ticket" && result.state === "approved") await resumeHeld(rt, input.id);
  return result;
}

/** Plans waiting for a person: standalone proposals (the create gate) and Ticket card proposals, newest change first. */
export async function pendingPlans(rt: Runtime): Promise<readonly PlanView[]> {
  return rt.harness.commit(async (tx) => {
    const views: PlanView[] = [];
    const plans = await tx.doc(PlanIndexDoc);
    for (const planId of plans.planIds) {
      const plan = await tx.doc(PlanDoc, planId, null);
      if (plan.planId === "" || plan.state !== "proposed") continue;
      const at = plan.ledger.at(-1)?.at ?? 0;
      views.push({ ...cardOf(plan), source: "plan", planId, updatedAt: at });
    }
    const tickets = await tx.doc(TicketIndexDoc);
    for (const ticketId of tickets.ticketIds) {
      const record = await tx.doc(TicketRecordDoc, ticketId, null);
      const proposal = record.planProposal;
      if (proposal === undefined || proposal.state !== "proposed") continue;
      const ledger = await tx.doc(PlanLedgerDoc, ticketId, null);
      const at = ledger.entries.at(-1)?.at ?? 0;
      views.push({ ...proposal, source: "ticket", ticketId, updatedAt: at });
    }
    return views.sort((a, b) => b.updatedAt - a.updatedAt);
  }, CTX);
}

function cardOf(plan: PlanValue): PlanValue {
  return {
    rev: plan.rev,
    state: plan.state,
    approval: plan.approval,
    title: plan.title,
    goal: plan.goal,
    inputs: [...plan.inputs],
    deliverables: plan.deliverables.map((item) => ({ ...item })),
    stop: plan.stop,
    criteria: plan.criteria.map((criterion) => ({ ...criterion })),
    nonGoals: [...plan.nonGoals],
    assumptions: [...plan.assumptions],
    risks: [...plan.risks],
    verification: plan.verification.map((item) => ({ ...item })),
    ...(plan.approvedAt === undefined ? {} : { approvedAt: plan.approvedAt }),
    ...(plan.approvedBy === undefined ? {} : { approvedBy: plan.approvedBy }),
  };
}
