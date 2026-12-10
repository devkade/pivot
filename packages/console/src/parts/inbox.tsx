// The Inbox pane: one row per Ticket, in the section its strongest reason names (멈춤, 결정, 보고), a row per plan card
// waiting for a decision (계획), plus the open questions put away under 나중에 and, in the second view, the handled Reports
// newest first. A report row opens the card the core admitted; a plan row opens its whole card in the body pane; the 처리
// action handles a result Report, and a progress one is handled by being opened.

import { useStore, useTick } from "../lib/hooks.ts";
import { cx } from "../lib/cx.ts";
import { inboxEmptyView, inboxSections, isResult, reportTitle, samePlan, type InboxHandledRow, type InboxPlanRow, type InboxQuestionRow, type InboxReportRow } from "../state/inbox.ts";
import { stateLabel } from "../state/tools.ts";
import { ago, clock } from "../state/time.ts";
import type { InboxHow, PlanCard } from "../state/types.ts";

const AGE_REDRAW_MS = 30_000;

const BAND = "inbox-band mx-4 mt-3 mb-1 flex flex-none items-baseline gap-2 font-mono text-xs leading-auto text-mute";
const ROW = "inbox-row group mx-2 flex min-h-8 min-w-0 flex-none items-start gap-2 rounded-sm px-2 py-1 hover:bg-block phone:min-h-(--target)";
const OPEN = "inbox-open flex min-w-0 flex-1 flex-col gap-1 text-left";
const KIND = "flex-none font-mono text-xs leading-auto";
const META = "inbox-meta flex min-w-0 flex-nowrap gap-2 overflow-hidden font-mono text-xs leading-auto whitespace-nowrap text-faint";
const ACTION = "inbox-action flex-none rounded-sm border border-line px-1.5 font-mono text-xs leading-5 text-mute hover:border-ink hover:text-ink";

// A Report's state in the list's tone: a failure is never quieter than a progress note.
const REPORT_TONE: Readonly<Record<string, string>> = {
  failed: "text-error",
  faulted: "text-error",
  blocked: "text-error",
  attention: "text-warn",
  ready: "text-ok",
  progress: "text-ink",
};

const HOW: Readonly<Record<InboxHow, string>> = { read: "읽음 = 처리", explicit: "처리 버튼", reply: "Main에 답장", bulk: "한꺼번에 처리" };

function Band({ label, count, hint }: { readonly label: string; readonly count: number; readonly hint?: string }) {
  return (
    <h3 className={BAND}>
      <span>{label}</span>
      <span className="inbox-count">{count}</span>
      {hint === undefined ? null : <span className="inbox-why text-faint">{hint}</span>}
    </h3>
  );
}

/**
 * One waiting plan as an Inbox row: its title, the revision a decision names, and that it awaits a decision. The row only
 * opens the card — the decision belongs to the card itself, in the body pane.
 */
export function PlanRow({ row, now, opened, open }: { readonly row: InboxPlanRow; readonly now: number; readonly opened: boolean; readonly open: (plan: PlanCard) => void }) {
  const plan = row.plan;
  const where = plan.source === "ticket" ? `티켓 ${plan.ticketId ?? ""}` : "새 티켓";
  return (
    <div className={cx(ROW, "inbox-plan", opened && "bg-block")} data-inbox-plan={row.id} data-plan-rev={plan.rev}>
      <button
        type="button"
        className={OPEN}
        aria-current={opened ? "true" : undefined}
        aria-label={`승인 대기 계획, rev ${plan.rev}, ${plan.title}`}
        onClick={() => open(plan)}
      >
        <span className="inbox-line flex min-w-0 items-baseline gap-2">
          <span className={cx(KIND, "text-warn")}>계획</span>
          <span className="inbox-question truncate text-sm text-ink">{plan.title}</span>
        </span>
        <span className={META}>
          <span className="plan-rev flex-none">rev {plan.rev}</span>
          <span className="min-w-0 truncate">{where}</span>
          <span className="flex-none text-warn">승인 대기</span>
          <span className="tabular-nums">{ago(row.at, now)}</span>
        </span>
      </button>
    </div>
  );
}

