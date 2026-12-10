// The Inbox pane (v29p): one row per Ticket in one of three bands. 정할 것 holds the questions an Executor waits on (멈춤
// first, then 결정), 새 도착 the newest Report of each Ticket nobody handled yet, and 처리됨 the handled Reports, newest
// first, with their undo. Questions put away sit folded under 나중에. A Report row opens that Report as its own document,
// where it is handled; a question row opens the Report that asked it, or its Ticket when that Report is not read yet.

import { useStore, useTick } from "../lib/hooks.ts";
import { cx } from "../lib/cx.ts";
import { entriesOfView } from "../state/actions/index.ts";
import { askingReportSeq, inboxSections, isResult, reportTitle, type InboxHandledRow, type InboxQuestionRow, type InboxReportRow } from "../state/inbox.ts";
import { MAIN } from "../state/store.ts";
import { stateLabel } from "../state/tools.ts";
import { ago, clock } from "../state/time.ts";
import type { InboxHow } from "../state/types.ts";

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

export function InboxList() {
  const { state, actions } = useStore("tickets", "inbox-marks", ["conversation", "main"]);
  useTick(AGE_REDRAW_MS);
  const now = Date.now();
  const sections = inboxSections(state.tickets, state.inbox);
  const decide = [...sections.stop, ...sections.decide];
  const mainEntries = entriesOfView(state, MAIN);

  const openQuestion = (row: InboxQuestionRow) => {
    const seq = askingReportSeq(mainEntries, row.ticket.ticketId, row.question.id);
    actions.open(seq === undefined ? { kind: "ticket", id: row.ticket.ticketId } : { kind: "report", ticketId: row.ticket.ticketId, seq });
  };

  const question = (row: InboxQuestionRow, section: "stop" | "decide" | "aside") => {
    const id = row.question.id;
    return (
    <div key={row.id} className={cx(ROW, "inbox-question-row")} data-inbox-question={row.id}>
      <button type="button" className={OPEN} aria-label={`${section === "stop" ? "멈춤" : section === "decide" ? "결정" : "나중에"}, ${row.ticket.ticketId}, ${row.question.text ?? "답을 기다리는 질문"}`} onClick={() => openQuestion(row)}>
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
          onClick={() => actions.openReport(row.ticket.ticketId, { receivedAt: row.receivedAt, ...(row.seq === undefined ? {} : { seq: row.seq }) })}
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
      </div>
    );
  };

  const handled = (row: InboxHandledRow) => (
    <div key={row.id} className={cx(ROW, "inbox-handled")} data-inbox-handled={row.id}>
      <button
        type="button"
        className={OPEN}
        aria-label={`처리한 ${isResult(row.state) ? "결과" : "중간"} 보고, ${row.ticketId}, ${reportTitle(row.text)}`}
        onClick={() => actions.openReport(row.ticketId, { receivedAt: row.receivedAt, ...(row.seq === undefined ? {} : { seq: row.seq }) })}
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
      <button type="button" className={ACTION} aria-label={`${row.ticketId} 보고 처리 되돌리기`} onClick={() => actions.unhandleReport(row.ticketId)}>
        되돌리기
      </button>
    </div>
  );

  return (
    <div className="inbox-rows flex min-h-0 flex-col overflow-y-auto py-2">
      {state.inboxRead.failed && <p className="inbox-stale flex-none px-4 py-1 text-xs text-warn">처리 상태를 읽지 못했습니다. 마지막으로 읽은 상태입니다.</p>}
      <Band label="정할 것" count={decide.length} hint={sections.stop.length > 0 ? "Executor가 답을 기다림" : undefined} />
      {sections.stop.map((row) => question(row, "stop"))}
      {sections.decide.map((row) => question(row, "decide"))}
      <Band label="새 도착" count={sections.report.length} hint={sections.report.length > 0 ? "열어서 처리" : undefined} />
      {sections.report.map(report)}
      {decide.length === 0 && sections.report.length === 0 ? <p className="inbox-empty m-0 px-4 py-1 text-sm text-mute">모두 처리했습니다</p> : null}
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
      <Band label="처리됨" count={sections.handled.length} />
      {sections.handled.map(handled)}
    </div>
  );
}
