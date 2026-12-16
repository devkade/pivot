// What one tab area shows under its own tab bar and location bar: a Report's document, Main (its head, its conversation
// and its composer), a Ticket's session or All with its composer, the job list, or a new tab's few ways in. Both areas of
// the desktop and the phone's two drawers draw the same body; only where it sits differs.

import { CONVERSATION_CLASS } from "../lib/classes.ts";
import { useStore } from "../lib/hooks.ts";
import { entriesOfView } from "../state/actions/index.ts";
import { inboxMainQuestions, inboxSections, questionView, reportTitle } from "../state/inbox.ts";
import { MAIN, viewKey } from "../state/store.ts";
import type { AreaId } from "../state/tab-areas.ts";
import type { View } from "../state/types.ts";
import { Composer } from "./composer.tsx";
import { Conversation } from "./conversation.tsx";
import { StopMain } from "./header.tsx";
import { Icon } from "./icons.tsx";
import { JobsPane } from "./jobs.tsx";
import { ReportPage } from "./report-page.tsx";
import { DocumentPage } from "./document-page.tsx";
import { TicketHead } from "./ticket-head.tsx";
import { Usage } from "./usage.tsx";

const NEW_ACTION = "new-tab-action flex w-full items-start gap-3 rounded-lg p-3 text-left text-sm text-ink [box-shadow:inset_0_0_0_1px_var(--soft)] hover:bg-block disabled:text-faint disabled:hover:bg-transparent";

/** `view`: the tab this area shows, or `undefined` when it has none (a hand-opened empty right area draws its own). */
export function ViewBody({ view, area }: { readonly view: View | undefined; readonly area: AreaId }) {
  if (view === undefined || view.kind === "new") return <NewTab area={area} />;
  if (view.kind === "document") return <DocumentPage key={viewKey(view)} view={view} />;
  if (view.kind === "report") return <ReportPage key={viewKey(view)} view={view} />;
  if (view.kind === "jobs") return <JobsPane />;
  if (view.kind === "main") return <MainBody />;
  return (
    <>
      <div className={CONVERSATION_CLASS}>
        <TicketHead view={view} />
        <Conversation view={view} />
      </div>
      <div className="center-composer flex-none">
        <Composer view={view} />
        <Usage view={view} />
      </div>
    </>
  );
}

/**
 * Main, in whichever area holds it: its head (the stop button, and that 확인함 sends nothing here), its conversation and
 * its composer. v29p had this head on the right sidebar alone; a Main tab needs it
 * wherever it is.
 */
function MainBody() {
  return (
    <div className="main-tab flex min-h-0 flex-1 flex-col">
      <div className="rhead mainbar-head flex flex-none items-center gap-2 px-3 pt-2 pb-1">
        <h2 className="mainbar-title m-0 text-sm font-semibold whitespace-nowrap text-ink">Main</h2>
        <span className="flex-1" />
        <StopMain withMain />
        <span className="rhead-sub truncate font-mono text-xs text-faint">확인함은 오지 않음</span>
      </div>
      <div className={CONVERSATION_CLASS}>
        <Conversation view={MAIN} />
      </div>
      <div className="center-composer flex-none">
        <Composer view={MAIN} />
        <Usage view={MAIN} />
      </div>
    </div>
  );
}

/** The next decision and result, with enough context to act before opening them. Its own rows open in the centre. */
function NewTab({ area }: { readonly area: AreaId }) {
  const { state, actions } = useStore("tickets", "inbox-marks", ["conversation", "main"]);
  const mainQuestions = inboxMainQuestions(entriesOfView(state, MAIN), state.inboxMainSeen);
  const sections = inboxSections(state.tickets, state.inbox, mainQuestions);
  const asking = [...sections.stop, ...sections.decide];
  const done = [
    ...sections.main.map((row) => ({ kind: "main" as const, key: row.id, at: row.receivedAt, row })),
    ...sections.report.map((row) => ({ kind: "ticket" as const, key: row.ticket.ticketId, at: row.receivedAt, row })),
  ].sort((a, b) => b.at - a.at || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  const first = done[0];
  const question = asking[0];
  const firstTitle = first === undefined
    ? "새로 도착한 결과가 없습니다"
    : first.kind === "main" ? first.row.question.text || "질문 보고" : reportTitle(first.row.text) || first.row.ticket.title || "결과 보고";
  const firstMeta = first === undefined ? null : first.kind === "main"
    ? <><span className="line-clamp-1 text-xs text-mute">Main · 질문 보고</span><span className="text-xs">질문 열고 답변하기 →</span></>
    : <><span className="line-clamp-1 text-xs text-mute">{first.row.ticket.displayId ?? first.row.ticket.ticketId} · {first.row.ticket.title}</span><span className="text-xs">결과와 근거 확인하기 →</span></>;
  return (
    <div className="new-tab body-empty grid min-h-full flex-1 auto-rows-max content-center-safe justify-center gap-3 overflow-y-auto px-6 py-8 [grid-template-columns:min(440px,100%)]" data-area={area}>
      <h2 className="m-0 mb-1 text-lg font-semibold text-ink">지금 확인할 것</h2>
      <button
        type="button"
        className={`${NEW_ACTION} new-tab-decision`}
        aria-label="정할 것 열기"
        aria-describedby="new-tab-question"
        disabled={question === undefined}
        onClick={() => {
          if (question !== undefined) actions.open(questionView(question, entriesOfView(state, MAIN)), "center");
        }}
      >
        <Icon name="report" size={16} />
        <span className="flex min-w-0 flex-1 flex-col gap-1 [overflow-wrap:anywhere]">
          <span className="text-xs text-mute">정할 것 · {asking.length}건</span>
          <strong id="new-tab-question" className="line-clamp-3 font-medium">{question?.question.text || (question === undefined ? "답변을 기다리는 질문이 없습니다" : question.ticket.title || "질문 확인")}</strong>
          {question === undefined ? null : <><span className="line-clamp-1 text-xs text-mute">{question.ticket.displayId ?? question.ticket.ticketId} · {question.ticket.title}</span><span className="text-xs">{question.question.blocking ? "작업이 답변을 기다립니다 · " : ""}질문 열고 답변하기 →</span></>}
        </span>
      </button>
      <button
        type="button"
        className={`${NEW_ACTION} new-tab-result`}
        aria-label="새 도착 보고 열기"
        aria-describedby="new-tab-result-title"
        disabled={first === undefined}
        onClick={() => {
          if (first === undefined) return;
          if (first.kind === "main") actions.openMainQuestion(first.row.question.id);
          else actions.openReport(first.row.ticket.ticketId, { receivedAt: first.row.receivedAt, ...(first.row.seq === undefined ? {} : { seq: first.row.seq }) });
        }}
      >
        <Icon name="report" size={16} />
        <span className="flex min-w-0 flex-1 flex-col gap-1 [overflow-wrap:anywhere]">
          <span className="text-xs text-mute">새 도착 · {done.length}건</span>
          <strong id="new-tab-result-title" className="line-clamp-3 font-medium">{firstTitle}</strong>
          {firstMeta}
        </span>
      </button>
      <button type="button" className={NEW_ACTION} onClick={() => actions.openMain()}>
        <Icon name="message" size={16} />
        <span>Main</span>
      </button>
      {asking.length === 0 && done.length === 0 ? <p className="new-tab-note m-0 mt-2 text-center text-xs text-faint">Inbox를 모두 처리했습니다</p> : null}
    </div>
  );
}
