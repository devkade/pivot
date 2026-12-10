// The plan's approval: with `planApproval` on (the default) a Ticket created with a plan waits in the `approval`
// status until a person decides the revision on screen. Approving starts the first period in the same commit; rejecting
// records the reason and wakes Main, which writes a new plan for the same Ticket with the `plan` tool. The plan never
// changes after approval: a plan that turns out wrong ends the Ticket and Main opens a new one with a new plan.
import type { PendingPlanView, PlanInput, Plan, PlanDecisionInput, PlanDecisionResult } from "./api.ts";
import { CTX } from "./ctx.ts";
import { TicketIndexDoc, TicketRecordDoc } from "./docs.ts";
import { CoreError } from "./errors.ts";
import { createFirstPeriod } from "./period.ts";
import { nextPlan, samePlan, validatePlan } from "./plan.ts";
import type { Runtime } from "./runtime-context.ts";
import { displayIdOf } from "./slug.ts";


const checked = (input: PlanDecisionInput): PlanDecisionInput => {
  if (
    typeof input?.ticketId !== "string" ||
    input.ticketId.trim() === "" ||
    typeof input.rev !== "number" ||
    !Number.isInteger(input.rev) ||
    input.rev < 1 ||
    (input.decision !== "approve" && input.decision !== "reject") ||
    (input.reason !== undefined && typeof input.reason !== "string")
  ) {
    throw new CoreError("invalid_input", "planDecision: ticketId, the rev the person saw, and decision (approve or reject) are required");
  }
  if (input.decision === "reject" && (input.reason ?? "").trim() === "") {
    throw new CoreError("invalid_input", "planDecision: a reject needs the reason Main is told");
  }
  return { ...input, ticketId: input.ticketId.trim(), ...(input.reason === undefined ? {} : { reason: input.reason.trim() }) };
};

// The line Main reads after a rejection: what to write, and for which Ticket.
function rejectedText(ticketId: string, displayId: string, rev: number, reason: string): string {
  return [
    `[plan rejected] ticket ${displayId} rev ${rev}: ${reason}`,
    `Write a new plan for the same Ticket with plan (ticketId ${ticketId}): fix what the person rejected. Do not open a new Ticket; it has not started.`,
  ].join("\n");
}

/**
 * A person's decision on a Ticket's waiting plan. Approving starts the first period in the same commit (no window where
 * the Ticket is approved and idle); rejecting records the reason and wakes Main to write a new plan. Both are bound to the
 * revision the person saw: a plan that moved is refused.
 */
