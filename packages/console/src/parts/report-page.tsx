// A Report as its own document (v29p): who sent it and where it sits in its Ticket's count, the body the Executor
// reported and the Interview it asked with, and below it the one composer that asks Main for follow-up work. The
// Report lives in Main's history, where the core admitted it; the document reads Main back until it holds it.

import { useEffect, useRef } from "react";
import { cx } from "../lib/cx.ts";
import { useStore } from "../lib/hooks.ts";
import { reportEntry, ticketOf } from "../state/actions/index.ts";
import { askingReportSeq, sameReport } from "../state/inbox.ts";
import { buildRows } from "../state/rows.ts";
import { viewKey } from "../state/store.ts";
import { clock } from "../state/time.ts";
import { stateLabel } from "../state/tools.ts";
import type { View } from "../state/types.ts";
import { Composer } from "./composer.tsx";
import { useReportReaders } from "./conversation.tsx";
import { ReportContent } from "./transcript.tsx";

type ReportView = View & { kind: "report" };

const MONO = "font-mono text-xs leading-auto";
const CHIP = cx("rounded-sm border px-2", MONO);
// A Report that is not ready must not be quieter than one that is.
const TONE: Readonly<Record<string, string>> = {
  ready: "border-current bg-paper text-ok",
  failed: "border-current bg-error-bg text-error",
  blocked: "border-current bg-error-bg text-error",
  dropped: "border-current bg-error-bg text-error",
};

/** The document of one Report, and under it the composer that answers it to Main. */
export function ReportPage({ view }: { readonly view: ReportView }) {
  const key = viewKey(view);
  const { store, state, actions } = useStore("tickets", "inbox-marks", ["conversation", "main"], ["ticket", view.ticketId]);
  const { readFile, openQuestions } = useReportReaders(actions, state);
  const entry = reportEntry(state, view);
  const missing = entry === undefined;

  // Main is followed for as long as the document is open: the Report's card is one of its entries.
  useEffect(() => actions.watch(view), [actions, view]);
  // The card may sit before the window Main has read; read back until it is in, while this document is open.
  useEffect(() => {
    if (!missing) return;
    let open = true;
    // A failed page leaves the document saying it is still loading; reopening it reads again.
    actions.readMainBack(() => reportEntry(store.state, view) !== undefined, () => open).catch(() => undefined);
    return () => {
      open = false;
    };
  }, [actions, store, view, missing]);
  // Drawn is read: once per document, as Main's card did before.
  const read = useRef<string>(undefined);
  useEffect(() => {
    if (missing || read.current === key) return;
    read.current = key;
    actions.reportRead(view);
  }, [actions, key, view, missing]);

  const ticket = ticketOf(state, view);
  const report = entry?.report;
  const handled = state.inbox.marks[view.ticketId]?.handled;
  const isHandled = handled !== null && handled !== undefined && report?.receivedAt !== undefined && sameReport(handled, { seq: view.seq, receivedAt: report.receivedAt });
  // The Report still waits on an answer while one of the questions it asked is open: reading it does not answer it.
  const asking = entry !== undefined && (ticket?.questions ?? []).some((question) => askingReportSeq([entry], view.ticketId, question.id) === view.seq);
  const row = entry === undefined ? undefined : buildRows([entry]).rows[0];

  return (
    <div className="report-page flex min-h-0 flex-1 flex-col" data-report-view={key}>
      <div className="report-scroller flex-1 overflow-y-auto">
        <article className="report-doc mx-auto flex w-[min(--spacing(184),100%-24px)] flex-col gap-3 pt-6 pb-10" aria-label={`${view.ticketId} Report #${view.seq}`}>
          <header className="report-doc-head flex flex-col gap-1">
            <h2 className="m-0 text-lg font-semibold text-ink">{ticket?.title || view.ticketId}</h2>
            <p className={cx("m-0 flex flex-wrap items-baseline gap-x-2 text-mute", MONO)}>
              <span className="text-ink">{`${view.ticketId} Executor`}</span>
              {report?.receivedAt === undefined ? null : <time dateTime={new Date(report.receivedAt).toISOString()}>{clock(report.receivedAt, Date.now())}</time>}
              <span>{`Report #${view.seq} · Main을 거쳐 도착`}</span>
            </p>
            <div className="report-flags flex flex-wrap gap-2 pt-1">
              {report === undefined ? null : <span className={cx(CHIP, TONE[report.state] ?? "border-soft bg-paper text-mute")}>{stateLabel(report.state)}</span>}
              {/* A question still open outranks the core's read mark: 처리됨 would say the Report needs nothing more. */}
              {isHandled && !asking ? <span className={cx(CHIP, "border-soft bg-paper text-ok")}>처리됨</span> : null}
            </div>
          </header>
          {asking ? (
            <p className="report-gate m-0 flex flex-col gap-0.5 rounded-sm border border-warn bg-page px-3 py-2 text-sm text-ink" role="note">
              <strong className="font-semibold text-warn">읽음 ≠ 답변</strong>
              <span>이 보고는 읽기만으로 닫히지 않습니다. 아래 질문에 답하면 Executor가 이어서 일합니다.</span>
            </p>
          ) : null}
          {row === undefined ? (
            <p className={cx("report-missing m-0 py-7 text-center text-mute", MONO)}>
              {state.conversations.get("main")?.exhausted === true ? "Main 기록에 이 보고가 없습니다" : "Main 기록에서 이 보고를 불러오는 중…"}
            </p>
          ) : (
            <div className="report-body flex flex-col gap-3">
              <ReportContent row={row} markdownKey={`${key}:${row.key ?? row.id}`} readFile={readFile} openQuestions={openQuestions} answerInterview={actions.answerInterview} newAnswerId={actions.newAnswerId} />
            </div>
          )}
        </article>
      </div>
      {/* While its questions are open the Interview above is how the Report is answered; after that, Main takes follow-up. */}
      {asking ? null : (
        <div className="center-composer flex-none">
          <Composer view={view} />
        </div>
      )}
    </div>
  );
}
