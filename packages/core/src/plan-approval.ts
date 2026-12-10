import { copyJson } from "@earendil-works/chord/json";
import type { TaskId, Tx } from "@earendil-works/pi-durable";
import type { PlanApproval, PlanDecisionInput, PlanDecisionResult, PlanOrigin, PlanState, PlanValue, PlanView } from "./api.ts";
import { CTX } from "./ctx.ts";
import { PlanDoc, PlanIndexDoc, PlanLedgerDoc, TicketIndexDoc, TicketRecordDoc } from "./docs.ts";
import { CoreError } from "./errors.ts";
import { consumeHeldIn } from "./hold.ts";
import { decidedPlan, planRecordMove, planTargetState, samePlan, samePlanRecord, validatePlan, weakenedBy, type PlanWriteInput } from "./plan.ts";
import type { Runtime } from "./runtime-context.ts";
import { inputOf } from "./ticket-lookup.ts";

/** The plan tool's arguments: the card fields plus the revision and the standalone state a write may name. */
export type PlanToolArgs = PlanWriteInput & { readonly rev?: number | undefined; readonly state?: "draft" | "proposed" | undefined };

const checked = (input: PlanDecisionInput): PlanDecisionInput => {
  if (
    (input.source !== "plan" && input.source !== "ticket") ||
    (input.decision !== "approve" && input.decision !== "reject") ||
    typeof input.id !== "string" ||
    input.id.trim() === "" ||
    typeof input.rev !== "number" ||
    !Number.isInteger(input.rev) ||
    input.rev < 1
  ) {
    throw new CoreError("invalid_input", "planDecision: source (plan or ticket), id, the rev the person saw, and decision (approve or reject) are required");
  }
  return { ...input, id: input.id.trim() };
};

/**
 * The plan tool's write, either way. A standalone plan exists so create_ticket can name it; a Ticket's revision is the
 * card Main attaches to a running Ticket. Both decide through plan.ts and store one revision; neither reads the record
 * twice, and the Ticket write consumes the held Resumes its approved card covers in the same transaction.
 */
export async function writeStandalonePlan(
  tx: Tx,
  input: { readonly planId: string; readonly planIdGiven: boolean; readonly args: PlanToolArgs; readonly approval: PlanApproval; readonly at: number; readonly origin?: PlanOrigin },
): Promise<{ readonly planId: string; readonly rev: number; readonly state: PlanState; readonly changed: boolean }> {
  const index = await tx.doc(PlanIndexDoc);
  const doc = await tx.doc(PlanDoc, input.planId, null);
  const exists = doc.planId !== "";
  if (input.planIdGiven && !exists) throw new CoreError("invalid_input", `plan: no plan ${input.planId}`);
  if (!exists) index.planIds = [...index.planIds, input.planId];
  const draft = validatePlan(input.args, "");
  const target = planTargetState(input.args.state ?? "proposed", input.approval);
  // The origin is part of the revision: an unchanged card keeps the origin it was written with, and a write that would
  // change it is a change (it needs the rev and becomes a new revision).
  const sameOrigin = input.origin === undefined || JSON.stringify(doc.origin ?? null) === JSON.stringify(input.origin);
  if (exists && samePlanRecord(doc, draft, target, input.approval) && sameOrigin) {
    return { planId: input.planId, rev: doc.rev, state: doc.state, changed: false };
  }
  // A changing replacement names the revision it read; a write that stores nothing needs none.
  if (exists && input.args.rev !== doc.rev) throw new CoreError("invalid_input", `plan: the card is at rev ${doc.rev}; pass rev ${doc.rev} to replace it`);
  const next = planRecordMove(exists ? doc : undefined, draft, {
    planId: input.planId,
    approval: input.approval,
    state: input.args.state ?? "proposed",
    at: input.at,
    by: "main",
  });
  Object.assign(doc, next);
  // A revision without a request in this turn (a later rewrite) keeps the origin it had: the origin belongs to the rev.
  if (input.origin !== undefined) doc.origin = input.origin;
  return { planId: input.planId, rev: next.rev, state: next.state, changed: true };
}

export type TicketCardWrite = {
  readonly args: PlanToolArgs;
  readonly approval: PlanApproval;
  readonly at: number;
};

/**
 * The one place a Ticket's card is confirmed, whether Main wrote it with the plan tool or the workspace approved it
 * automatically. A weakening revision, or any revision with approval on, is proposed and waits for a person; an applying
 * one becomes the card and, in the same commit, consumes the oldest held Resume it promises — never while the current
 * Assignment is still open, and never over a stopped Ticket.
 */
