// The location bar under the tabs (v29p): back and forward through the page's own visits, where the open view sits,
// and, for a Report's document, its fixed actions at the right end. Both shells draw it; the phone wraps the actions
// onto a row of their own.

import { cx } from "../lib/cx.ts";
import { useStore } from "../lib/hooks.ts";
import { reportRefOf, ticketOf, titleOf } from "../state/actions/index.ts";
import { isResult } from "../state/inbox.ts";
import type { View } from "../state/types.ts";
import { Icon } from "./icons.tsx";

const NAV = "location-nav grid size-(--target) flex-none place-items-center rounded-sm text-mute hover:bg-block hover:text-ink disabled:opacity-40 disabled:hover:bg-transparent";
const ACTION = "report-action min-h-(--target) rounded-sm border border-soft px-2 text-xs text-ink hover:bg-block";

/** The path of the open view: what it belongs to, then its own name. */
function Path({ view, title }: { readonly view: View; readonly title: string }) {
  const parent = view.kind === "report" ? "Inbox" : view.kind === "ticket" ? "Ticket" : undefined;
  const name = view.kind === "report" ? `${view.ticketId} / Report #${view.seq}` : title;
  return (
    <p className="location-path m-0 flex min-w-0 flex-1 items-center gap-2 truncate text-sm text-mute">
      {parent === undefined ? null : (
        <>
          <span className="flex-none">{parent}</span>
          <span className="flex-none text-faint" aria-hidden="true">›</span>
        </>
      )}
      <b className="min-w-0 truncate font-semibold text-ink">{name}</b>
    </p>
  );
}

/** A Report's three fixed actions: its Ticket's session, its card in Main, and 처리 while it waits for one. */
function ReportActions({ view }: { readonly view: View & { kind: "report" } }) {
  const { state, actions } = useStore("tickets", "inbox-marks", ["conversation", "main"], ["ticket", view.ticketId]);
  // The Report as a mark names it; until Main's card or the Ticket's newest Report is on the page, it cannot be shown.
  const ref = reportRefOf(state, view);
  const latest = ticketOf(state, view)?.latestReport;
  const handled = state.inbox.marks[view.ticketId]?.handled;
  // Only the Ticket's newest Report can be handled (the core ignores an older one), and only a result waits for 처리.
  const waiting = latest !== undefined && latest.seq === view.seq && isResult(latest.state) && !(handled !== null && handled !== undefined && handled.seq === view.seq);
  return (
    <div className="report-actions flex flex-none items-center gap-2 phone:grid phone:w-full phone:grid-cols-3">
      <button type="button" className={ACTION} onClick={() => actions.open({ kind: "ticket", id: view.ticketId })}>Ticket 세션으로</button>
      <button type="button" className={cx(ACTION, "disabled:opacity-60")} disabled={ref === undefined} onClick={() => ref !== undefined && actions.showReportInMain(view.ticketId, ref)}>Main 대화로</button>
      {waiting ? (
        <button
          type="button"
          className={cx(ACTION, "report-handle border-brand bg-brand font-semibold text-on-brand hover:bg-brand")}
          title="처리하면 Main과 이 Ticket의 Executor에게 처리했다는 알림이 갑니다"
          onClick={() => actions.handleReport(view.ticketId, { seq: view.seq, receivedAt: latest.receivedAt })}
        >
          처리
        </button>
      ) : null}
    </div>
  );
}

/** The bar under the tabs: back, forward, the open view's path, and a Report's actions. */
export function LocationBar({ view }: { readonly view: View }) {
  const { state } = useStore("visit", "view", "tickets");
  const { at, last } = state.visit;
  return (
    <nav className="location-bar flex flex-none flex-wrap items-center gap-x-2 gap-y-1 border-b border-hair bg-paper px-2 py-1" aria-label="위치">
      <div className="flex min-w-0 flex-1 items-center gap-1">
        <button type="button" className={NAV} aria-label="뒤로" title="뒤로" disabled={at <= 0} onClick={() => history.back()}>
          <Icon name="back" size={16} />
        </button>
        <button type="button" className={NAV} aria-label="앞으로" title="앞으로" disabled={at >= last} onClick={() => history.forward()}>
          <Icon name="forward" size={16} />
        </button>
        <Path view={view} title={titleOf(state, view)} />
      </div>
      {view.kind === "report" ? <ReportActions view={view} /> : null}
    </nav>
  );
}
