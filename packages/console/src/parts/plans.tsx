// The whole plan card a person opened from the Inbox, drawn in the body pane: what the work starts from, what it must
// produce, when it stops, the criteria it must honour and the review it leaves out, and the one decision that unblocks
// it. A standalone plan unblocks create_ticket; a Ticket's proposal changes what completion is measured against. The list
// is read with the Ticket list (GET /api/plans), and a decision is POST /api/plans/decision.
//
// The criteria are checkboxes because they are the card's checklist: a criterion's status is the core's verdict (it judges
// the Assignment's reports), so the box reflects it and cannot be ticked here. A host that sends no status leaves the box
// a review aid only, and the line under the heading says so either way: the decision stays 승인 and 거절.

import { useState } from "react";
import { cx } from "../lib/cx.ts";
import type { PlanCard } from "../state/types.ts";

const ACTION = "rounded-sm border border-line px-1.5 font-mono text-xs leading-5 hover:border-ink disabled:opacity-50";
const SECTION = "flex flex-col gap-1";
const HEADING = "m-0 font-mono text-xs leading-auto text-mute";
const TEXT = "m-0 text-sm whitespace-pre-wrap text-ink";
const LIST = "m-0 flex flex-col gap-0.5 pl-4 text-sm text-ink";
const WHERE = "plan-where flex flex-wrap items-baseline gap-2 font-mono text-xs leading-auto text-faint";

const STATUS: Readonly<Record<string, string>> = { pending: "판정 전", met: "충족", unmet: "미충족", waived: "면제" };

// A command's argv, one chip per argument: joining with spaces would erase the boundary, and two different argv could
// read the same. An empty argument shows as `""` rather than a blank chip, and the title carries the exact JSON string.
function Argv({ cmd, label }: { readonly cmd: readonly string[]; readonly label: string }) {
  return (
    <span className="plan-argv inline-flex flex-wrap items-baseline gap-1 align-baseline font-mono text-xs">
      <span className="text-faint" aria-hidden="true">
        $
      </span>
      {cmd.map((arg, index) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: an argv is positional; the same argument twice is two chips.
        <span key={`${label}:${index}`} className="plan-argv-arg rounded-sm border border-line px-1" title={JSON.stringify(arg)}>
          {arg === "" ? '""' : arg}
        </span>
      ))}
    </span>
  );
}

// The rest of a command check after its argv (the expected exit and any output pattern), or the whole check for an
// artifact or owner criterion.
function checkText(check: NonNullable<PlanCard["criteria"][number]["check"]>): string | undefined {
  if (check.cmd !== undefined) {
    return `exit ${check.expect ?? 0}${check.pattern === undefined ? "" : ` · output matches ${JSON.stringify(check.pattern)}`}`;
  }
  if (check.evidence !== undefined) return `evidence: ${check.evidence}`;
  const parts: string[] = [];
  if (check.path !== undefined) parts.push(`path ${check.path}`);
  if (check.sha256 !== undefined) parts.push(`sha256 ${check.sha256}`);
  if (check.pr !== undefined) parts.push(`PR #${check.pr}`);
  return parts.length === 0 ? undefined : parts.join(" · ");
}

function Bullets({ label, items, name }: { readonly label: string; readonly items: readonly string[] | undefined; readonly name: string }) {
  if (items === undefined || items.length === 0) return null;
  return (
    <section className={SECTION}>
      <h3 className={HEADING}>{label}</h3>
      <ul className={cx(LIST, name)}>
        {items.map((item, index) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: a card's own list has no id, and it is drawn in order.
          <li key={`${label}:${index}`}>{item}</li>
        ))}
      </ul>
    </section>
  );
}