export async function planDecision(rt: Runtime, raw: PlanDecisionInput): Promise<PlanDecisionResult> {
  const input = checked(raw);
  return rt.lock(input.ticketId, async () => {
    await rt.failpoint("planDecision.before-commit");
    const result = await rt.harness.commit(async (tx): Promise<PlanDecisionResult> => {
      const record = await tx.doc(TicketRecordDoc, input.ticketId, null);
      if (record.ticketId === "") throw new CoreError("unknown_ticket", `planDecision: no Ticket ${input.ticketId}`);
      const plan = record.plan;
      if (plan === undefined) throw new CoreError("invalid_input", "planDecision: this Ticket has no plan");
      if (plan.state === "cancelled") throw new CoreError("invalid_input", "planDecision: this Ticket was stopped");
      if (plan.rev !== input.rev) throw new CoreError("invalid_input", `planDecision: the plan is at rev ${plan.rev}; the person saw rev ${input.rev}`);
      const state = input.decision === "approve" ? "approved" : "rejected";
      if (plan.state === state) return { ticketId: input.ticketId, rev: plan.rev, state };
      if (plan.state !== "pending") throw new CoreError("invalid_input", `planDecision: the plan is ${plan.state}`);
      const at = rt.now();
      if (input.decision === "reject") {
        record.plan = { ...plan, state: "rejected", rejectedAt: at, rejectedReason: input.reason };
        const start = record.pendingStart;
        const display = start === undefined ? input.ticketId : displayIdOf(input.ticketId, start.slug ?? "");
        await rt.root.admit(tx, {
          type: "input",
          content: rejectedText(input.ticketId, display, plan.rev, input.reason ?? ""),
          requestId: `plan:${input.ticketId}:${plan.rev}:reject`,
          whenBusy: "followUp",
          onAbort: "keep",
          entry: { kind: "pivot.plan", data: { ticketId: input.ticketId, rev: plan.rev, decision: "reject", state: "rejected" } },
        });
        return { ticketId: input.ticketId, rev: plan.rev, state: "rejected" };
      }
      const start = record.pendingStart;
      if (start === undefined) throw new CoreError("invalid_input", "planDecision: this Ticket has no start to approve");
      record.plan = { ...plan, state: "approved", approvedAt: at };
      record.pendingStart = undefined;
      await createFirstPeriod(rt, tx, {
        ticketId: input.ticketId,
        source: start.source,
        triggerId: start.triggerId,
        index: start.index,
        startThread: start.startThread,
        brief: start.brief,
        ...(start.openingTask === undefined ? {} : { openingTask: start.openingTask }),
        ...(start.slug === undefined ? {} : { slug: start.slug }),
        ...(start.executor === undefined ? {} : { executor: start.executor }),
        ...(start.workspace === undefined ? {} : { workspace: start.workspace }),
        prev: null,
        lane: null,
        base: 0,
        resume: null,
      });
      return { ticketId: input.ticketId, rev: plan.rev, state: "approved" };
    }, CTX);
    await rt.failpoint("planDecision.after-commit");
    return result;
  });
}

/**
 * Main's new plan after a rejection, before the Ticket starts. Each rejected-plan rewrite opens a new internal revision;
 * an identical pending write stores nothing. A started Ticket's plan is fixed.
 */
export async function writePlan(rt: Runtime, ticketId: string, input: PlanInput): Promise<{ readonly rev: number; readonly state: Plan["state"] }> {
  if (typeof ticketId !== "string" || ticketId.trim() === "") throw new CoreError("invalid_input", "plan: ticketId is required");
  ticketId = ticketId.trim();
  const draft = validatePlan(input);
  return rt.lock(ticketId, async () => {
    await rt.failpoint("plan.before-commit");
    const result = await rt.harness.commit(async (tx) => {
      const record = await tx.doc(TicketRecordDoc, ticketId, null);
      if (record.ticketId === "") throw new CoreError("unknown_ticket", `plan: no Ticket ${ticketId}`);
      if (record.plan?.state === "cancelled") throw new CoreError("invalid_input", "plan: this Ticket was stopped");
      if (record.latestTaskId !== 0 || record.plan?.state === "approved") throw new CoreError("invalid_input", "plan: this Ticket already started; its plan is fixed");
      const current = record.plan;
      if (current?.state === "pending" && samePlan(current, draft)) return { rev: current.rev, state: current.state };
      const plan = nextPlan(current, draft);
      record.plan = plan;
      return { rev: plan.rev, state: plan.state };
    }, CTX);
    await rt.failpoint("plan.after-commit");
    return result;
  });
}

/** The plans waiting for a person: the console's approval list. Newest change first. */
export async function pendingPlans(rt: Runtime): Promise<readonly PendingPlanView[]> {
  const views: PendingPlanView[] = [];
  const index = await rt.harness.snapshot(TicketIndexDoc, CTX);
  for (const ticketId of index?.ticketIds ?? []) {
    const record = await rt.harness.snapshot(TicketRecordDoc, ticketId, CTX);
    if (record === undefined) continue;
    const plan = record?.plan;
    if (plan === undefined || plan.state !== "pending") continue;
    const start = record.pendingStart;
    views.push({ ...structuredClone(plan), ticketId, displayId: start === undefined ? ticketId : displayIdOf(ticketId, start.slug ?? ""), title: start === undefined ? ticketId : start.brief });
  }
  return views;
}