export async function writeTicketCard(
  rt: Runtime,
  tx: Tx,
  ticketId: string,
  write: TicketCardWrite,
): Promise<{ readonly rev: number; readonly state: PlanState; readonly changed: boolean }> {
  const record = await tx.doc(TicketRecordDoc, ticketId, null);
  if (record.ticketId === "" || record.latestTaskId === 0) throw new CoreError("unknown_ticket", `plan: no Ticket ${ticketId}`);
  const task = await tx.task(record.latestTaskId as TaskId);
  const ledger = await tx.doc(PlanLedgerDoc, ticketId, null);
  const draft = validatePlan(write.args, task === undefined ? "" : inputOf(task).brief);
  const current = record.plan;
  const proposal = record.planProposal;
  const to: PlanState = (current !== undefined && weakenedBy(current, draft)) || write.approval === "on" ? "proposed" : "approved";
  if (current !== undefined && samePlan(current, draft, to, write.approval)) return { rev: current.rev, state: current.state, changed: false };
  if (proposal !== undefined && samePlan(proposal, draft, to, write.approval)) return { rev: proposal.rev, state: proposal.state, changed: false };
  // The expected rev is the identity of what the screen shows (the current proposal, else the card); a rejected proposal
  // is gone from the record but its number is spent, so allocation starts after the highest rev the ledger ever named.
  const expected = proposal?.rev ?? current?.rev ?? 0;
  if (expected > 0 && write.args.rev !== expected) throw new CoreError("invalid_input", `plan: the card is at rev ${expected}; pass rev ${expected} to replace it`);
  const assigned = ledger.entries.reduce((highest, entry) => Math.max(highest, entry.rev), 0);
  const rev = Math.max(expected, assigned) + 1;
  const card: PlanValue = {
    ...draft,
    rev,
    state: to,
    approval: write.approval,
    ...(to === "approved" ? { approvedAt: write.at, approvedBy: "auto" as const } : {}),
  };
  if (to === "approved") {
    record.plan = card;
    record.planProposal = undefined;
  } else {
    record.planProposal = card;
  }
  ledger.ticketId = ticketId;
  ledger.entries = [...ledger.entries, { rev, at: write.at, from: current?.state ?? "none", to, by: to === "approved" ? "auto" : "main", assignment: record.generations }];
  if (to === "approved") await consumeHeldIn(rt, tx, record, task);
  return { rev, state: to, changed: true };
}

/**
 * A person's decision, from the console or the planDecision API. It only moves a proposal that already exists; an
 * approval puts that revision in force, drops the proposal, and consumes the held Resume it promises in the same commit.
 */
export async function decidePlan(
  rt: Runtime,
  tx: Tx,
  input: { readonly source: "plan" | "ticket"; readonly id: string; readonly rev: number; readonly decision: "approve" | "reject"; readonly at: number },
): Promise<{ readonly planId: string; readonly rev: number; readonly state: PlanState }> {
  if (input.source === "plan") {
    const doc = await tx.doc(PlanDoc, input.id, null);
    if (doc.planId === "") throw new CoreError("invalid_input", `planDecision: no plan ${input.id}`);
    // The person decided the revision the screen showed: a card that moved, or was already decided, is not that one.
    if (doc.rev !== input.rev) throw new CoreError("invalid_input", `planDecision: the plan is at rev ${doc.rev}; the decision named rev ${input.rev}`);
    const next = decidedPlan(doc, input.decision, input.at);
    Object.assign(doc, next);
    // A standalone plan exists for Main to open a Ticket from it; the person's decision must reach Main without the
    // person saying anything more. The admission is in this same commit (durable across a restart): Main wakes and calls
    // create_ticket with the planId — the core never opens the Ticket itself.
    const args = input.decision === "approve" && doc.origin !== undefined ? createTicketArgsOf(input.id, doc.origin) : undefined;
    await rt.root.admit(tx, {
      type: "input",
      content: planDecisionText(input.id, next.rev, input.decision, args),
      requestId: `plan:${input.id}:${next.rev}:${input.decision}`,
      whenBusy: "followUp",
      onAbort: "keep",
      entry: { kind: "pivot.plan", data: { planId: input.id, rev: next.rev, decision: input.decision, state: next.state, ...(args === undefined ? {} : { args }) } },
    });
    return { planId: input.id, rev: next.rev, state: next.state };
  }
  const record = await tx.doc(TicketRecordDoc, input.id, null);
  if (record.ticketId === "" || record.planProposal === undefined) throw new CoreError("invalid_input", `planDecision: ticket ${input.id} has no proposed card`);
  if (record.planProposal.rev !== input.rev) throw new CoreError("invalid_input", `planDecision: the proposal is at rev ${record.planProposal.rev}; the decision named rev ${input.rev}`);
  const proposal = decidedPlan(record.planProposal, input.decision, input.at);
  // Reads first: the current period decides whether a held Resume can start now, so load it before any write.
  const latest = input.decision === "approve" && record.latestTaskId !== 0 ? await tx.task(record.latestTaskId as TaskId) : undefined;
  const ledger = await tx.doc(PlanLedgerDoc, input.id, null);
  if (input.decision === "approve") record.plan = proposal;
  record.planProposal = undefined;
  ledger.ticketId = input.id;
  ledger.entries = [...ledger.entries, { rev: proposal.rev, at: input.at, from: "proposed", to: proposal.state, by: "owner", assignment: record.generations }];
  if (input.decision === "approve") await consumeHeldIn(rt, tx, record, latest);
  return { planId: input.id, rev: proposal.rev, state: proposal.state };
}

