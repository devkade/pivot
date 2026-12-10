import { type CSSProperties, type MouseEvent, useCallback, useLayoutEffect, useRef, useState } from "react";
import { cx } from "../lib/cx.ts";
import { CONVERSATION_CLASS } from "../lib/classes.ts";
import { useMedia, useStore, useStoreEvent } from "../lib/hooks.ts";
import { Composer } from "../parts/composer.tsx";
import { Conversation } from "../parts/conversation.tsx";
import { Connection, Health, Identity, StopMain, Tailnet, Update } from "../parts/header.tsx";
import { Icon, type IconName } from "../parts/icons.tsx";
import { JobsPane } from "../parts/jobs.tsx";
import { PaneGutter } from "../parts/pane-gutter.tsx";
import { InboxList } from "../parts/inbox.tsx";
import { PlanCardPane } from "../parts/plans.tsx";
import { inboxRows, inboxSections } from "../state/inbox.ts";
import { TicketHead } from "../parts/ticket-head.tsx";
import { TicketList } from "../parts/tickets.tsx";
import { Usage } from "../parts/usage.tsx";
import { lookOf } from "../state/model.ts";
import { JOBS, MAIN, viewKey } from "../state/store.ts";
import { BODY_MIN, fitWidths, INBOX_RAIL, maxWidthFor, PANE_DEFAULT, type ResizablePane } from "../state/widths.ts";
import { BODY_PANEL_ID, TabStrip, tabId } from "./desktop-tabs.tsx";

// At 1230 px, the default 232 px Workspace sidebar, 288 px Inbox list and 380 px Main leave the body 330 px to read and
// write in. Narrower than that the Workspace sidebar and the Inbox list each lie over the body, one at a time. Each of
// the three columns' boundaries can be dragged, moved with the arrow keys, or put back to its default with a
// double-click (parts/pane-gutter.tsx); widths.ts keeps the range and the room the body must keep.
const NARROW_QUERY = "(max-width: 1229px)";
const TB = "tb inline-flex min-h-7 min-w-7 items-center justify-center gap-1 rounded-sm px-1 text-xs text-mute hover:bg-block hover:text-ink aria-pressed:bg-block aria-pressed:text-ink";
const REGION_TITLE = "m-0 text-xs font-semibold text-mute";
const COMPOSER = "center-composer flex-none";

type FocusRegion = "main" | "sidebar" | "inbox" | "body";
// A narrow window has no room for a sidebar column: one of its two panes lies over the body, on request.
type Peek = "sidebar" | "inbox" | undefined;
// The Inbox rail's dots, by the tone the list already gives each status.
const DOT: Readonly<Record<string, string>> = {
  working: "bg-ink",
  completed: "bg-ok",
  failed: "bg-error",
  blocked: "bg-error",
  attention: "bg-warn",
  muted: "bg-faint",
};

type ToggleProps = {
  name: string;
  label: string;
  icon: IconName;
  text?: string;
  onClick: () => void;
  pressed?: boolean;
};

type RailProps = {
  readonly waiting: number;
  readonly dots: readonly { readonly id: string; readonly title: string; readonly tone: string }[];
  readonly onOpen: () => void;
};

/** The folded Inbox: a 40 px rail with the number of decisions and one dot per decision. */
function InboxRail({ waiting, dots, onOpen }: RailProps) {
  return (
    <button
      type="button"
      className="inbox-rail flex flex-none flex-col items-center gap-2 overflow-hidden border-r border-hair bg-chrome py-2 text-mute hover:bg-block hover:text-ink"
      style={{ width: INBOX_RAIL }}
      aria-label={waiting > 0 ? `Inbox 목록 펴기 · 기다리는 항목 ${waiting}건` : "Inbox 목록 펴기"}
      title="Inbox 목록 펴기 (])"
      onClick={onOpen}
    >
      <Icon name="inbox" />
      {waiting > 0 && <span className="min-w-[18px] rounded-full bg-warn px-1 text-center text-xs font-bold text-paper [line-height:18px]">{waiting}</span>}
      <span className="flex min-h-0 flex-col gap-2 overflow-hidden">
        {dots.map((ticket) => (
          <span key={ticket.id} title={ticket.title} className={cx("size-1.5 flex-none rounded-full", DOT[ticket.tone] ?? "bg-faint")} />
        ))}
      </span>
    </button>
  );
}

