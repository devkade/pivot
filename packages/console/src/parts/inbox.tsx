// The Inbox as v29p's left sidebar lists it: one row per Ticket in one of three bands. 정할 것 holds the questions an
// Executor waits on (멈춤 first, then 결정), 새 도착 the newest Report of each Ticket nobody handled yet, and 처리됨 the
// handled Reports, newest first. Questions put away sit folded under 나중에. A row is a state dot, a title over two lines
// at most and a mono meta line; its one extra action (나중에, 되돌리기) shows on hover or focus. A Report row opens that
// Report as its own document, where it is handled; a question row opens the Report that asked it, or its Ticket when
// that Report is not read yet.

import { useStore, useTick } from "../lib/hooks.ts";
import { CHEVRON_CLASS } from "../lib/classes.ts";
import { cx } from "../lib/cx.ts";
import { entriesOfView, ticketOf } from "../state/actions/index.ts";
import { askingReportSeq, inboxSections, isResult, reportTitle, type InboxHandledRow, type InboxQuestionRow, type InboxReportRow } from "../state/inbox.ts";
import { MAIN, sameView } from "../state/store.ts";
import { stateLabel } from "../state/tools.ts";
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

function Band({ label, count }: { readonly label: string; readonly count: number }) {
  return (
    <h3 className={cx(BAND, "m-0 font-normal")}>
      <span>{label}</span>
      <span className="inbox-count ml-auto">{count}</span>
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
  const sections = inboxSections(state.tickets, state.inbox);
  const decide = [...sections.stop, ...sections.decide];
  const mainEntries = entriesOfView(state, MAIN);
  const nameOf = (ticketId: string) => ticketOf(state, { kind: "ticket", id: ticketId })?.title || ticketId;
  const current = (view: View | undefined) => (view !== undefined && sameView(view, state.view) ? "true" : undefined);
  const reportView = (ticketId: string, seq: number | undefined): View | undefined => (seq === undefined ? undefined : { kind: "report", ticketId, seq });

  const questionView = (row: InboxQuestionRow): View => {
    const seq = askingReportSeq(mainEntries, row.ticket.ticketId, row.question.id);
    return seq === undefined ? { kind: "ticket", id: row.ticket.ticketId } : { kind: "report", ticketId: row.ticket.ticketId, seq };
  };

  const question = (row: InboxQuestionRow, section: "stop" | "decide" | "aside") => {
    const id = row.question.id;
    const view = questionView(row);
    const kind = section === "stop" ? "멈춤" : section === "decide" ? "결정" : "나중에";
    return (
      <div key={row.id} className={cx(ROW, "inbox-question-row")} data-inbox-question={row.id} aria-current={current(view)}>
        <button type="button" className={OPEN} aria-label={`${kind}, ${nameOf(row.ticket.ticketId)}, ${row.question.text ?? "답을 기다리는 질문"}`} onClick={() => actions.open(view)}>
          <Dot tone={section === "stop" ? "bg-error" : "bg-warn"} />
          <span className="inbox-line flex min-w-0 flex-1 flex-col">
            <span className={cx(TITLE, "text-ink")}>{row.question.text ?? "답을 기다리는 질문"}</span>
            <span className={META}>
              <span className="inbox-kind">{kind}</span>
              {` \u00b7 ${nameOf(row.ticket.ticketId)} \u00b7 ${clock(row.at, now)}`}
            </span>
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
    const tone = Object.hasOwn(REPORT_DOT, row.state) ? (REPORT_DOT[row.state] ?? "bg-mute") : "bg-mute";
    return (
      <div key={row.id} className={cx(ROW, "inbox-report", !row.read && "unread")} data-inbox-report={row.ticket.ticketId} data-unread={row.read ? undefined : "1"} aria-current={current(reportView(row.ticket.ticketId, row.seq))}>
        <button
          type="button"
          className={OPEN}
          aria-label={`${row.read ? "읽은 " : "읽지 않은 "}보고, ${stateLabel(row.state)}, ${nameOf(row.ticket.ticketId)}, ${reportTitle(row.text)}`}
          onClick={() => actions.openReport(row.ticket.ticketId, { receivedAt: row.receivedAt, ...(row.seq === undefined ? {} : { seq: row.seq }) })}
        >
          <Dot tone={tone} />
          <span className="inbox-line flex min-w-0 flex-1 flex-col">
            <span className={cx(TITLE, row.read ? "text-mute" : "font-medium text-ink")}>{reportTitle(row.text)}</span>
            <span className={META}>
              {`${nameOf(row.ticket.ticketId)} \u00b7 ${clock(row.receivedAt, now)}`}
              {row.read ? " \u00b7 읽음" : ""}
            </span>
          </span>
        </button>
      </div>
    );
  };

  const handled = (row: InboxHandledRow) => (
    <div key={row.id} className={cx(ROW, "inbox-handled")} data-inbox-handled={row.id} data-how={row.how} aria-current={current(reportView(row.ticketId, row.seq))}>
      <button
        type="button"
        className={OPEN}
        aria-label={`처리한 ${isResult(row.state) ? "완료" : "중간"} 보고, ${nameOf(row.ticketId)}, ${reportTitle(row.text)}, ${HOW[row.how]}`}
        title={`${HOW[row.how]} · ${clock(row.handledAt, now)}`}
        onClick={() => actions.openReport(row.ticketId, { receivedAt: row.receivedAt, ...(row.seq === undefined ? {} : { seq: row.seq }) })}
      >
        <Dot tone="bg-faint" />
        <span className="inbox-line flex min-w-0 flex-1 flex-col">
          <span className={cx(TITLE, "text-mute")}>{reportTitle(row.text)}</span>
          <span className={META}>
            {`${nameOf(row.ticketId)} \u00b7 ${clock(row.receivedAt, now)} \u00b7 ${isResult(row.state) ? "완료 보고" : "중간 보고"}`}
            {row.superseded ? <span className="inbox-superseded">{" \u00b7 새 보고로 대체"}</span> : null}
          </span>
        </span>
      </button>
    </div>
  );

  return (
    <div className="inbox-rows flex flex-col">
      {state.inboxRead.failed && <p className="inbox-stale m-0 flex-none px-2 py-1 text-xs text-warn">처리 상태를 읽지 못했습니다. 마지막으로 읽은 상태입니다.</p>}
      <Band label="정할 것" count={decide.length} />
      {sections.stop.map((row) => question(row, "stop"))}
      {sections.decide.map((row) => question(row, "decide"))}
      <Band label="새 도착" count={sections.report.length} />
      {sections.report.map(report)}
      {decide.length === 0 && sections.report.length === 0 ? <p className="inbox-empty m-0 px-2 py-4 text-sm text-mute">모두 처리했습니다.</p> : null}
      {sections.aside.length > 0 && (
        <details className="inbox-aside group/aside flex-none">
          <summary className={cx(BAND, "cursor-pointer list-none select-none [&::-webkit-details-marker]:hidden")}>
            <span className="inbox-chevron inline-block transition-transform duration-120 group-open/aside:rotate-90" aria-hidden="true">›</span>
            <span>나중에</span>
            <span className="inbox-count ml-auto">{sections.aside.length}</span>
          </summary>
          {sections.aside.map((row) => question(row, "aside"))}
        </details>
      )}
      <Fold label="처리됨" count={sections.handled.length} open={state.handledOpen} onToggle={() => actions.setHandledOpen(!state.handledOpen)} />
      {state.handledOpen && sections.handled.map(handled)}
    </div>
  );
}
