// What a person does with a waiting plan card: open it in the body pane, close it, and decide it. Approve applies the
// revision, reject drops it. The core's planDecision checks who may decide and what is pending; this only sends the
// choice and refreshes the list it came from.
//
// A card is not a view: it has no conversation and no URL, so opening one leaves the view and the body tabs as they were
// and the shells draw the card in the body instead. It is kept here rather than in a shell, so the phone and the desktop
// open the same card.

import { samePlan } from "../inbox.ts";
import type { PlanCard } from "../types.ts";
import { announce } from "./connection.ts";
import { message, type Context } from "./context.ts";
import { refreshPlans, refreshTickets } from "./lists.ts";

export function planActions(ctx: Context) {
  const { state, store } = ctx;
  return {
    /** Opens `plan` in the body pane, whichever shell is mounted. The phone's list lies over the body, so it closes with
     * the row that was picked; the desktop's narrow overlay closes the same way. */
    openPlan(plan: PlanCard): void {
      if (samePlan(state.planOpen, plan)) {
        // Picking the row whose card is already open still closes the phone's list, which lies over the body.
        if (state.phoneList) {
          state.phoneList = false;
          store.emit("frame");
        }
        return;
      }
      state.planOpen = plan;
      state.phoneList = false;
      store.emit("plans");
      store.emit("frame");
    },
    /** Takes the opened card off the body pane, leaving the view underneath exactly as it was. */
    closePlan(): void {
      if (state.planOpen === undefined) return;
      state.planOpen = undefined;
      store.emit("plans");
    },
    async decidePlan(plan: PlanCard, decision: "approve" | "reject"): Promise<void> {
      const id = plan.source === "plan" ? plan.planId : plan.ticketId;
      if (id === undefined) return;
      try {
        const result = await ctx.client.post<{ rev?: number }>(`/api/plans/decision`, { source: plan.source, id, rev: plan.rev, decision });
        announce(ctx, decision === "approve" ? `계획 rev ${result.rev ?? plan.rev} 승인` : `계획 rev ${result.rev ?? plan.rev} 거절`);
        await refreshPlans(ctx);
        await refreshTickets(ctx);
      } catch (error) {
        announce(ctx, message(error));
      }
    },
    /** A person's judgement of one owner criterion on the held attempt; the core closes the question and continues. */
    async decideCriterion(plan: PlanCard, held: NonNullable<PlanCard["awaiting"]>[number], decision: "confirm" | "reject", reason?: string): Promise<void> {
      if (plan.ticketId === undefined) return;
      try {
        const result = await ctx.client.post<{ status?: string; outcome?: string }>(`/api/plans/criterion`, {
          ticketId: plan.ticketId,
          assignment: held.assignment,
          rev: held.rev,
          seq: held.seq,
          criterionId: held.id,
          decision,
          ...(reason === undefined ? {} : { reason }),
        });
        announce(ctx, decision === "confirm" ? `기준 ${held.id} 확인` : `기준 ${held.id} 거절${result.outcome === "returned" ? " · Executor에 반환" : ""}`);
        await refreshPlans(ctx);
        await refreshTickets(ctx);
      } catch (error) {
        announce(ctx, message(error));
      }
    },
  };
}