export function InboxList({ quiet = false }: { readonly quiet?: boolean } = {}) {
  const { state, actions } = useStore("tickets", "inbox-marks", "plans");
  useTick(AGE_REDRAW_MS);
  const now = Date.now();
  const sections = inboxSections(state.tickets, state.inbox, state.plans);

  if (state.handledOpen) {
    if (sections.handled.length === 0) return <div className="inbox-empty px-4 py-2 text-mute">처리한 보고가 없습니다</div>;
    const handled = (row: InboxHandledRow) => (
      <div key={row.id} className={cx(ROW, "inbox-handled")} data-inbox-handled={row.id}>
        <button
          type="button"
          className={OPEN}
          aria-label={`처리한 ${row.state === "ready" ? "결과" : "중간"} 보고, ${row.ticketId}, ${reportTitle(row.text)}`}
          onClick={() =>
            actions.openReport(
              { kind: "ticket", id: row.ticketId },
              { receivedAt: row.receivedAt, ...(row.seq === undefined ? {} : { seq: row.seq }) },
            )
          }
        >
          <span className="inbox-line flex min-w-0 items-baseline gap-2">
            <span className={cx(KIND, isResult(row.state) ? "text-ok" : "text-mute")}>{isResult(row.state) ? "결과" : "중간"}</span>
            <span className="inbox-question truncate text-sm text-mute">{reportTitle(row.text)}</span>
          </span>
          <span className={META}>
            <span className="min-w-0 truncate">{row.ticketId}</span>
            <span className="flex-none">
              {HOW[row.how]} · {clock(row.handledAt, now)}
            </span>
            {row.superseded && <span className="inbox-superseded truncate text-faint">새 보고로 대체</span>}
          </span>
        </button>
        <button
          type="button"
          className={ACTION}
          aria-label={`${row.ticketId} 보고 처리 되돌리기`}
          onClick={() => actions.unhandleReport(row.ticketId)}
        >
          되돌리기
        </button>
      </div>
    );
    return <div className="inbox-rows flex min-h-0 flex-col overflow-y-auto py-2">{sections.handled.map(handled)}</div>;
  }

  const empty = inboxEmptyView(sections, state.plansRead.failed, quiet);
  if (empty !== "rows") {
    // A failed plan read is shown before the empty decision, quiet shell or not: "nothing to handle" must never stand in
    // for a list that could not be read.
    if (empty === "plan-read-failed") {
      return (
        <div className="inbox-rows flex min-h-0 flex-col overflow-y-auto py-2">
          <p className="inbox-stale m-0 flex-none px-4 py-1 text-xs text-warn">계획 목록을 읽지 못했습니다. 마지막으로 읽은 상태입니다.</p>
        </div>
      );
    }
    // A shell that folds the Inbox beside other lists draws nothing rather than a line saying there is nothing.
    return empty === "quiet" ? null : <div className="inbox-empty px-4 py-2 text-mute">처리할 것이 없습니다</div>;
  }

  const question = (row: InboxQuestionRow, section: "stop" | "decide" | "aside") => {
    const id = row.question.id;
    return (
    <div key={row.id} className={cx(ROW, "inbox-question-row")} data-inbox-question={row.id}>
      <button type="button" className={OPEN} aria-label={`${section === "stop" ? "멈춤" : section === "decide" ? "결정" : "나중에"}, ${row.ticket.ticketId}, ${row.question.text ?? "답을 기다리는 질문"}`} onClick={() => actions.open({ kind: "ticket", id: row.ticket.ticketId })}>
        <span className="inbox-line flex min-w-0 items-baseline gap-2">
          <span className={cx(KIND, section === "stop" ? "text-error" : "text-warn")}>{section === "stop" ? "멈춤" : section === "decide" ? "결정" : "질문"}</span>
          <span className="inbox-question truncate text-sm text-ink">{row.question.text ?? "답을 기다리는 질문"}</span>
        </span>
        <span className={META}>
          <span className="min-w-0 truncate">{row.ticket.ticketId}</span>
          <span className="tabular-nums">{ago(row.at, now)}</span>
        </span>
      </button>
      {id === undefined ? null : (
        <button
          type="button"
          className={ACTION}
          aria-label={section === "aside" ? `${row.ticket.ticketId} 질문을 목록으로 되돌리기` : `${row.ticket.ticketId} 질문을 나중에로`}
          onClick={() => actions.setAside(row.ticket.ticketId, id, section !== "aside")}
        >
          {section === "aside" ? "꺼내기" : "나중에"}
        </button>
      )}
    </div>
    );
  };

  const report = (row: InboxReportRow) => {
    const tone = Object.hasOwn(REPORT_TONE, row.state) ? REPORT_TONE[row.state] : "text-mute";
    return (
      <div key={row.id} className={cx(ROW, "inbox-report", !row.read && "unread")} data-inbox-report={row.ticket.ticketId} data-unread={row.read ? undefined : "1"}>
        <button
          type="button"
          className={OPEN}
          aria-label={`${row.read ? "읽은 " : "읽지 않은 "}보고, ${stateLabel(row.state)}, ${row.ticket.ticketId}, ${reportTitle(row.text)}`}
          onClick={() =>
            actions.openReport(
              { kind: "ticket", id: row.ticket.ticketId },
              { receivedAt: row.receivedAt, ...(row.seq === undefined ? {} : { seq: row.seq }) },
            )
          }
        >
          <span className="inbox-line flex min-w-0 items-baseline gap-2">
            {row.read ? null : <span className="inbox-unread flex-none text-xs leading-auto text-brand" aria-hidden="true">{"\u25cf"}</span>}
            <span className={cx(KIND, tone)}>{isResult(row.state) ? "결과" : "보고"}</span>
            <span className={cx("inbox-question truncate text-sm", row.read ? "text-mute" : "text-ink")}>{reportTitle(row.text)}</span>
          </span>
          <span className={META}>
            <span className="min-w-0 truncate">{row.ticket.ticketId}</span>
            <span className={tone}>{stateLabel(row.state)}</span>
            {row.read ? <span>읽음</span> : null}
            <span className="tabular-nums">{ago(row.receivedAt, now)}</span>
          </span>
        </button>
        {isResult(row.state) ? (
          <button type="button" className={ACTION} aria-label={`${row.ticket.ticketId} 보고 처리`} onClick={() => actions.handleReport(row.ticket.ticketId, { receivedAt: row.receivedAt, ...(row.seq === undefined ? {} : { seq: row.seq }) })}>
            처리
          </button>
        ) : null}
      </div>
    );
  };

  return (
    <div className="inbox-rows flex min-h-0 flex-col overflow-y-auto py-2">
      {state.inboxRead.failed && <p className="inbox-stale m-0 flex-none px-4 py-1 text-xs text-warn">처리 상태를 읽지 못했습니다. 마지막으로 읽은 상태입니다.</p>}
      {state.plansRead.failed && <p className="inbox-stale m-0 flex-none px-4 py-1 text-xs text-warn">계획 목록을 읽지 못했습니다. 마지막으로 읽은 상태입니다.</p>}
      {sections.stop.length > 0 && (
        <>
          <Band label="멈춤" count={sections.stop.length} hint="Executor가 답을 기다림" />
          {sections.stop.map((row) => question(row, "stop"))}
        </>
      )}
      {sections.plan.length > 0 && (
        <>
          <Band label="계획" count={sections.plan.length} hint="승인을 기다림" />
          {sections.plan.map((row) => (
            <PlanRow key={row.id} row={row} now={now} opened={samePlan(state.planOpen, row.plan)} open={actions.openPlan} />
          ))}
        </>
      )}
      {sections.decide.length > 0 && (
        <>
          <Band label="결정" count={sections.decide.length} />
          {sections.decide.map((row) => question(row, "decide"))}
        </>
      )}
      {sections.report.length > 0 && (
        <>
          <Band label="보고" count={sections.report.length} hint="처리하면 빠짐" />
          {sections.report.map(report)}
        </>
      )}
      {sections.aside.length > 0 && (
        <details className="inbox-aside group flex-none">
          <summary className={cx(BAND, "cursor-pointer select-none list-none")}>
            <span className="inbox-chevron inline-block transition-transform duration-120 group-open:rotate-90" aria-hidden="true">›</span>
            <span>나중에</span>
            <span className="inbox-count">{sections.aside.length}</span>
          </summary>
          {sections.aside.map((row) => question(row, "aside"))}
        </details>
      )}
    </div>
  );
}
