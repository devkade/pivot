// v29p's left sidebar, the same on the desktop and in the phone's left drawer: a first row that switches between the
// Inbox and the Ticket list (and folds the sidebar on the desktop), the Main row that opens Main in the centre, the list
// itself under its name and count, and a foot with the brand, the theme, the instance, the job list and settings. The
// connection, the Health board and the address are the drawer foot's on the phone; the desktop keeps them in the frame's
// status bar along its bottom, once, not in both (the owner's footer, kept from before v29p).

import { cx } from "../lib/cx.ts";
import { useMedia, useStore } from "../lib/hooks.ts";
import { inboxSections } from "../state/inbox.ts";
import { Connection, Health, Tailnet } from "./header.tsx";
import { Icon } from "./icons.tsx";
import { InboxList } from "./inbox.tsx";
import { TicketList } from "./tickets.tsx";

/** A sidebar's first-row icon button (v29p's .rail-top .ibtn): a pressed one is the view the sidebar shows. */
export const RAIL_BUTTON = "grid size-7 flex-none place-items-center rounded-sm text-mute hover:bg-block hover:text-ink aria-pressed:bg-[var(--selection)] aria-pressed:text-ink phone:size-(--target)";

/** v29p's first row of a sidebar: 36 px (44 on a phone) under one line, so all three columns start level. */
export const RAIL_TOP = "rail-top flex h-9 flex-none items-center gap-px border-b border-hair px-2 phone:h-11 phone:px-1";

/** `heading`: the brand is the page's one `h1` on the desktop; the phone names the page in its tab bar instead. */
export function LeftSide({
  onFold,
  heading = "h1",
  statusInFoot = true,
}: {
  readonly onFold?: () => void;
  readonly heading?: "h1" | "p";
  /** The connection, the Health board and the tailnet address in this foot, as the phone's drawer has them. */
  readonly statusInFoot?: boolean;
}) {
  const Brand = heading;
  const { state, actions } = useStore("frame", "view", "tabs", "tickets", "inbox-marks", "query", "theme");
  const dark = useMedia("(prefers-color-scheme: dark)");
  const sections = inboxSections(state.tickets, state.inbox);
  const pending = sections.stop.length + sections.decide.length + sections.report.length;
  const inbox = state.leftView === "inbox";
  const mainTab = state.view.kind === "main" && state.tabs.some((tab) => tab.kind === "main");
  const themeLabel = state.theme === "system" ? `테마: 시스템 (${dark ? "다크" : "라이트"}) · 누르면 라이트` : state.theme === "light" ? "테마: 라이트 · 누르면 다크" : "테마: 다크 · 누르면 시스템";
  return (
    <>
      <div className={RAIL_TOP}>
        <button type="button" className={cx(RAIL_BUTTON, "left-inbox")} aria-label="Inbox 보기" title="Inbox" aria-pressed={inbox} onClick={() => actions.setLeftView("inbox")}>
          <Icon name="tray" />
        </button>
        <button type="button" className={cx(RAIL_BUTTON, "left-tickets")} aria-label="Ticket 목록" title="Ticket 목록" aria-pressed={!inbox} onClick={() => actions.setLeftView("tickets")}>
          <Icon name="list" />
        </button>
        <span className="flex-1" />
        {onFold === undefined ? null : (
          <button type="button" className={cx(RAIL_BUTTON, "toggle-sidebar side-toggle")} aria-expanded="true" aria-label="왼쪽 사이드바 접기" title="왼쪽 사이드바" onClick={onFold}>
            <Icon name="fold" />
          </button>
        )}
      </div>
      <button
        type="button"
        className={cx("lnav ws-item mx-2 mt-1 flex min-w-0 flex-none items-center gap-2 rounded-sm px-2 py-1 text-left text-sm", mainTab ? "bg-[var(--selection)] text-ink" : "text-ink [box-shadow:inset_0_0_0_1px_var(--hair)] hover:bg-block")}
        aria-current={mainTab ? "page" : undefined}
        onClick={() => actions.openMainTab()}
      >
        {/* The same 20 px icon column and 8 px gap every row under it puts its state dot in, so the sidebar has one
            column of marks from the Main row down to the Ticket list. */}
        <span className="flex size-5 flex-none items-center justify-center text-mute"><Icon name="message" size={16} /></span>
        <span className="min-w-0 truncate">Main</span>
        <span className="flex-1" />
        <MainUnread />
        <span className="lnav-hint flex-none font-mono text-xs text-faint">중앙 탭으로 열기</span>
      </button>
      <div className="lview flex min-h-0 flex-1 flex-col">
        <div className="lview-h flex flex-none items-center gap-2 pt-3 pr-2 pb-1 pl-3">
          <h2 className="m-0 text-sm font-semibold text-ink">{inbox ? "Inbox" : "Tickets"}</h2>
          <Count value={inbox ? pending : state.tickets.length} />
        </div>
        {inbox ? null : (
          <div className="lsearch flex-none px-2 pb-2">
            <input
              className="title-search h-7 w-full min-w-0 rounded-sm bg-block px-2 py-0 text-sm placeholder:text-faint"
              type="search"
              placeholder="Ticket 검색"
              aria-label="Ticket 검색"
              value={state.query}
              onChange={(event) => actions.setQuery(event.currentTarget.value)}
            />
          </div>
        )}
        <div className="lscroll min-h-0 flex-1 overflow-y-auto overscroll-contain px-2 pb-3">{inbox ? <InboxList /> : <TicketList />}</div>
      </div>
      <footer className="lfoot side-foot grid flex-none gap-px border-t border-hair px-2 pt-1 pb-2">
        {/* One line: the brand and the instance on the left, the theme and settings on the right. The phone's drawer adds
            the connection, the Health board summary and the address, which take a row of their own there. */}
        <div className="brandrow flex h-8 items-center gap-2 pl-2">
          <span className="brand-logo grid size-4 flex-none place-items-center rounded-sm bg-brand text-on-brand" aria-hidden="true">
            <svg viewBox="0 0 24 24" className="size-2.5 fill-current" aria-hidden="true"><path d="M5 5h6v14H5zM13 5h6v6h-6z" /></svg>
          </span>
          <Brand className="brand m-0 text-sm font-semibold text-ink">Pivot</Brand>
          <Identity />
          <span className="flex-1" />
          {statusInFoot ? null : (
            <>
              <button type="button" className={cx(RAIL_BUTTON, "toggle-theme")} title={themeLabel} aria-label={themeLabel} onClick={() => actions.cycleTheme()}>
                <Icon name={dark ? "sun" : "moon"} />
              </button>
              <button type="button" className={cx(RAIL_BUTTON, "toggle-settings")} title="설정 (⌘, / Ctrl+,)" aria-label="설정" onClick={() => actions.setSettingsOpen(true)}>
                <Icon name="settings" size={16} />
              </button>
            </>
          )}
        </div>
        {statusInFoot ? (
          <div className="wsrow flex min-w-0 items-center gap-1 pl-2">
            <span className="flex min-w-0 flex-1 items-center gap-2 overflow-hidden whitespace-nowrap">
              <Connection />
              <Health />
              <Tailnet />
            </span>
            <button type="button" className={cx(RAIL_BUTTON, "toggle-theme")} title={themeLabel} aria-label={themeLabel} onClick={() => actions.cycleTheme()}>
              <Icon name={dark ? "sun" : "moon"} />
            </button>
            <button type="button" className={cx(RAIL_BUTTON, "toggle-settings")} title="설정 (⌘, / Ctrl+,)" aria-label="설정" onClick={() => actions.setSettingsOpen(true)}>
              <Icon name="settings" size={16} />
            </button>
          </div>
        ) : null}
      </footer>
    </>
  );
}

