// Ticket groups within priority bands: every active question and the latest unhandled Report stay together.
// Attention groups keep their counts when folded; new arrivals combine unread counts on their band.
// 나중에 and 처리됨 retain independent section folds.
// A group header opens the Ticket session; each item still opens the Report that owns it.

import { useStore, useTick } from "../lib/hooks.ts";
import { CHEVRON_CLASS } from "../lib/classes.ts";
import { cx } from "../lib/cx.ts";
import { entriesOfView, ticketOf } from "../state/actions/index.ts";
import { arrivals, inboxGroups, questionView, type InboxHandledRow, type InboxMainQuestionRow, type InboxQuestionRow, type InboxReportRow, type InboxTicketGroup } from "../state/inbox.ts";
import { MAIN, sameView } from "../state/store.ts";
import { reportKind, reportKindLabel } from "../state/model.ts";
import { clock } from "../state/time.ts";
import type { InboxHow, View } from "../state/types.ts";

const AGE_REDRAW_MS = 30_000;

const BAND = "inbox-band flex flex-none items-center gap-2 px-2 pt-3 pb-1 font-mono text-xs leading-auto text-faint";
const ROW = "inbox-row group relative flex min-w-0 flex-none items-start gap-2 rounded-sm px-2 py-1 hover:bg-block aria-[current=true]:bg-[var(--selection)] phone:min-h-(--target)";
const OPEN = "inbox-open flex min-w-0 flex-1 items-start gap-2 text-left";
const TITLE = "inbox-question line-clamp-2 text-sm leading-5 [overflow-wrap:anywhere]";
const META = "inbox-meta truncate font-mono text-xs leading-4 text-faint";
const ACTION = "inbox-action flex-none rounded-sm px-1 font-mono text-xs text-mute opacity-0 hover:bg-block hover:text-ink focus-visible:opacity-100 group-hover:opacity-100 phone:opacity-100";

// The dot's tone: a question waits (멈춤 is an error, 결정 a warning), a result is done, a failure is never quieter.
const REPORT_DOT: Readonly<Record<string, string>> = { failed: "bg-error", faulted: "bg-error", blocked: "bg-error", attention: "bg-warn", ready: "bg-ok", progress: "bg-mute" };

const HOW: Readonly<Record<InboxHow, string>> = { read: "확인함", explicit: "처리 버튼", reply: "Main에 답장", bulk: "한꺼번에 처리" };

function Dot({ tone }: { readonly tone: string }) {
  return (
    <span className="flex h-5 flex-none items-center" aria-hidden="true">
      <span className={cx("sdot size-1.5 rounded-full", tone)} />
    </span>
  );
}

function Band({ label, count, unread = 0 }: { readonly label: string; readonly count: number; readonly unread?: number }) {
  return (
    <h3 className={cx(BAND, "m-0 font-normal")}>
      <span>{label}</span>
      <span className="inbox-count ml-auto">{count}</span>
      {unread > 0 ? <span className="inbox-unread-total text-brand">{`안 읽음 ${unread}`}</span> : null}
    </h3>
  );
}

/**
 * A band that folds its rows, as the Ticket list's 종료 does (`.nav-section-toggle`): a chevron, the name and the count.
 * What was handled cannot be handled again, so the list of it is there to look back through, not to work in.
 */
function Fold({ label, count, open, onToggle }: { readonly label: string; readonly count: number; readonly open: boolean; readonly onToggle: () => void }) {
  return (
    <button type="button" className={cx(BAND, "inbox-band-toggle w-full text-left")} aria-expanded={open} onClick={onToggle}>
      <span className={cx(CHEVRON_CLASS, "inbox-chevron", open && "open transform-[rotate(90deg)]")} aria-hidden="true">›</span>
      <span>{label}</span>
      <span className="inbox-count ml-auto">{count}</span>
    </button>
  );
}