/** A tab-bar toggle: a pressed button for a region that is shown, and the pressed background is what says so. */
function Toggle({ name, label, icon, text, onClick, pressed }: ToggleProps) {
  return (
    <button
      type="button"
      className={cx(TB, name)}
      title={label}
      aria-label={text === undefined ? label : undefined}
      aria-pressed={pressed}
      onClick={onClick}
    >
      <Icon name={icon} />
      {text !== undefined && <span>{text}</span>}
    </button>
  );
}

export function Desktop() {
  const { actions, store, state } = useStore("frame", "view", "query", "tickets", "inbox-marks", "plans", "theme");
  const narrow = useMedia(NARROW_QUERY);
  const dark = useMedia("(prefers-color-scheme: dark)");
  // Narrow windows overlay the Workspace sidebar or the Inbox list on the body; peeking doesn't change the saved
  // wide-window sidebar preference.
  const [peek, setPeek] = useState<Peek>();
  const sideShown = narrow ? peek === "sidebar" : !state.sidebarHidden;
  const inboxShown = narrow ? peek === "inbox" : true;
  const folded = !narrow && state.listHidden;
  // The rail counts only what waits on a person (멈춤, 계획 and 결정), one dot each; unread Reports are not a number.
  const sections = inboxSections(state.tickets, state.inbox, state.plans);
  const decisions = inboxRows(sections);
  const waiting = decisions.length;
  // A card's dot takes the tone a waiting decision has: it is neither running nor finished.
  const dots = decisions.map((row) =>
    row.kind === "plan"
      ? { id: row.id, title: row.plan.title, tone: "attention" }
      : { id: `${row.ticket.ticketId}:${row.question.id ?? row.question.askedAt}`, title: row.question.text ?? row.ticket.title ?? row.ticket.ticketId, tone: lookOf(row.ticket.status).tone },
  );
  const hidden = state.mainHidden;
  const wide = state.mainWide && !hidden;
  // An enlarged Main covers the body and the Inbox inside it, and the body is inert, so neither is in reach; the body's
  // bar stays above Main so its toggles remain reachable.
  const inboxListShown = !wide && (narrow ? inboxShown : !state.listHidden);
  const tab = state.view.kind !== "main";
  const jobs = state.view.kind === "jobs";
  const themeLabel = state.theme === "system" ? `테마: 시스템 (${dark ? "다크" : "라이트"}) · 누르면 라이트` : state.theme === "light" ? "테마: 라이트 · 누르면 다크" : "테마: 다크 · 누르면 시스템";
  // The frame's measured width: what the columns may take without squeezing the body below its reading width. The first
  // paint has no measurement yet and shows the saved widths; the layout effect fills it in before the next paint.
  const [frameWidth, setFrameWidth] = useState<number | undefined>(undefined);
  const frame = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const node = frame.current;
    if (node === null) return;
    setFrameWidth(node.clientWidth);
    const observer = new ResizeObserver(() => setFrameWidth(node.clientWidth));
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  const widths = { sidebar: state.sidebarWidth, inbox: state.inboxWidth, main: state.mainWidth } as const;
  // A narrow window overlays the Workspace sidebar and the Inbox list; only a wide one spends width on them.
  const shown = { sidebar: sideShown && !narrow, inbox: inboxListShown && !narrow, main: !hidden && !narrow };
  // The folded Inbox is a fixed rail, not a resizable pane, but it still spends width: count it against the room the
  // body keeps, so folding the list cannot squeeze the Ticket column below it.
  const room = (frameWidth ?? Number.POSITIVE_INFINITY) - BODY_MIN - (folded ? INBOX_RAIL : 0);
  const fitted = frameWidth === undefined ? widths : fitWidths(widths, shown, room);
  const columns: CSSProperties & Record<"--side-w" | "--main-w", string> = {
    "--side-w": narrow || !sideShown ? "0px" : `${fitted.sidebar}px`,
    "--main-w": hidden ? "0px" : narrow ? "clamp(240px, 32vw, 380px)" : `${fitted.main}px`,
  };
  const maxOf = (pane: ResizablePane) => maxWidthFor(pane, fitted, shown, room);
  const resizeTo = (pane: ResizablePane) => (width: number) => actions.setPaneWidth(pane, width);
  const reset = (pane: ResizablePane) => () => actions.setPaneWidth(pane, PANE_DEFAULT[pane]);

  const pendingFocus = useRef<FocusRegion | undefined>(undefined);
  const sessionFocus = useRef(false);

  const rememberFocus = useCallback(() => {
    const focused = document.activeElement;
    if (!frame.current?.contains(focused)) return;
    if (focused?.closest(".mainbar")) pendingFocus.current = "main";
    else if (focused?.closest(".sidebar")) pendingFocus.current = "sidebar";
    else if (focused?.closest(".inbox")) pendingFocus.current = "inbox";
    else if (focused?.closest(".body")) pendingFocus.current = "body";
    else pendingFocus.current = undefined;
  }, []);

  function closePeek() {
    rememberFocus();
    setPeek(undefined);
  }

  function toggleInbox() {
    rememberFocus();
    if (inboxListShown) {
      if (narrow) setPeek(undefined);
      else actions.setListHidden(true);
      return;
    }
    if (wide) actions.setMainWide(false);
    if (narrow) setPeek("inbox");
    else actions.setListHidden(false);
  }

  useStoreEvent("frame", rememberFocus);
  // Main's reading line survives a width change. A wider Main re-wraps every row, and the browser's own scroll
  // anchoring cannot follow it: the scroller's height changes with the column, which switches anchoring off (#334).
  // The row at the top and its offset are taken before the frame changes and put back after it; a person reading the
  // newest line stays at the end instead, where a wider column would otherwise leave them behind.
  const reading = useRef<{ readonly key: string; readonly offset: number } | "end" | undefined>(undefined);
  const mainScroller = useCallback(() => {
    const scroller = frame.current?.querySelector<HTMLElement>(`.conv[data-view="${viewKey(MAIN)}"] .conv-scroller`);
    // A hidden Main has no column: its rows are laid out at no width, so nothing there is worth remembering.
    return scroller !== null && scroller !== undefined && scroller.getBoundingClientRect().width >= 1 ? scroller : undefined;
  }, []);
  const rememberReading = useCallback(() => {
    const scroller = mainScroller();
    if (scroller === undefined) return;
    if (scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight <= 2) {
      reading.current = "end";
      return;
    }
    const top = scroller.getBoundingClientRect().top;
    const row = [...scroller.querySelectorAll<HTMLElement>(".conv-rows > [data-row-key]")].find((node) => node.getBoundingClientRect().bottom > top + 1);
    const key = row?.getAttribute("data-row-key");
    reading.current = row === undefined || key === null || key === undefined ? undefined : { key, offset: row.getBoundingClientRect().top - top };
  }, [mainScroller]);
  useStoreEvent("frame", rememberReading);
  // Put that back, once the new column has been laid out. Clamped by the scroller's own end either way.
  useLayoutEffect(() => {
    const anchor = reading.current;
    reading.current = undefined;
    if (anchor === undefined) return;
    const scroller = mainScroller();
    if (scroller === undefined) return;
    if (anchor === "end") {
      scroller.scrollTop = scroller.scrollHeight;
      return;
    }
    const row = scroller.querySelector<HTMLElement>(`.conv-rows > [data-row-key="${CSS.escape(anchor.key)}"]`);
    if (row !== null) scroller.scrollTop += row.getBoundingClientRect().top - scroller.getBoundingClientRect().top - anchor.offset;
  });
  // Every Inbox entry point (the sidebar, the palette) ends here; a narrow window opens its overlay too.
  useStoreEvent("inbox", () => {
    rememberFocus();
    if (narrow) setPeek("inbox");
  });
  // The palette's list row and `]` show the Inbox when it is not in sight (an enlarged Main hides the body), else
  // fold it: the saved rail wide, the overlay narrow.
  useStoreEvent("inbox-list", toggleInbox);
  useStoreEvent("settings", rememberFocus);
  useStoreEvent("view", closePeek);
  // The palette shows the fold or unfold its row would perform, whatever made the list visible.
  useLayoutEffect(() => {
    actions.setInboxListShown(inboxListShown);
  }, [inboxListShown, actions]);
  useLayoutEffect(() => {
    // Remember focus before the narrower layout can hide a previously visible sidebar.
    const media = matchMedia(NARROW_QUERY);
    const resetPeek = () => {
      rememberFocus();
      setPeek(undefined);
    };
    media.addEventListener("change", resetPeek);
    return () => media.removeEventListener("change", resetPeek);
  }, [rememberFocus]);

  // A hidden or inert region may have already lost focus by the time React has committed it.
  useLayoutEffect(() => {
    rememberFocus();
    if (sessionFocus.current) {
      sessionFocus.current = false;
      if (!sideShown) frame.current?.querySelector<HTMLElement>(".body .composer-input")?.focus();
      return;
    }
    const region = pendingFocus.current;
    pendingFocus.current = undefined;
    if (hidden && region === "main") frame.current?.querySelector<HTMLElement>(".toggle-main")?.focus();
    if (!sideShown && region === "sidebar") frame.current?.querySelector<HTMLElement>(".toggle-sidebar")?.focus();
    if (region === "inbox" && folded) frame.current?.querySelector<HTMLElement>(".inbox-rail")?.focus();
    // The narrow Inbox lies over the body and is gone; focus goes to what it opened, not to a hidden row.
    if (region === "inbox" && narrow && !inboxShown) {
      const composer = frame.current?.querySelector<HTMLElement>(".body .composer-input");
      if (composer) composer.focus();
      else {
        const body = frame.current?.querySelector<HTMLElement>(".body");
        if (body) body.tabIndex = -1;
        body?.focus();
      }
    }
    if (wide && region === "body") frame.current?.querySelector<HTMLElement>(".mainbar .composer-input")?.focus();
  });

  function setSidebarShown(next: boolean) {
    if (narrow) {
      rememberFocus();
      setPeek(next ? "sidebar" : undefined);
    } else actions.setSidebarHidden(!next);
  }

  // Folding from the pane's own header or its handle. A narrow window folds its overlay with the same gesture that `]`
  // uses, so the header and the key never disagree; a wide one saves the fold to its rail.
  function foldInbox() {
    rememberFocus();
    if (narrow) {
      setPeek(undefined);
      return;
    }
    actions.setListHidden(true);
  }

  // The Main workspace: Main covers the body, and the body's tabs stay under it.
  function openMain() {
    actions.open(MAIN);
    actions.setMainWide(true);
  }

  function onInboxClick(event: MouseEvent<HTMLElement>) {
    // Picking from the list closes it, including the item that's already open.
    if (event.target instanceof Element && event.target.closest(".inbox-row")) closePeek();
  }

  function onSidebarClick(event: MouseEvent<HTMLElement>) {
    // A narrow sidebar is the drawer: picking a Ticket closes it, even the Ticket that is already open, and the
    // session it opens takes focus.
    if (!narrow) return;
    if (!(event.target instanceof Element) || event.target.closest(".nav-item") === null) return;
    rememberFocus();
    sessionFocus.current = true;
    setPeek(undefined);
  }

  // The sidebar's compose button: Main in sight, its field ready for a new message.
  function newMessage() {
    actions.open(MAIN);
    requestAnimationFrame(() => frame.current?.querySelector<HTMLElement>(".mainbar .composer-input")?.focus());
  }

  return (
    <div
      ref={frame}
      // The owner's footer, kept after #404: a 28 px status bar runs the window's bottom under all three columns (D6).
      // Every region names its cell, so the shell places them rather than the browser's auto-placement.
      className="frame desk relative grid h-full grid-rows-[minmax(0,1fr)_28px] grid-cols-[var(--side-w)_minmax(0,1fr)_var(--main-w)] [grid-template-areas:'side_body_aux'_'status_status_status']"
      data-narrow={narrow}
      data-main-wide={wide}
      style={columns}
    >
      {/* biome-ignore lint/a11y/useKeyWithClickEvents: The Ticket rows are native buttons; this click only closes the narrow overlay. */}
      <aside
        aria-label="Workspace"
        className={cx(
          "sidebar flex min-w-0 flex-col overflow-hidden border-r border-hair bg-chrome",
          narrow ? "z-5 w-[min(18rem,100%)] [box-shadow:0_8px_24px_rgb(0_0_0/0.18)] [grid-area:body]" : "[grid-area:side]",
          narrow && "justify-self-start",
        )}
        hidden={!sideShown}
        onClick={onSidebarClick}
      >
        <div className="side-top flex-none px-3 pt-3">
          <div className="flex items-center gap-2">
            <h1 className="brand m-0 text-sm font-semibold">Pivot</h1>
            {narrow && (
              <button type="button" className="side-close ml-auto grid size-7 place-items-center rounded-sm text-mute hover:bg-block hover:text-ink" title="사이드바 닫기" aria-label="사이드바 닫기" onClick={() => setPeek(undefined)}>
                <Icon name="close" size={14} />
              </button>
            )}
          </div>
          <div className="side-search mt-2 flex items-center gap-1">
            <input
              className="title-search h-7 min-w-0 flex-1 rounded-sm border border-soft bg-paper px-2 py-0 text-sm"
              type="search"
              placeholder="예: 빌드"
              aria-label="Ticket 검색"
              value={state.query}
              onChange={(event) => {
                actions.setQuery(event.currentTarget.value);
                // The list the search filters is the sidebar's own, but an enlarged Main hides the body it opens in.
                if (wide) actions.setMainWide(false);
              }}
            />
            <button type="button" className="side-compose grid size-7 flex-none place-items-center rounded-sm border border-solid border-soft text-mute hover:bg-block hover:text-ink" title="Main에게 새 메시지" aria-label="Main에게 새 메시지" onClick={newMessage}>
              <Icon name="compose" size={18} />
            </button>
          </div>
        </div>
        <nav className="ws-items flex flex-col gap-1 px-2 py-2" aria-label="Workspace">
          <button
            type="button"
            className={cx("ws-item flex min-h-8 min-w-0 items-center gap-2 rounded-sm px-2 text-left text-sm", wide ? "text-mute hover:bg-block hover:text-ink" : "bg-block text-ink")}
            aria-current={wide ? undefined : "page"}
            onClick={() => actions.openInbox()}
          >
            <Icon name="inbox" />
            <span className="truncate">Inbox</span>
            {waiting > 0 && <span className="ws-count ml-auto min-w-[18px] rounded-full bg-warn px-1 text-center text-xs font-bold text-paper [line-height:18px]">{waiting}</span>}
          </button>
          <button
            type="button"
            className={cx("ws-item flex min-h-8 min-w-0 items-center gap-2 rounded-sm px-2 text-left text-sm", wide ? "bg-block text-ink" : "text-mute hover:bg-block hover:text-ink")}
            aria-current={wide ? "page" : undefined}
            onClick={openMain}
          >
            <Icon name="main" />
            <span className="truncate">Main</span>
          </button>
        </nav>
        {/* The owner's v24p decision: a Ticket's session entry lives here, under the Workspace list, not in the Inbox pane. */}
        <div className="side-tickets flex min-h-0 flex-1 flex-col border-t border-hair pt-1">
          {/* A waiting plan card is an Inbox row now, so there is one place to see it and one way to open it. */}
          <h2 className={cx("side-tickets-title mx-4 mt-1 mb-1 font-mono text-xs leading-auto text-mute")}>Ticket</h2>
          <TicketList mainItem={false} />
        </div>
        {/* v24p's sidebar footer holds the frame's buttons and the instance; the connection, the Health board and the
            address live in the status bar along the bottom, once, not in both. */}
        <footer className="side-foot flex flex-none flex-col gap-1 border-t border-hair px-2 py-2 font-mono text-xs leading-auto text-mute">
          <div className="side-actions flex items-center gap-1">
            <button type="button" className={cx(TB, "toggle-jobs")} title="작업 목록 (본문 탭)" aria-label="작업 목록" onClick={() => actions.open(JOBS)}>
              <Icon name="jobs" />
            </button>
            <button type="button" className={cx(TB, "toggle-settings")} title="설정 (⌘, / Ctrl+,)" aria-label="설정" onClick={() => actions.setSettingsOpen(true)}>
              <Icon name="settings" />
            </button>
            <button type="button" className={cx(TB, "toggle-theme")} title={themeLabel} aria-label={themeLabel} onClick={() => actions.cycleTheme()}>
              <Icon name={dark ? "sun" : "moon"} />
            </button>
          </div>
          <div className="side-identity min-w-0 px-1 [&>.identity]:border-0 [&>.identity]:p-0">
            <Identity />
          </div>
        </footer>
      </aside>
      {/* Leave the body laid out beneath enlarged Main so the tabs, drafts and reading positions stay put. */}
      <main aria-label="본문" className="body flex min-h-0 min-w-0 flex-col [grid-area:body]">
        {/* v24p's bar above the body only: the sidebar toggle, the open place, the tabs and the Main toggle. It runs from
            the sidebar's edge to Main's edge, so nothing spans the window above or below the frame. An enlarged Main's
            edge is the window's right edge, so the bar covers the column Main leaves empty below it too: Main starts at
            the bar's underside, and without that its own column drew a bare strip at the window's top-right (#413). */}
        <div className={cx("body-bar relative z-3 flex h-11 flex-none items-center gap-2 border-b border-hair bg-chrome px-2", wide && "-mr-[var(--main-w)]")}>
          <Toggle name="toggle-sidebar" label="Workspace 사이드바" icon="sidebar" pressed={sideShown} onClick={() => setSidebarShown(!sideShown)} />
          <span className="ws-name min-w-0 max-w-40 truncate text-sm font-semibold text-ink">Inbox</span>
          <span className="crumb text-sm text-faint" aria-hidden="true">›</span>
          <div className="body-tabs min-w-0 flex-1">
            <TabStrip />
          </div>
          <Update />
          {/* One control, one icon, in both states (v24p): the glyph never changes and `aria-pressed` plus its background
              say whether Main is open, the way the sidebar's button does. */}
          <Toggle name="toggle-main" label="Main 표시 또는 숨기기 (Alt+M)" icon="main" pressed={!hidden} onClick={() => actions.setMainHidden(!store.state.mainHidden)} />
        </div>
        <div className="body-row relative flex min-h-0 flex-1" inert={wide}>
          {/* Folded, the Inbox is its 40 px rail; the list stays mounted (hidden) so a fold keeps its content and scroll. */}
          {folded && <InboxRail waiting={waiting} dots={dots} onOpen={() => actions.setListHidden(false)} />}
          {/* The Inbox workspace's list: the saved width on a wide window, an overlay over the body on a narrow one. */}
          {/* biome-ignore lint/a11y/useKeyWithClickEvents: The nav item's own keyboard activation emits this same click. */}
          <aside
            aria-label="Inbox"
            className={cx(
              "inbox flex min-h-0 flex-none flex-col overflow-hidden border-hair bg-chrome border-r",
              narrow ? "absolute inset-y-0 left-0 z-5 w-[min(18rem,100%)] [box-shadow:0_8px_24px_rgb(0_0_0/0.18)]" : "",
            )}
            style={narrow ? undefined : { width: fitted.inbox }}
            hidden={folded || !inboxShown}
            onClick={onInboxClick}
          >
            <div className="inbox-head flex h-9 flex-none items-center gap-2 pr-1 pl-4">
              <h2 className={cx("inbox-title flex-1", REGION_TITLE)}>Inbox</h2>
              <button
                type="button"
                className={cx("inbox-handled-toggle font-mono text-xs leading-auto", state.handledOpen ? "text-ink" : "text-mute hover:text-ink")}
                aria-pressed={state.handledOpen}
                title={state.handledOpen ? "처리할 목록으로 돌아가기" : "처리한 보고 보기"}
                onClick={() => actions.setHandledOpen(!state.handledOpen)}
              >
                처리됨 {sections.handled.length}
              </button>
              <button type="button" className={cx(TB, "inbox-fold")} title="레일로 접기 (])" aria-label="Inbox 목록을 레일로 접기" onClick={foldInbox}>
                <Icon name="panel" />
              </button>
            </div>
            <InboxList />
          </aside>
          {/* The list|Ticket boundary: drag it to resize the list, arrows to move it, double-click for the default. */}
          {shown.inbox && (
            <PaneGutter
              pane="inbox"
              label="Inbox 목록"
              edge="right"
              width={fitted.inbox}
              max={maxOf("inbox")}
              onWidth={resizeTo("inbox")}
              onReset={reset("inbox")}
              onFold={foldInbox}
            />
          )}
          <div className="body-col flex min-h-0 min-w-0 flex-1 flex-col">
            <div className="body-content flex min-h-0 min-w-0 flex-1 flex-col" role="tabpanel" id={BODY_PANEL_ID} aria-labelledby={tab && state.planOpen === undefined ? tabId(state.view) : undefined}>
              {state.planOpen !== undefined ? (
                <PlanCardPane plan={state.planOpen} decide={actions.decidePlan} decideCriterion={actions.decideCriterion} close={actions.closePlan} />
              ) : jobs ? (
                <JobsPane />
              ) : (
                <>
                  <div className="body-empty m-auto max-w-96 p-6 text-center text-mute" hidden={tab}>
                    Main은 옆에 있습니다. 목록에서 Ticket을 열면 여기에 표시됩니다.
                  </div>
                  {/* The wrappers keep their layout, but no tab ever mounts parts for Main. */}
                  <div className={CONVERSATION_CLASS}>
                    {tab && <TicketHead view={state.view} />}
                    {tab && <Conversation view={state.view} />}
                  </div>
                  <div className={COMPOSER}>
                    {tab && <Composer view={state.view} />}
                    {tab && <Usage view={state.view} />}
                  </div>
                </>
              )}
            </div>
          </div>
        </div>
      </main>
      <aside
        aria-label="Main"
        className={cx(
          "mainbar flex min-h-0 min-w-0 flex-col border-l border-hair bg-paper",
          // Enlarged Main takes the body's columns in the body's own row (#161), starting under the body's bar so
          // that bar's toggles stay in reach; without the row it falls into an implicit second row below the body.
          wide ? "z-10 mt-11 [grid-area:1/2/2/4]" : "[grid-area:aux]",
        )}
        hidden={hidden}
      >
        <header className="mainbar-head flex h-11 flex-none items-center gap-2 border-b border-hair pr-1 pl-4">
          <h2 className={cx("mainbar-title flex-1", REGION_TITLE)}>Main</h2>
          <StopMain withMain />
          <button
            type="button"
            className={cx(TB, "mainbar-wide aria-pressed:bg-block")}
            aria-pressed={wide}
            title={wide ? "Main을 사이드바로 되돌리기" : "Main을 본문 위로 넓히기"}
            onClick={() => actions.setMainWide(!store.state.mainWide)}
          >
            <span className="mainbar-wide-icon inline-flex"><Icon name={wide ? "shrink" : "expand"} /></span>
            <span>크게 보기</span>
          </button>
        </header>
        <div className={CONVERSATION_CLASS}><Conversation view={MAIN} /></div>
        <div className={COMPOSER}><Composer view={MAIN} /><Usage view={MAIN} /></div>
      </aside>
      {/* The Workspace sidebar|body boundary, straddling the column's border: drag it, arrow keys, double-click default. */}
      {shown.sidebar && (
        <PaneGutter
          pane="sidebar"
          label="Workspace 사이드바"
          edge="right"
          width={fitted.sidebar}
          max={maxOf("sidebar")}
          anchor={{ left: fitted.sidebar - 12 }}
          onWidth={resizeTo("sidebar")}
          onReset={reset("sidebar")}
          onFold={() => setSidebarShown(false)}
        />
      )}
      {/* The body|Main boundary; an enlarged Main spans it, so it has none. */}
      {shown.main && !wide && (
        <PaneGutter
          pane="main"
          label="Main"
          edge="left"
          width={fitted.main}
          max={maxOf("main")}
          anchor={{ right: fitted.main - 12 }}
          onWidth={resizeTo("main")}
          onReset={reset("main")}
          onFold={() => actions.setMainHidden(true)}
        />
      )}
      {/* The owner's footer (2026-12-08, kept after #404): one status bar along the frame's bottom, D6, holding the
          frame's one connection, Health board and address, in the v24p colours and type. The live status line is a
          separate strip that floats over its middle, not this bar. */}
      {/* biome-ignore lint/a11y/useAriaPropsSupportedByRole: Preserve the legacy status bar's region label. */}
      <footer className="statusbar flex min-w-0 items-center gap-4 overflow-hidden border-t border-hair bg-chrome px-3 font-mono text-xs leading-auto whitespace-nowrap text-mute [grid-area:status]" aria-label="상태 표시줄">
        <Connection />
        <Health />
        <Tailnet />
      </footer>
    </div>
  );
}
