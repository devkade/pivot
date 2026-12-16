// Report documents share the Ticket chat's answer selection and composer.
import { useEffect, useMemo, useRef, useState } from "react";
import { cx } from "../lib/cx.ts";
import { useStore } from "../lib/hooks.ts";
import { reportEntry, ticketOf } from "../state/actions/index.ts";
import { belongsToReport, isResult, sameReport } from "../state/inbox.ts";
import { WorkingIndicator } from "./working.tsx";
import { buildRows } from "../state/rows.ts";
import { viewKey } from "../state/store.ts";
import { clock } from "../state/time.ts";
import { reportKind, reportKindLabel, reportStateWord } from "../state/model.ts";
import type { View } from "../state/types.ts";
import { Composer } from "./composer.tsx";
import { useReportReaders } from "./conversation.tsx";
import { askedQuestions, QuestionText } from "./interview.tsx";
import { ReportContent } from "./transcript.tsx";
import { MarkdownFiles, ticketFiles } from "./markdown.tsx";
import { reportEvidence } from "./report-surface.tsx";
import { EMPHASIS_TONES, LiveViews, ProseText, useEmphasisLevel } from "./surface.tsx";
import { REPORT_EMPHASIS, emphasisMarker, statusEmphasis } from "@pivot/extension-api/emphasis";

const META = "font-mono text-xs text-faint";
const CHIP = "report-flag inline-flex min-h-5 items-center rounded-full px-2 text-xs font-medium";
const OK_CHIP = cx(CHIP, "bg-[color-mix(in_oklch,var(--ok)_14%,transparent)] text-ok");
const WARN_CHIP = cx(CHIP, "bg-[color-mix(in_oklch,var(--warn)_14%,transparent)] text-warn");
const BAD_CHIP = cx(CHIP, "bg-error-bg text-error");
const QUIET_CHIP = cx(CHIP, "bg-block text-mute");
const TONE: Readonly<Record<string, string>> = { ready: OK_CHIP, failed: BAD_CHIP, blocked: BAD_CHIP, dropped: BAD_CHIP };
function reportNotice(status: number | undefined, retry: () => void) {
  if (status === undefined) return "보고를 불러오는 중…";
  if (status === 404) return "Main 기록에 이 보고가 없습니다";
  if (status === 410) return "이 보고는 Main 기록에 추가되지 않았습니다";
  if (status === 401 || status === 403) return "이 보고를 볼 권한이 없습니다";
  return <>기록을 불러오지 못했습니다. <button type="button" className="underline" onClick={retry}>다시 시도</button></>;
}

/** The Report's state as Pivot draws it: a structured fact, so with a catalog open its word takes the level's tone. */
function StateFlag({ state, word }: { readonly state: string; readonly word: string }) {
  const fact = statusEmphasis(state);
  const emphasized = useEmphasisLevel(fact?.level);
  return (
    <span className={cx(emphasized && fact !== undefined ? EMPHASIS_TONES[fact.level] : TONE[state] ?? QUIET_CHIP, "report-flag-state")}
      data-report-kind={reportKind({ state })} data-level={emphasized && fact !== undefined ? fact.level : undefined}>{word}</span>
  );
}