/**
 * v29p's count beside a name (`.lview-count`): how many the Inbox waits on, how many Tickets the list holds, and how
 * many of Main's answers nobody has looked at. One shape for all three, so a count reads the same wherever it sits.
 */
export function Count({ value, className, title }: { readonly value: number; readonly className?: string; readonly title?: string }) {
  return (
    <span className={cx("lview-count flex-none font-mono text-xs text-faint", className)} title={title}>
      {value}
    </span>
  );
}

/**
 * Main's answers nobody has looked at, counted on Main's own rows (the left sidebar's Main row, the phone's tab bar) in
 * the Inbox count's shape. They are not a toast: a popup over the page was what a person reading a Ticket did not want.
 * Opening or looking at Main clears them (state/actions/frame.ts).
 */
export function MainUnread({ className }: { readonly className?: string }) {
  const { state } = useStore("main-news");
  if (state.mainUnread === 0) return null;
  const count = state.mainUnread.toLocaleString("ko-KR");
  return <Count value={state.mainUnread} className={cx("lnav-count", className)} title={`읽지 않은 Main 답변 ${count}개`} />;
}

/** The instance beside the brand, its home as the tooltip; a home that is not the default reads in the warning tone. */
function Identity() {
  const { state } = useStore("access");
  const identity = state.access?.identity;
  const nonDefault = identity !== undefined && !identity.defaultHome;
  return (
    <span className={cx("identity min-w-0 truncate font-mono text-xs text-faint", nonDefault && "non-default-home text-warn")} title={identity?.home ?? ""}>
      <span className="identity-instance">{identity?.instance ?? ""}</span>
    </span>
  );
}