export function InboxList() {
  const { state, actions } = useStore("tickets", "inbox-marks", "sidebar", "view", ["conversation", "main"]);
  useTick(AGE_REDRAW_MS);
  const now = Date.now();
  const mainEntries = entriesOfView(state, MAIN);
  const groups = inboxGroups(state.tickets, state.inbox);
  const nameOf = (ticketId: string) => {
    const ticket = ticketOf(state, { kind: "ticket", id: ticketId });
    return ticket ? `${ticket.displayId ?? "Ticket"} · ${ticket.title || "Ticket work report"}` : "Ticket work report";
  };
  const current = (view: View | undefined) => (view !== undefined && sameView(view, state.view) ? "true" : undefined);
  const reportView = (ticketId: string, seq: number | undefined): View | undefined => (seq === undefined ? undefined : { kind: "report", ticketId, seq });

  const openQuestion = (row: InboxQuestionRow) => {
    if (row.question.id) actions.readQuestion(row.ticket.ticketId, row.question.id);
    actions.open(questionView(row, mainEntries));
  };
  const question = (row: InboxQuestionRow, section: "stop" | "decide" | "aside") => {
    const id = row.question.id;
    const view = questionView(row, mainEntries);
    const kind = section === "stop" ? "멈춤" : section === "decide" ? "결정" : "나중에";
    return (
      <div key={row.id} className={cx(ROW, "inbox-question-row")} data-inbox-question={row.id} data-unread={row.read ? undefined : "1"} aria-current={current(view)}>
        <button type="button" className={OPEN} aria-label={`${kind}, ${nameOf(row.ticket.ticketId)}, ${row.question.text ?? "답을 기다리는 질문"}`} onClick={() => openQuestion(row)}>
          <Dot tone={section === "stop" ? "bg-error" : "bg-warn"} />
          <span className="inbox-line flex min-w-0 flex-1 flex-col">
            <span className={cx(TITLE, row.read ? "text-mute" : "text-ink")}>{row.question.text ?? "답을 기다리는 질문"}</span>
            <span className={META}>
              <span className="inbox-kind">{kind}</span>
              {` \u00b7 ${clock(row.at, now)}${row.read ? " \u00b7 읽음" : ""}`}
            </span>
          </span>
        </button>
        {id === undefined ? null : (
          <button
            type="button"
            className={ACTION}
            aria-label={section === "aside" ? `${nameOf(row.ticket.ticketId)} 질문을 목록으로 되돌리기` : `${nameOf(row.ticket.ticketId)} 질문을 나중에로`}
            onClick={() => actions.setAside(row.ticket.ticketId, id, section !== "aside")}
          >
            {section === "aside" ? "꺼내기" : "나중에"}
          </button>
        )}
      </div>
    );
  };

  const report = (row: InboxReportRow) => {
    const tone = Object.hasOwn(REPORT_DOT, row.state) ? (REPORT_DOT[row.state] ?? "bg-mute") : "bg-mute";
    return (
      <div key={row.id} className={cx(ROW, "inbox-report", !row.read && "unread")} data-inbox-report={row.ticket.ticketId} data-inbox-seq={row.seq} data-unread={row.read ? undefined : "1"} aria-current={current(reportView(row.ticket.ticketId, row.seq))}>
        <button
          type="button"
          className={OPEN}
          aria-label={`${row.read ? "읽은 " : "읽지 않은 "}보고, ${reportKindLabel(reportKind({ state: row.state }))}, ${nameOf(row.ticket.ticketId)}`}
          onClick={() => actions.openReport(row.ticket.ticketId, { receivedAt: row.receivedAt, ...(row.seq === undefined ? {} : { seq: row.seq }) })}
        >
          <Dot tone={tone} />
          <span className="inbox-line flex min-w-0 flex-1 flex-col">
            <span className={cx(TITLE, row.read ? "text-mute" : "font-medium text-ink")} data-report-kind={reportKind({ state: row.state })}>{reportKindLabel(reportKind({ state: row.state }))}</span>
            <span className={META}>
              {clock(row.receivedAt, now)}
              {row.read ? " \u00b7 읽음" : ""}
            </span>
          </span>
        </button>
      </div>
    );
  };

  const mainReport = (row: InboxMainQuestionRow, aside = false) => {
    const text = row.question.text || "질문";
    return (
      <div
        key={row.id}
        className={cx(ROW, "inbox-report inbox-main-question", !row.read && "unread")}
        data-inbox-report="main"
        data-inbox-main-question={row.question.id}
        data-unread={row.read ? undefined : "1"}
      >
        <button
          type="button"
          className={OPEN}
          aria-label={`${row.read ? "읽은 " : "읽지 않은 "}질문, Main, ${text}`}
          onClick={() => actions.openMainQuestion(row.question.id)}
        >
          <Dot tone={row.question.blocking ? "bg-error" : "bg-warn"} />
          <span className="inbox-line flex min-w-0 flex-1 flex-col">
            <span className={cx(TITLE, row.read ? "text-mute" : "font-medium text-ink")} data-report-kind="question">{text}</span>
            <span className={META}>
              <span className="inbox-kind">질문</span>
              {` \u00b7 ${clock(row.receivedAt, now)}${row.read ? " \u00b7 읽음" : ""}`}
            </span>
          </span>
        </button>
        <button type="button" className={ACTION} aria-label={aside ? "Main 질문을 목록으로 되돌리기" : "Main 질문을 나중에로"} onClick={() => actions.setAside("main", row.question.id, !aside)}>
          {aside ? "꺼내기" : "나중에"}
        </button>
      </div>
    );
  };

  const handled = (row: InboxHandledRow) => (
    <div key={row.id} className={cx(ROW, "inbox-handled")} data-inbox-handled={row.id} data-how={row.how} aria-current={current(reportView(row.ticketId, row.seq))}>
      <button
        type="button"
        className={OPEN}
        aria-label={`처리한 ${reportKindLabel(reportKind({ state: row.state }))}, ${nameOf(row.ticketId)}, ${HOW[row.how]}`}
        title={`${HOW[row.how]} · ${clock(row.handledAt, now)}`}
        onClick={() => actions.openReport(row.ticketId, { receivedAt: row.receivedAt, ...(row.seq === undefined ? {} : { seq: row.seq }) })}
      >
        <Dot tone="bg-faint" />
        <span className="inbox-line flex min-w-0 flex-1 flex-col">
          <span className={cx(TITLE, "text-mute")} data-report-kind={reportKind({ state: row.state })}>{reportKindLabel(reportKind({ state: row.state }))}</span>
          <span className={META}>
            {`${clock(row.receivedAt, now)} \u00b7 ${HOW[row.how]}`}
            {row.superseded ? <span className="inbox-superseded">{" \u00b7 새 보고로 대체"}</span> : null}
          </span>
        </span>
      </button>
    </div>
  );

  const ticketGroup = (group: InboxTicketGroup, aside = false, showUnread = true) => {
    const open = state.inboxGroupOpen.get(group.ticketId) ?? !state.inboxGroupsCollapsed;
    return (
      <section key={group.ticketId} className="inbox-ticket-group flex min-w-0 flex-col pb-1" data-inbox-ticket={group.ticketId} aria-label={`${group.displayId ?? "Ticket"} · ${group.title}`}>
        <div className="inbox-ticket-heading flex items-start">
          <button type="button" className="inbox-ticket-toggle min-h-8 flex-none rounded-sm px-2 text-mute hover:bg-block phone:min-h-(--target)" aria-expanded={open} aria-label={`${group.displayId ?? "Ticket"} ${group.title} ${open ? "접기" : "펼치기"}`} onClick={() => actions.setInboxGroupOpen(group.ticketId, !open)}>
            <span className={cx(CHEVRON_CLASS, open && "open transform-[rotate(90deg)]")} aria-hidden="true">›</span>
          </button>
          <button type="button" className="inbox-ticket-head flex min-w-0 flex-1 items-start gap-2 px-2 pt-2 pb-1 text-left text-sm font-medium text-ink hover:bg-block phone:min-h-(--target)" onClick={() => actions.open({ kind: "ticket", id: group.ticketId })}>
            <span className="inbox-ticket-title line-clamp-2 min-w-0 flex-1 [overflow-wrap:anywhere]">{`${group.displayId ?? "Ticket"} · ${group.title}`}</span>
          </button>
        </div>
        {group.attention > 0 || (showUnread && group.unread > 0) ? <div className="inbox-ticket-counts flex flex-wrap gap-2 px-2 pb-1 font-mono text-xs text-faint">
          {group.attention > 0 ? <span className="inbox-attention-count">{`${aside ? "나중에" : "답 필요"} ${group.attention}`}</span> : null}
          {showUnread && group.unread > 0 ? <span className="inbox-unread-count text-brand">{`안 읽음 ${group.unread}`}</span> : null}
        </div> : null}
        {!open && group.questions.length > 0 && (
          <div className="inbox-collapsed-questions flex flex-col gap-1 px-2 pb-1">
            {group.questions.map((row) => (
              <button key={row.id} type="button" className="inbox-question-preview min-h-8 rounded-sm px-2 py-1 text-left text-sm text-ink hover:bg-block phone:min-h-(--target)" onClick={() => openQuestion(row)}>
                <span className="line-clamp-2 [overflow-wrap:anywhere]">{row.question.text ?? "답을 기다리는 질문"}</span>
                <span className="text-xs text-brand">답변하기 →</span>
              </button>
            ))}
          </div>
        )}
        {open && (
          <div className="inbox-ticket-items ml-2 border-l border-hair pl-1">
            {group.questions.map((row) => question(row, aside ? "aside" : row.question.blocking ? "stop" : "decide"))}
            {group.report === undefined ? null : report(group.report)}
            {group.handled === undefined ? null : handled(group.handled)}
          </div>
        )}
      </section>
    );
  };

  const reportItems = arrivals(groups.main, groups.report, group => group.report?.receivedAt ?? 0);
  const reportUnread = groups.report.reduce((total, group) => total + group.unread, 0) + groups.main.filter((row) => !row.read).length;
  return (
    <div className="inbox-rows flex flex-col">
      {state.inboxRead.failed && <p className="inbox-stale m-0 flex-none px-2 py-1 text-xs text-warn">처리 상태를 읽지 못했습니다. 마지막으로 읽은 상태입니다.</p>}
      <Band label="정할 것" count={groups.attention.length} />
      {groups.attention.map((group) => ticketGroup(group))}
      <Band label="새 도착" count={reportItems.length} unread={reportUnread} />
      {reportItems.map(item => item.kind === "main" ? mainReport(item.row) : ticketGroup(item.row, false, false))}
      {groups.aside.length + groups.mainAside.length > 0 && (
        <details className="inbox-aside group/aside flex-none">
          <summary className={cx(BAND, "cursor-pointer list-none select-none [&::-webkit-details-marker]:hidden")}>
            <span className="inbox-chevron inline-block transition-transform duration-120 group-open/aside:rotate-90" aria-hidden="true">›</span>
            <span>나중에</span>
            <span className="inbox-count ml-auto">{groups.aside.length + groups.mainAside.length}</span>
          </summary>
          {groups.mainAside.map((row) => mainReport(row, true))}
          {groups.aside.map((group) => ticketGroup(group, true))}
        </details>
      )}
      <Fold label="처리됨" count={groups.handled.length} open={state.handledOpen} onToggle={() => actions.setHandledOpen(!state.handledOpen)} />
      {state.handledOpen && groups.handled.map((group) => ticketGroup(group))}
    </div>
  );
}