export function ReportPage({ view }: { readonly view: View & { kind: "report" } }) {
  const key = viewKey(view);
  const { state, actions } = useStore("access", "tickets", "inbox-marks", ["conversation", key], ["conversation", "main"], ["ticket", view.ticketId]);
  const { readFile, openQuestions } = useReportReaders(actions, state);
  // A Report's own body names its Ticket: a relative path in it opens inside that Ticket's folder.
  const workRoot = state.access?.workRoot;
  const markdownFiles = useMemo(() => ticketFiles((path) => readFile(view.ticketId, path), { ticketId: view.ticketId, workRoot }), [readFile, view.ticketId, workRoot]);
  const entry = reportEntry(state, view);
  const missing = entry === undefined;
  const [attempt, retry] = useState(0);
  const [failure, setFailure] = useState<{ key: string; attempt: number; status: number }>();
  useEffect(() => actions.watchReport(view, (status) => setFailure({ key, attempt, status })), [actions, key, view, attempt]);
  const status = failure?.key === key && failure.attempt === attempt ? failure.status : undefined;
  const read = useRef<string>(undefined);
  useEffect(() => {
    void actions.refreshAccess();
  }, [actions]);
  useEffect(() => {
    if (missing || read.current === key) return;
    read.current = key;
    actions.reportRead(view);
  }, [actions, key, view, missing]);
  const ticket = ticketOf(state, view);
  const report = entry?.report;
  const handled = state.inbox.marks[view.ticketId]?.handled;
  const isHandled = handled != null && report?.receivedAt !== undefined && sameReport(handled, { seq: view.seq, receivedAt: report.receivedAt });
  const questions = (ticket?.questions ?? []).filter((question) => belongsToReport(question, view, entry));
  const asking = questions.length > 0;
  const hasInterview = report?.interview !== undefined;
  const row = entry === undefined ? undefined : buildRows([entry]).rows[0];
  const asks = hasInterview ? askedQuestions(report.interview?.messages) : questions;
  // Legacy blocked entries can use the Report summary itself as the implicit question.
  const repeatedLead = asks.some((ask) => ask.text && ask.text.trim() === report?.text?.trim());
  const flag = isHandled && !asking ? <span className={cx(CHIP, "text-ok [box-shadow:inset_0_0_0_1px_var(--soft)]")}>처리됨</span>
    : asking ? <span className={WARN_CHIP} data-report-kind="question">답변 필요</span>
    : report === undefined ? null
    // The document says whose report it is as well as how it ended (`작업자 완료 보고`); the word itself is built from the
    // same place the chip and the Inbox row read, so the three cannot drift apart (#556, `reportKindLabel`).
    : <StateFlag state={report.state} word={report.state === "ready" ? `작업자 ${reportKindLabel(reportKind({ state: report.state }))}` : reportStateWord(report.state)} />;
  return (
    <LiveViews catalogs={state.access?.catalogs}>
    <div className="report-page flex min-h-0 flex-1 flex-col" data-report-view={key}>
      <div className="report-scroller flex-1 overflow-y-auto">
        <article className="report-doc th mx-auto flex w-full max-w-180 flex-col px-5 pt-5 pb-6 phone:px-4 phone:pt-2" aria-label={`${ticket?.displayId ?? "Ticket"} Report #${view.seq}`}>
          <header className="report-doc-head flex flex-col">
            <h2 className="m-0 text-lg leading-[1.35] font-semibold tracking-[-0.012em] text-ink">{ticket?.title || "Ticket work report"}</h2>
            <p className="m-0 mt-2 flex items-baseline gap-2"><span className="text-sm font-medium">{`${ticket?.displayId ?? "Ticket"} Executor`}</span>{report?.receivedAt === undefined ? null : <time className={cx("ml-auto", META)} dateTime={new Date(report.receivedAt).toISOString()}>{clock(report.receivedAt, Date.now())}</time>}</p>
            <p className={cx("m-0", META)}>{`to you · via Main · Report #${view.seq}`}</p>
            <div className="report-flags flex flex-wrap items-center gap-2 pt-3">
              {flag}
              {asking ? <span className="report-gate text-xs text-mute" role="note">확인함으로 닫을 수 없습니다. 아래 채팅에서 답해 주세요.</span> : null}
            </div>
            {report === undefined || !isResult(report.state) ? null : (
              <dl className="report-assurance m-0 mt-3 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 rounded-sm bg-page p-3 text-xs">
                <dt className="text-mute">독립 검증</dt><dd className="report-verification m-0 text-ink"><ProseText text={emphasisMarker(REPORT_EMPHASIS.verification, "ko", "확인되지 않음")} /></dd>
                <dt className="text-mute">근거</dt><dd className="report-evidence-source m-0 text-ink">{reportEvidence(report)?.trim() ? "작업자 제공 · 아래 보고에서 확인" : "제공되지 않음"}</dd>
              </dl>
            )}
          </header>
          {row === undefined ? <p className={cx("report-missing py-7 text-center", META)}>{reportNotice(status, () => retry((n) => n + 1))}</p> : (
            <div className="report-body mt-3 flex flex-col gap-3 text-base">
              <MarkdownFiles.Provider value={markdownFiles}>
                <ReportContent row={row} omitLead={repeatedLead} markdownKey={`${key}:${row.key ?? row.id}`} readFile={readFile} openQuestions={openQuestions} answerInterview={actions.answerInterview} newAnswerId={actions.newAnswerId} document />
              </MarkdownFiles.Provider>
              {hasInterview ? null : questions.map(({ id, text }) => <QuestionText key={id} text={text ?? ""} />)}
            </div>
          )}
          <WorkingIndicator view={view} />
        </article>
      </div>
      <div className="report-foot docfoot center-composer flex-none"><Composer view={view} /></div>
    </div>
    </LiveViews>
  );
}
