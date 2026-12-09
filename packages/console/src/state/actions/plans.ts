// A person's decision on a waiting plan card: approve applies the revision, reject drops it. The core's planDecision
// checks who may decide and what is pending; this only sends the choice and refreshes the list it came from.

import type { PlanCard } from "../types.ts";
import { announce } from "./connection.ts";
import { message, type Context } from "./context.ts";
import { refreshPlans, refreshTickets } from "./lists.ts";

export function planActions(ctx: Context) {
  return {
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
  };
}