/** The opened card: one section per field the plan has, and the decision under them. */
export function PlanCardPane({
  plan,
  decide,
  decideCriterion,
  close,
}: {
  readonly plan: PlanCard;
  readonly decide: (plan: PlanCard, decision: "approve" | "reject") => Promise<void>;
  readonly decideCriterion?: (plan: PlanCard, held: NonNullable<PlanCard["awaiting"]>[number], decision: "confirm" | "reject", reason?: string) => Promise<void>;
  readonly close: () => void;
}) {
  const [busy, setBusy] = useState<"approve" | "reject">();
  const [busyCriterion, setBusyCriterion] = useState<string>();
  const [reasons, setReasons] = useState<Readonly<Record<string, string>>>({});
  const held = plan.awaiting !== undefined && plan.awaiting.length > 0;
  // A card from a host that sends no criterion status has nothing to show: the boxes are then the person's own marks.
  const [ticks, setTicks] = useState<ReadonlySet<string>>(new Set());
  const judged = plan.criteria.some((criterion) => criterion.status !== undefined);
  const where = plan.source === "ticket" ? `티켓 ${plan.ticketId ?? ""}` : "새 티켓";
  const run = async (decision: "approve" | "reject") => {
    setBusy(decision);
    try {
      await decide(plan, decision);
    } finally {
      setBusy(undefined);
    }
  };
  const tick = (id: string) => setTicks((held) => (held.has(id) ? new Set([...held].filter((each) => each !== id)) : new Set([...held, id])));
  return (
    <section className="plan-pane flex min-h-0 flex-1 flex-col overflow-y-auto px-4 py-3" aria-label="승인 대기 계획 카드" data-plan={`${plan.source}:${plan.planId ?? plan.ticketId ?? ""}`} data-plan-rev={plan.rev}>
      <header className="plan-head flex flex-none flex-col gap-1">
        <div className="flex items-baseline gap-2">
          <p className={cx(WHERE, "plan-meta flex-1")}>
            <span className="plan-rev">rev {plan.rev}</span>
            <span className="plan-where-from">{where}</span>
            <span className="plan-waiting text-warn">{held ? "owner 확인 대기" : "승인 대기"}</span>
          </p>
          <button type="button" className={cx(ACTION, "plan-close text-mute")} aria-label="계획 카드 닫기" onClick={close}>
            닫기
          </button>
        </div>
        <h2 className="plan-title m-0 text-base font-semibold text-ink">{plan.title}</h2>
      </header>
      <div className="plan-body mt-3 flex flex-col gap-3">
        <section className={SECTION}>
          <h3 className={HEADING}>목표</h3>
          <p className={cx(TEXT, "plan-goal")}>{plan.goal}</p>
        </section>
        <Bullets label="입력" items={plan.inputs} name="plan-inputs" />
        <section className={SECTION}>
          <h3 className={HEADING}>산출물</h3>
          {plan.deliverables.length === 0 ? (
            <p className={cx(TEXT, "text-mute")}>없음</p>
          ) : (
            <ul className={cx(LIST, "plan-deliverables")}>
              {plan.deliverables.map((item) => (
                <li key={item.path} className="plan-deliverable">
                  <code className="font-mono text-xs">{item.path}</code>
                  <span className="ml-2 font-mono text-xs text-faint">
                    {item.kind}
                    {item.mustExist === false ? " · 없어도 됨" : ""}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </section>
        <section className={SECTION}>
          <h3 className={HEADING}>정지</h3>
          <p className={cx(TEXT, "plan-stop")}>{plan.stop}</p>
        </section>
        <section className={SECTION}>
          <h3 className={HEADING}>기준 {plan.criteria.length}</h3>
          <ul className={cx(LIST, "plan-criteria")}>
            {plan.criteria.map((criterion) => (
              <li key={criterion.id} className="plan-criterion flex min-w-0 items-start gap-2">
                <input
                  type="checkbox"
                  className="plan-criterion-check mt-1 flex-none"
                  aria-label={`${criterion.id} 기준 ${criterion.statement}`}
                  checked={criterion.status === undefined ? ticks.has(criterion.id) : criterion.status === "met"}
                  disabled={criterion.status !== undefined}
                  onChange={() => tick(criterion.id)}
                />
                <span className="min-w-0">
                  <span className="plan-criterion-meta font-mono text-xs leading-auto text-mute">
                    {criterion.id} · {criterion.kind} · {criterion.required === false ? "선택" : "필수"}
                    {criterion.status === undefined ? "" : ` · ${STATUS[criterion.status] ?? criterion.status}`}
                  </span>
                  <span className="plan-criterion-statement block text-sm text-ink">{criterion.statement}</span>
                  {criterion.check?.cmd === undefined ? (
                    (() => {
                      const check = criterion.check === undefined ? undefined : checkText(criterion.check);
                      return check === undefined ? null : <code className="plan-criterion-check block font-mono text-xs leading-auto text-faint">{check}</code>;
                    })()
                  ) : (
                    <span className="plan-criterion-check block text-faint">
                      <Argv cmd={criterion.check.cmd} label={`${criterion.id} check`} />
                      <span className="ml-1 font-mono text-xs">{checkText(criterion.check)}</span>
                    </span>
                  )}
                  {held && plan.awaiting?.some((entry) => entry.id === criterion.id) ? (
                    <span className="plan-criterion-decide mt-1 flex flex-wrap items-center gap-1">
                      <button
                        type="button"
                        className={cx(ACTION, "plan-criterion-confirm text-ok")}
                        disabled={busyCriterion !== undefined}
                        onClick={() => {
                          setBusyCriterion(criterion.id);
                          const entry = plan.awaiting?.find((each) => each.id === criterion.id);
                          if (entry !== undefined) void decideCriterion?.(plan, entry, "confirm").finally(() => setBusyCriterion(undefined));
                        }}
                      >
                        확인
                      </button>
                      <input
                        type="text"
                        className="plan-criterion-reason min-w-0 flex-1 rounded-sm border border-line px-1 font-mono text-xs"
                        aria-label={`${criterion.id} 거절 사유`}
                        placeholder="거절 사유 (Executor가 받습니다)"
                        value={reasons[criterion.id] ?? ""}
                        onChange={(event) => setReasons((seen) => ({ ...seen, [criterion.id]: event.target.value }))}
                      />
                      <button
                        type="button"
                        className={cx(ACTION, "plan-criterion-reject text-warn")}
                        disabled={busyCriterion !== undefined || (reasons[criterion.id] ?? "").trim() === ""}
                        onClick={() => {
                          setBusyCriterion(criterion.id);
                          const entry = plan.awaiting?.find((each) => each.id === criterion.id);
                          if (entry !== undefined) void decideCriterion?.(plan, entry, "reject", (reasons[criterion.id] ?? "").trim()).finally(() => setBusyCriterion(undefined));
                        }}
                      >
                        거절
                      </button>
                    </span>
                  ) : null}
                </span>
              </li>
            ))}
          </ul>
          <p className="plan-criteria-why text-xs text-faint">
            {judged ? "체크는 코어의 판정입니다. 카드에 대한 결정은 승인과 거절로 합니다." : "체크는 검토용 표시입니다. 카드에 대한 결정은 승인과 거절로 합니다."}
          </p>
        </section>
        {plan.verification === undefined || plan.verification.length === 0 ? null : (
          <section className={SECTION}>
            <h3 className={HEADING}>검증 {plan.verification.length}</h3>
            <ul className={cx(LIST, "plan-verification")}>
              {plan.verification.map((item, index) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: a card's own verification list has no id and is drawn in order.
                <li key={`verification:${index}`} className="plan-verification-item">
                  <span className="flex flex-wrap items-baseline gap-1">
                    <Argv cmd={item.cmd} label={`verification ${index + 1}`} />
                    <code className="font-mono text-xs">exit {item.expect}</code>
                  </span>
                </li>
              ))}
            </ul>
          </section>
        )}
        <Bullets label="하지 않는 것" items={plan.nonGoals} name="plan-non-goals" />
        <Bullets label="가정" items={plan.assumptions} name="plan-assumptions" />
        <Bullets label="위험" items={plan.risks} name="plan-risks" />
      </div>
      {held ? (
        <p className="plan-owner-wait mt-3 flex-none text-xs text-warn">
          필수 owner 기준이 사람의 확인을 기다립니다. 확인하면 완료가 기록되고, 거절하면 사유와 함께 Executor에게 돌아갑니다.
        </p>
      ) : (
        <div className="plan-actions mt-3 flex flex-none gap-1">
          <button type="button" className={cx(ACTION, "plan-approve text-ok")} disabled={busy !== undefined} onClick={() => void run("approve")}>
            승인
          </button>
          <button type="button" className={cx(ACTION, "plan-reject text-mute")} disabled={busy !== undefined} onClick={() => void run("reject")}>
            거절
          </button>
        </div>
      )}
    </section>
  );
}
