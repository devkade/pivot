// The approval panel: every plan card waiting for a person, with the card's goal and criteria count and one decision.
// A standalone plan unblocks create_ticket; a Ticket's proposal changes what completion is measured against. The list is
// read with the Ticket list (GET /api/plans), and a decision is POST /api/plans/decision.

import { useState } from "react";
import { useStore } from "../lib/hooks.ts";
import type { PlanCard } from "../state/types.ts";

const ACTION = "rounded-sm border border-line px-1.5 font-mono text-xs leading-5 hover:border-ink disabled:opacity-50";

export function PlanList() {
  const { state, actions } = useStore("plans");
  const [busy, setBusy] = useState<string>();
  if (state.plans.length === 0) return null;
  const decide = async (plan: PlanCard, decision: "approve" | "reject") => {
    setBusy(`${plan.planId ?? plan.ticketId}:${decision}`);
    try {
      await actions.decidePlan(plan, decision);
    } finally {
      setBusy(undefined);
    }
  };
  return (
    <section className="plan-list mx-2 mt-2 flex flex-none flex-col gap-1" aria-label="승인 대기 계획">
      <h2 className="mx-2 font-mono text-xs leading-auto text-warn">승인 대기 계획 {state.plans.length}</h2>
      {state.plans.map((plan) => {
        const id = plan.planId ?? plan.ticketId ?? String(plan.rev);
        const where = plan.source === "ticket" ? `티켓 ${plan.ticketId}` : "새 티켓";
        return (
          <div key={`${plan.source}:${id}:${plan.rev}`} className="plan-row mx-1 rounded-sm border border-line px-2 py-1" data-plan-id={id}>
            <p className="plan-title truncate text-sm text-ink" title={plan.goal}>
              {plan.title}
            </p>
            <p className="plan-goal mt-0.5 line-clamp-2 text-xs text-mute">{plan.goal}</p>
            <p className="plan-meta mt-1 font-mono text-xs leading-auto text-faint">
              rev {plan.rev} · {where} · 기준 {plan.criteria.length}
            </p>
            <details className="plan-details mt-1 text-xs text-mute">
              <summary className="cursor-pointer font-mono text-xs leading-auto text-faint">카드 내용</summary>
              <p className="mt-1">산출물: {plan.deliverables.map((item) => item.path).join(", ")}</p>
              <ul className="mt-1 flex flex-col gap-0.5">
                {plan.criteria.map((criterion) => (
                  <li key={criterion.id}>
                    {criterion.id} ({criterion.kind}) {criterion.required === false ? "선택" : "필수"}: {criterion.statement}
                  </li>
                ))}
              </ul>
              <p className="mt-1">정지: {plan.stop}</p>
            </details>
            <div className="mt-1 flex gap-1">
              <button type="button" className={`${ACTION} text-ok`} disabled={busy !== undefined} onClick={() => void decide(plan, "approve")}>
                승인
              </button>
              <button type="button" className={`${ACTION} text-mute`} disabled={busy !== undefined} onClick={() => void decide(plan, "reject")}>
                거절
              </button>
            </div>
          </div>
        );
      })}
    </section>
  );
}
