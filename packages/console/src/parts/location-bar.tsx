// The location bar under the tabs (v29p): back and forward through the page's own visits, where the open view sits,
// and, for a Report's document, its fixed actions at the right end: its Ticket's session, Main on its arrival, and the
// quiet 확인함 while a result Report waits. Both shells draw it; the phone wraps the actions onto a row of their own.

import { cx } from "../lib/cx.ts";
import { useStore } from "../lib/hooks.ts";
import { reportRefOf, ticketOf, titleOf } from "../state/actions/index.ts";
import { isResult } from "../state/inbox.ts";
import type { View } from "../state/types.ts";
import { Icon } from "./icons.tsx";

const NAV = "location-nav grid size-7 flex-none place-items-center rounded-sm text-mute hover:bg-block hover:text-ink disabled:opacity-30 disabled:hover:bg-transparent phone:size-(--target)";
const ACTION = "report-action inline-flex min-h-7 flex-none items-center justify-center gap-1 rounded-sm px-2 text-sm whitespace-nowrap text-ink hover:bg-block phone:min-h-(--target) phone:[box-shadow:inset_0_0_0_1px_var(--soft)]";

/** The path of the open view: what it belongs to, then its own name. */
function Path({ view, title, linked }: { readonly view: View | undefined; readonly title: string; readonly linked: boolean }) {
  const parent = view?.kind === "report" ? "Inbox" : view?.kind === "ticket" || view?.kind === "all" ? "Tickets" : undefined;
  const name = view === undefined ? "새 탭" : view.kind === "report" ? `${view.ticketId} / Report #${view.seq}` : view.kind === "ticket" ? `${title} · 세션` : title;
  return (
    <p className="location-path m-0 flex min-w-0 flex-1 items-center gap-2 overflow-hidden px-2 text-sm whitespace-nowrap text-faint phone:min-h-10">
      {parent === undefined ? null : (
        <>
          <span className="flex-none">{parent}</span>
          <span className="flex-none" aria-hidden="true">›</span>
        </>
      )}
      <b className="min-w-0 truncate font-medium text-ink">{name}</b>
      {linked ? <span className="location-linked flex-none rounded-full bg-block px-2 text-xs leading-5 text-mute" title="오른쪽 Main과 같은 대화입니다">연동</span> : null}
    </p>
  );
}

/** A Report's fixed actions: its Ticket's session, Main on its arrival, and 확인함 while a result Report waits for one. */
function ReportActions({ view }: { readonly view: View & { kind: "report" } }) {
  const { state, actions } = useStore("tickets", "inbox-marks", ["conversation", "main"], ["ticket", view.ticketId]);
  // The Report as a mark names it; until Main's arrival or the Ticket's newest Report is on the page, it cannot be shown.
  const ref = reportRefOf(state, view);
  const latest = ticketOf(state, view)?.latestReport;
  const handled = state.inbox.marks[view.ticketId]?.handled;
  // Only the Ticket's newest Report can be handled (the core ignores an older one), and only a result waits for 확인함:
  // a question is answered, never closed by reading it.
  const waiting = latest !== undefined && latest.seq === view.seq && isResult(latest.state) && !(handled !== null && handled !== undefined && handled.seq === view.seq);
  return (
    <div className={cx("report-actions vb-actions ml-2 flex flex-none items-center gap-1 phone:m-0 phone:grid phone:w-full phone:gap-2 phone:px-1", waiting ? "phone:grid-cols-[1fr_1fr_auto]" : "phone:grid-cols-2")}>
      <button type="button" className={ACTION} onClick={() => actions.open({ kind: "ticket", id: view.ticketId })}>Ticket 세션으로</button>
      <button type="button" className={cx(ACTION, "disabled:opacity-60")} disabled={ref === undefined} onClick={() => actions.openReportInMain(view)}>Main 대화로</button>
      {waiting ? (
        <button
          type="button"
          className={cx(ACTION, "report-handle report-seen ml-1 [box-shadow:inset_0_0_0_1px_var(--soft)] phone:ml-0")}
          title="확인함: 이 보고를 Inbox에서 내립니다. Main과 Executor에게는 아무것도 보내지 않습니다"
          onClick={() => actions.confirmReport(view)}
        >
          <Icon name="check" size={14} />
          확인함
        </button>
      ) : null}
    </div>
  );
}

/** The bar under the tabs: back, forward, the open view's path, and a Report's actions. `view` is the tab shown, if any. */
export function LocationBar({ view }: { readonly view: View | undefined }) {
  const { state } = useStore("visit", "view", "tabs", "tickets");
  const { at, last } = state.visit;
  return (
    <nav className="location-bar viewbar flex min-h-9 flex-none flex-wrap items-center gap-px border-b border-hair bg-paper pr-2 pl-1 phone:has-[.vb-actions]:pb-2" aria-label="위치">
      <div className="flex min-w-0 flex-1 items-center gap-px">
        <button type="button" className={NAV} aria-label="뒤로" title="뒤로" disabled={at <= 0} onClick={() => history.back()}>
          <Icon name="back" size={16} />
        </button>
        <button type="button" className={NAV} aria-label="앞으로" title="앞으로" disabled={at >= last} onClick={() => history.forward()}>
          <Icon name="forward" size={16} />
        </button>
        <Path view={view} title={view === undefined ? "" : titleOf(state, view)} linked={view?.kind === "main"} />
      </div>
      {view?.kind === "report" ? <ReportActions view={view} /> : null}
    </nav>
  );
}
