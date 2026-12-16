// v29p's left sidebar, the same on the desktop and in the phone's left drawer: a first row that switches between the
// Inbox and the Ticket list (and folds the sidebar on the desktop), the Main row that opens Main in the centre, the list
// itself under its name and count, and a foot with the brand, the instance, the usage button, the theme and settings. The
// connection, the Health board and the address are the drawer foot's on the phone; the desktop keeps them in the frame's
// status bar along its bottom, once, not in both (the owner's footer, kept from before v29p).

import { cx } from "../lib/cx.ts";
import { useMedia, useStore } from "../lib/hooks.ts";
import { entriesOfView } from "../state/actions/index.ts";
import { inboxMainQuestions, inboxSections } from "../state/inbox.ts";
import { MAIN } from "../state/store.ts";
import { Connection, Health, Tailnet } from "./header.tsx";
import { Icon } from "./icons.tsx";
import { LeftPanes } from "./left-panes.tsx";

import { Count, RAIL_BUTTON } from "./rail.tsx";
export { Count, RAIL_BUTTON, RAIL_TOP } from "./rail.tsx";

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
  const { state, actions } = useStore("frame", "view", "tabs", "tickets", "inbox-marks", "query", "theme", ["conversation", "main"]);
  const dark = useMedia("(prefers-color-scheme: dark)");
  const sections = inboxSections(state.tickets, state.inbox, inboxMainQuestions(entriesOfView(state, MAIN), state.inboxMainSeen));
  const pending = sections.stop.length + sections.decide.length + sections.report.length + sections.main.length;
  const mainTab = state.view.kind === "main";
  const themeLabel = state.theme === "system" ? `테마: 시스템 (${dark ? "다크" : "라이트"}) · 누르면 라이트` : state.theme === "light" ? "테마: 라이트 · 누르면 다크" : "테마: 다크 · 누르면 시스템";
  return (
    <>
      <LeftPanes pending={pending} onFold={onFold}>
      <button
        type="button"
        className={cx("lnav ws-item mx-2 mt-1 flex min-w-0 flex-none items-center gap-2 rounded-sm px-2 py-1 text-left text-sm text-ink", mainTab ? "bg-[var(--selection)]" : "hover:bg-block")}
        title="Main으로 (있는 영역으로, Alt+M)"
        aria-current={mainTab ? "page" : undefined}
        onClick={() => actions.openMain()}
      >
        {/* The same 20 px icon column and 8 px gap every row under it puts its state dot in, so the sidebar has one
            column of marks from the Main row down to the Ticket list. */}
        <span className="flex size-5 flex-none items-center justify-center text-brand"><Icon name="message" size={16} /></span>
        <span className="min-w-0 truncate">Main</span>
        <span className="flex-1" />
        <MainUnread />
        <span aria-hidden="true" className="lnav-hint flex-none font-mono text-xs text-faint">↗</span>
      </button>
      </LeftPanes>
      <footer className="lfoot side-foot grid flex-none gap-px border-t border-hair px-2 pt-1 pb-2">
        {/* One line: the brand, the instance and usage on the left, the theme and settings on the right. The phone's
            drawer adds the connection, the Health board summary and the address, which take a row of their own there. */}
        <div className="brandrow flex h-8 min-w-0 items-center gap-1 pl-2">
          <span className="brand-logo grid size-4 flex-none place-items-center rounded-sm bg-brand text-on-brand" aria-hidden="true">
            <svg viewBox="0 0 24 24" className="size-2.5 fill-current" aria-hidden="true"><path d="M5 5h6v14H5zM13 5h6v6h-6z" /></svg>
          </span>
          <Brand className="brand m-0 text-sm font-semibold text-ink">Pivot</Brand>
          <Identity />
          <span className="flex-1" />
          <button type="button" className={cx(RAIL_BUTTON, "toggle-usage")} title="사용량" aria-label="사용량" onClick={() => actions.setPage("usage")}>
            <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true"><path d="M3 14V9M8 14V2M13 14V6" stroke="currentColor" strokeWidth="2" /></svg>
          </button>
          {statusInFoot ? null : (
            <>
              <button type="button" className={cx(RAIL_BUTTON, "toggle-theme")} title={themeLabel} aria-label={themeLabel} onClick={() => actions.cycleTheme()}>
                <Icon name={dark ? "sun" : "moon"} />
              </button>
              <button type="button" className={cx(RAIL_BUTTON, "toggle-settings")} title="설정 (⌘, / Ctrl+,)" aria-label="설정" onClick={() => actions.setPage("settings")}>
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
            <button type="button" className={cx(RAIL_BUTTON, "toggle-settings")} title="설정 (⌘, / Ctrl+,)" aria-label="설정" onClick={() => actions.setPage("settings")}>
              <Icon name="settings" size={16} />
            </button>
          </div>
        ) : null}
      </footer>
    </>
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
