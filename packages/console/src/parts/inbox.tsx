// The Inbox pane's rows, as v24p decided: one list of what a person must look at - a blocking question to decide, and
// each Ticket's newest Report as an arrival. A Report the person has not read is fresh; opening it marks it read and
// keeps it under a folded "읽은 보고". Attachments and buckets beyond that wait on the aggregate source (#373).

import { useStore, useTick } from "../lib/hooks.ts";
import { cx } from "../lib/cx.ts";
import { type InboxDecision, type InboxReport, inboxGroups, reportTitle } from "../state/inbox.ts";
import { stateLabel } from "../state/tools.ts";
import { ago } from "../state/time.ts";

const AGE_REDRAW_MS = 30_000;

/** The rail's rows: each blocking question of a blocked or attention Ticket, as the shell has always counted them. */
export { decisionRows as inboxRows } from "../state/inbox.ts";

const BAND = "inbox-band mx-4 mt-3 mb-1 flex items-baseline gap-2 font-mono text-xs leading-auto text-mute";
const ROW = "inbox-row mx-2 flex min-h-8 min-w-0 flex-col gap-1 rounded-sm px-2 py-1 text-left hover:bg-block phone:min-h-(--target)";

// A Report's state in the list's tone: a failure is never quieter than a progress note.
const REPORT_TONE: Readonly<Record<string, string>> = {
  failed: "text-error",
  faulted: "text-error",
  blocked: "text-error",
  attention: "text-warn",
  ready: "text-ok",
  progress: "text-ink",
};

export function InboxList() {
  const { state, actions } = useStore("tickets", "view", "inbox");
  useTick(AGE_REDRAW_MS);
  const now = Date.now();
  const { decisions, fresh, seen } = inboxGroups(state.tickets, state.inboxRead);
  if (decisions.length === 0 && fresh.length === 0 && seen.length === 0) return <div className="inbox-empty px-4 py-2 text-mute">결정을 기다리는 것이 없습니다</div>;

  const decision = ({ ticket, question }: InboxDecision) => (
    <button
      key={`${ticket.ticketId}:${question.id ?? question.askedAt}`}
      type="button"
      className={ROW}
      onClick={() => actions.open({ kind: "ticket", id: ticket.ticketId })}
    >
      <span className="inbox-line flex min-w-0 items-baseline gap-2">
        <span className={cx("inbox-kind flex-none font-mono text-xs leading-auto", ticket.status === "blocked" ? "text-error" : "text-warn")}>결정</span>
        <span className="inbox-question truncate text-sm text-ink">{question.text ?? "답을 기다리는 질문"}</span>
      </span>
      <span className="inbox-meta flex min-w-0 gap-2 font-mono text-xs leading-auto text-faint">
        <span className="truncate">{ticket.ticketId}</span>
        <span className="tabular-nums">{ago(question.askedAt, now)}</span>
      </span>
    </button>
  );

  const report = ({ ticket, state: reportState, text, receivedAt, seq, unread }: InboxReport) => {
    const title = reportTitle(text);
    const tone = Object.hasOwn(REPORT_TONE, reportState) ? REPORT_TONE[reportState] : "text-mute";
    return (
      <button
        key={`${ticket.ticketId}:${seq ?? receivedAt}`}
        type="button"
        className={cx(ROW, "inbox-report", unread && "unread")}
        data-unread={unread ? "1" : undefined}
        aria-label={`${unread ? "읽지 않은 " : ""}보고, ${stateLabel(reportState)}, ${ticket.ticketId}, ${title}`}
        onClick={() => actions.openReport({ kind: "ticket", id: ticket.ticketId }, { receivedAt, ...(seq === undefined ? {} : { seq }) })}
      >
        <span className="inbox-line flex min-w-0 items-baseline gap-2">
          {unread && <span className="inbox-unread flex-none text-xs leading-auto text-brand" aria-hidden="true">{"\u25cf"}</span>}
          <span className={cx("inbox-kind flex-none font-mono text-xs leading-auto", tone)}>보고</span>
          <span className={cx("inbox-question truncate text-sm", unread ? "text-ink" : "text-mute")}>{title}</span>
        </span>
        <span className="inbox-meta flex min-w-0 gap-2 font-mono text-xs leading-auto text-faint">
          <span className="truncate">{ticket.ticketId}</span>
          <span className={tone}>{stateLabel(reportState)}</span>
          <span className="tabular-nums">{ago(receivedAt, now)}</span>
        </span>
      </button>
    );
  };

  return (
    <div className="inbox-rows flex min-h-0 flex-col overflow-y-auto py-2">
      {decisions.length > 0 && (
        <>
          <h3 className={BAND}>
            <span>결정</span>
            <span className="inbox-count">{decisions.length}</span>
          </h3>
          {decisions.map(decision)}
        </>
      )}
      {fresh.length > 0 && (
        <>
          <h3 className={BAND}>
            <span>새 보고</span>
            <span className="inbox-count">{fresh.length}</span>
          </h3>
          {fresh.map(report)}
        </>
      )}
      {seen.length > 0 && (
        <details className="inbox-seen group">
          <summary className={cx(BAND, "cursor-pointer select-none list-none")}>
            <span className="inbox-chevron inline-block transition-transform duration-120 group-open:rotate-90" aria-hidden="true">›</span>
            <span>읽은 보고</span>
            <span className="inbox-count">{seen.length}</span>
          </summary>
          {seen.map(report)}
        </details>
      )}
    </div>
  );
}
