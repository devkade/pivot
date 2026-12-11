// What the centre column shows under its tab bar and location bar (v29p): a Report's document, Main in its linked tab
// (one wide column), a Ticket's session or All with its composer, the job list, or a new tab's few ways in. Both
// shells draw it; only where it sits differs.

import { CONVERSATION_CLASS } from "../lib/classes.ts";
import { useStore } from "../lib/hooks.ts";
import { entriesOfView } from "../state/actions/index.ts";
import { askingReportSeq, inboxSections } from "../state/inbox.ts";
import { MAIN, viewKey } from "../state/store.ts";
import type { View } from "../state/types.ts";
import { Composer } from "./composer.tsx";
import { Conversation } from "./conversation.tsx";
import { Icon } from "./icons.tsx";
import { JobsPane } from "./jobs.tsx";
import { ReportPage } from "./report-page.tsx";
import { DocumentPage } from "./document-page.tsx";
import { TicketHead } from "./ticket-head.tsx";
import { Usage } from "./usage.tsx";

const NEW_ACTION = "new-tab-action flex h-10 w-full items-center gap-3 rounded-lg px-3 text-left text-sm text-ink [box-shadow:inset_0_0_0_1px_var(--soft)] hover:bg-block disabled:text-faint disabled:hover:bg-transparent";

/** `view`: the tab shown, or `undefined` when the centre has none (Main opened in its sidebar alone). */
export function Center({ view }: { readonly view: View | undefined }) {
  if (view === undefined || view.kind === "new") return <NewTab />;
  if (view.kind === "document") return <DocumentPage key={viewKey(view)} view={view} />;
  if (view.kind === "report") return <ReportPage key={viewKey(view)} view={view} />;
  if (view.kind === "jobs") return <JobsPane />;
  if (view.kind === "main") {
    return (
      <div className="main-tab flex min-h-0 flex-1 flex-col">
        <div className={CONVERSATION_CLASS}>
          <Conversation view={MAIN} />
        </div>
        <div className="center-composer main-tab-composer flex-none">
          <Composer view={MAIN} />
          <Usage view={MAIN} />
        </div>
      </div>
    );
  }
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

/** v29p's new tab: the first question and the first result waiting in the Inbox, and Main. */
function NewTab() {
  const { state, actions } = useStore("tickets", "inbox-marks", ["conversation", "main"]);
  const sections = inboxSections(state.tickets, state.inbox);
  const asking = [...sections.stop, ...sections.decide];
  const done = sections.report;
  const first = done[0];
  const question = asking[0];
  return (
    <div className="new-tab body-empty grid min-h-full flex-1 content-center justify-center gap-2 overflow-y-auto px-6 py-8 [grid-template-columns:min(300px,100%)]">
      <button
        type="button"
        className={NEW_ACTION}
        disabled={first === undefined}
        onClick={() => first !== undefined && actions.openReport(first.ticket.ticketId, { receivedAt: first.receivedAt, ...(first.seq === undefined ? {} : { seq: first.seq }) })}
      >
        <Icon name="report" size={16} />
        <span>새 도착 보고 열기</span>
      </button>
      <button
        type="button"
        className={NEW_ACTION}
        disabled={question === undefined}
        onClick={() => {
          if (question === undefined) return;
          const seq = askingReportSeq(entriesOfView(state, MAIN), question.ticket.ticketId, question.question.id);
          actions.open(seq === undefined ? { kind: "ticket", id: question.ticket.ticketId } : { kind: "report", ticketId: question.ticket.ticketId, seq });
        }}
      >
        <Icon name="report" size={16} />
        <span>정할 것 열기</span>
      </button>
      <button type="button" className={NEW_ACTION} onClick={() => actions.openMainTab()}>
        <Icon name="message" size={16} />
        <span>Main</span>
      </button>
      <p className="new-tab-note m-0 mt-2 text-center font-mono text-xs text-faint">
        {asking.length > 0 || done.length > 0 ? `정할 것 ${asking.length}건 · 새 도착 ${done.length}건이 Inbox에 있습니다` : "Inbox를 모두 처리했습니다"}
      </p>
    </div>
  );
}
