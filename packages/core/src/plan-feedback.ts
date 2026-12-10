import type { PlanCriterionFeedback } from "./api.ts";

/** The same check and observed evidence reach the Executor and the person handling the Inbox question. */
export function formatPlanFeedback(items: readonly PlanCriterionFeedback[]): string {
  return items.map((item) => `${item.id} (${item.text}): ${item.detail}; check: ${JSON.stringify(item.check)}`).join("\n");
}