// The exact create_ticket arguments a standalone plan's approval hands Main: saved with the card at write time, so a Main
// that lost its context (compaction, a restart) still opens the Ticket the person approved.
function createTicketArgsOf(planId: string, origin: PlanOrigin): { readonly planId: string; readonly triggerRef: string; readonly brief: string; readonly workspace?: PlanOrigin["workspace"] } {
  return { planId, triggerRef: origin.triggerRef, brief: origin.brief, ...(origin.workspace === undefined ? {} : { workspace: origin.workspace }) };
}

// The line Main reads when a person decides a standalone plan: what happened, and what it should do about it. With the
// saved origin, the create_ticket arguments are given as one JSON line — nothing is left to Main's memory.
function planDecisionText(planId: string, rev: number, decision: "approve" | "reject", args?: { readonly planId: string; readonly triggerRef: string; readonly brief: string; readonly workspace?: PlanOrigin["workspace"] }): string {
  if (decision !== "approve") return `[plan ${planId} rev ${rev} rejected] The person rejected this plan. Do not open a Ticket from it; if the request still stands, write a new plan and tell the person what changed.`;
  if (args === undefined) return `[plan ${planId} rev ${rev} approved] The person approved this plan. Open its Ticket now: call create_ticket with planId "${planId}" and the brief the plan was written for; do not ask the person to repeat it.`;
  return [
    `[plan ${planId} rev ${rev} approved] The person approved this plan. Open its Ticket now with exactly these create_ticket arguments, saved with the plan: ${JSON.stringify(args)}`,
    "Do not ask the person to repeat the request; do not rewrite the brief from memory.",
  ].join("\n");
}

/**
 * A person's decision on a pending plan: a standalone plan waiting at the create gate, or a Ticket's proposed card change.
 * Approving a Ticket proposal puts that revision in force and drops the proposal; rejecting drops it. Both are the same
 * person action the console's approval list sends, and neither changes the revision number of the card itself.
 */
export async function planDecision(rt: Runtime, raw: PlanDecisionInput): Promise<PlanDecisionResult> {
  const input = checked(raw);
  return rt.lock(`plan:${input.id}`, async () => {
    await rt.failpoint("planDecision.before-commit");
    const result = await rt.harness.commit((tx) => decidePlan(rt, tx, { ...input, at: rt.now() }), CTX);
    await rt.failpoint("planDecision.after-commit");
    return result;
  });
}

/**
 * Plans waiting for a person: standalone proposals (the create gate) and Ticket card proposals, newest change first.
 *
 * Each card leaves this read as a plain JSON tree. The transaction's drafts settle when the commit returns, and a value
 * still pointing into one throws `Cannot use a settled overlay` on the next property read — which is the JSON.stringify
 * of the HTTP answer, so a waiting card would turn `/api/plans` into a 500. Copying while the commit is open is what
 * makes the answer ordinary data.
 */
export async function pendingPlans(rt: Runtime): Promise<readonly PlanView[]> {
  return rt.harness.commit(async (tx) => {
    const views: PlanView[] = [];
    const plans = await tx.doc(PlanIndexDoc);
    for (const planId of plans.planIds) {
      const plan = await tx.doc(PlanDoc, planId, null);
      if (plan.planId === "" || plan.state !== "proposed") continue;
      const at = plan.ledger.at(-1)?.at ?? 0;
      views.push(plain({ ...cardOf(plan), source: "plan", planId, updatedAt: at }));
    }
    const tickets = await tx.doc(TicketIndexDoc);
    for (const ticketId of tickets.ticketIds) {
      const record = await tx.doc(TicketRecordDoc, ticketId, null);
      const proposal = record.planProposal;
      if (proposal !== undefined && proposal.state === "proposed") {
        const ledger = await tx.doc(PlanLedgerDoc, ticketId, null);
        const at = ledger.entries.at(-1)?.at ?? 0;
        views.push(plain({ ...proposal, source: "ticket", ticketId, updatedAt: at }));
      }
      // An approved card whose one held ready Report waits for its owner: the person judges that attempt's criteria on
      // this card. Only the record's active hold is read, never a past judgement's leftovers.
      const card = record.plan;
      const hold = record.planHold;
      if (card === undefined || card.state !== "approved" || hold === undefined || hold.criteria.length === 0) continue;
      const awaiting = hold.criteria.map((id) => ({ id, assignment: hold.assignment, rev: hold.rev, seq: hold.seq }));
      views.push(plain({ ...cardOf(card), source: "ticket", ticketId, updatedAt: hold.at, awaiting }));
    }
    return views.sort((a, b) => b.updatedAt - a.updatedAt);
  }, CTX);
}

/** A view as plain JSON, taken while the commit that read it is still open (see `pendingPlans`). */
function plain<T>(view: T): T {
  return copyJson(view, { omitUndefinedProperties: true }) as T;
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
    ...(plan.origin === undefined ? {} : { origin: plan.origin }),
  };
}
