// The desktop frame (v29p, the Obsidian-style frame): three columns that each start with their own 36 px first row and
// nothing spanning the window. The left sidebar holds the Inbox and the Ticket list, the centre holds the tabs, the
// location bar and the open document, and the right sidebar is Main. Either sidebar folds; a folded one leaves its
// toggle at that end of the centre's tab bar.

import { type CSSProperties, useCallback, useLayoutEffect, useRef, useState } from "react";
import { cx } from "../lib/cx.ts";
import { useMedia, useStore, useStoreEvent } from "../lib/hooks.ts";
import { Center } from "../parts/center.tsx";
import { Icon } from "../parts/icons.tsx";
import { LeftSide, RAIL_BUTTON } from "../parts/left-side.tsx";
import { LocationBar } from "../parts/location-bar.tsx";
import { PaneGutter } from "../parts/pane-gutter.tsx";
import { RightSide } from "../parts/right-side.tsx";
import { MAIN, viewKey } from "../state/store.ts";
import { BODY_MIN, fitWidths, MAIN_WIDE, maxWidthFor, PANE_DEFAULT, type ResizablePane } from "../state/widths.ts";
import { BODY_PANEL_ID, shownTab, TabBar, tabId } from "./desktop-tabs.tsx";

// At 900 px the default 248 px sidebar and 320 px Main still leave the centre its 330 px. Narrower than that the left
// sidebar lies over the centre, on request. Both sidebars' boundaries can be dragged, moved with the arrow keys, or put
// back to their default with a double-click (parts/pane-gutter.tsx); widths.ts keeps the range and the centre's room.
const NARROW_QUERY = "(max-width: 899px)";

type FocusRegion = "main" | "sidebar" | "body";

/** A folded sidebar's way back, at its end of the centre's tab bar. */
function SideToggle({ side, onClick }: { readonly side: "left" | "right"; readonly onClick: () => void }) {
  const left = side === "left";
  return (
    <button
      type="button"
      className={cx(RAIL_BUTTON, "side-toggle self-center", left ? "toggle-sidebar" : "toggle-main")}
      aria-expanded="false"
      aria-label={left ? "왼쪽 사이드바 펴기" : "오른쪽 사이드바 펴기"}
      title={left ? "왼쪽 사이드바" : "오른쪽 사이드바 (Alt+M)"}
      onClick={onClick}
    >
      <span className={left ? "inline-flex" : "inline-flex -scale-x-100"}><Icon name="fold" /></span>
    </button>
  );
}

export function Desktop() {
  const { actions, store, state } = useStore("frame", "view", "tabs");
  const narrow = useMedia(NARROW_QUERY);
  // A narrow window lays the left sidebar over the centre; peeking doesn't change the saved wide-window preference.
  const [peek, setPeek] = useState(false);
  const sideShown = narrow ? peek : !state.sidebarHidden;
  const hidden = state.mainHidden;
  const wide = state.mainWide && !hidden;
  const view = shownTab(state.tabs, state.view);
  // The frame's measured width: what the sidebars may take without squeezing the centre below its reading width. The
  // first paint has no measurement yet and shows the saved widths; the layout effect fills it in before the next paint.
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

  const widths = { sidebar: state.sidebarWidth, main: state.mainWidth } as const;
  const shown = { sidebar: sideShown && !narrow, main: !hidden };
  const room = (frameWidth ?? Number.POSITIVE_INFINITY) - BODY_MIN;
  const fitted = frameWidth === undefined ? widths : fitWidths(widths, shown, room);
  // 넓게 widens Main to v29p's 620 px, or 46% of the window when that is less; it is not a resizable width.
  const mainWidth = wide ? `min(${MAIN_WIDE}px, 46vw)` : `${fitted.main}px`;
  const columns: CSSProperties & Record<"--side-w" | "--main-w", string> = {
    "--side-w": `${fitted.sidebar}px`,
    "--main-w": hidden ? "0px" : mainWidth,
  };
  const maxOf = (pane: ResizablePane) => maxWidthFor(pane, fitted, shown, room);
  const resizeTo = (pane: ResizablePane) => (width: number) => actions.setPaneWidth(pane, width);
  const reset = (pane: ResizablePane) => () => actions.setPaneWidth(pane, PANE_DEFAULT[pane]);

  const pendingFocus = useRef<FocusRegion | undefined>(undefined);
  const rememberFocus = useCallback(() => {
    const focused = document.activeElement;
    if (!frame.current?.contains(focused)) return;
    if (focused?.closest(".mainbar")) pendingFocus.current = "main";
    else if (focused?.closest(".sidebar")) pendingFocus.current = "sidebar";
    else if (focused?.closest(".body")) pendingFocus.current = "body";
    else pendingFocus.current = undefined;
  }, []);

  function setSidebarShown(next: boolean) {
    rememberFocus();
    if (narrow) setPeek(next);
    else actions.setSidebarHidden(!next);
  }

  useStoreEvent("frame", rememberFocus);
  // Main's reading line survives a width change. A wider Main re-wraps every row, and the browser's own scroll
  // anchoring cannot follow it: the scroller's height changes with the column, which switches anchoring off (#334).
  // The row at the top and its offset are taken before the frame changes and put back after it; a person reading the
  // newest line stays at the end instead, where a wider column would otherwise leave them behind.
  const reading = useRef<{ readonly key: string; readonly offset: number } | "end" | undefined>(undefined);
  const mainScroller = useCallback(() => {
    const scroller = frame.current?.querySelector<HTMLElement>(`.mainbar .conv[data-view="${viewKey(MAIN)}"] .conv-scroller`);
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
  // Every Inbox entry point (the palette, a Report's link) shows the left sidebar on its Inbox.
  useStoreEvent("inbox", () => setSidebarShown(true));
  // `]` and the palette's row: the Inbox in sight folds the sidebar; anything else shows the sidebar on the Inbox.
  useStoreEvent("inbox-list", () => {
    const showing = (narrow ? peek : !store.state.sidebarHidden) && store.state.leftView === "inbox";
    if (showing) setSidebarShown(false);
    else actions.openInbox();
  });
  useStoreEvent("settings", rememberFocus);
  // A narrow overlay closes once something is opened from it.
  useStoreEvent("view", () => {
    if (narrow && peek) {
      rememberFocus();
      setPeek(false);
    }
  });
  // The palette's label says what its row would do.
  const inboxListShown = sideShown && state.leftView === "inbox";
  useLayoutEffect(() => {
    actions.setInboxListShown(inboxListShown);
  }, [inboxListShown, actions]);
  useLayoutEffect(() => {
    const media = matchMedia(NARROW_QUERY);
    const resetPeek = () => {
      rememberFocus();
      setPeek(false);
    };
    media.addEventListener("change", resetPeek);
    return () => media.removeEventListener("change", resetPeek);
  }, [rememberFocus]);

  // A folded region may have lost focus by the time React has committed it: hand it to that region's toggle.
  useLayoutEffect(() => {
    rememberFocus();
    const region = pendingFocus.current;
    pendingFocus.current = undefined;
    if (hidden && region === "main") frame.current?.querySelector<HTMLElement>(".toggle-main")?.focus();
    if (!sideShown && region === "sidebar") frame.current?.querySelector<HTMLElement>(".toggle-sidebar")?.focus();
  });

  // The new tab's `Main에게`: Main's composer, in sight.
  function focusMain() {
    if (store.state.mainHidden) actions.setMainHidden(false);
    requestAnimationFrame(() => frame.current?.querySelector<HTMLElement>(".mainbar .composer-input")?.focus());
  }

  return (
    <div ref={frame} className="frame desk relative flex h-full min-w-0 overflow-hidden bg-chrome" data-narrow={narrow} data-main-wide={wide} style={columns}>
      <aside
        aria-label="Workspace"
        className={cx(
          "sidebar lside flex min-h-0 min-w-0 flex-none flex-col overflow-hidden border-r border-hair bg-chrome",
          narrow ? "absolute inset-y-0 left-0 z-20 w-[min(18rem,100%)] [box-shadow:0_8px_24px_rgb(0_0_0/0.3)]" : "w-(--side-w)",
        )}
        hidden={!sideShown}
      >
        <LeftSide onFold={() => setSidebarShown(false)} />
      </aside>
      <main aria-label="본문" className="body center flex min-h-0 min-w-0 flex-1 flex-col bg-paper">
        <TabBar
          start={sideShown && !narrow ? undefined : <SideToggle side="left" onClick={() => setSidebarShown(true)} />}
          end={hidden ? <SideToggle side="right" onClick={() => actions.setMainHidden(false)} /> : undefined}
        />
        <LocationBar view={view} />
        <div className="body-content flex min-h-0 min-w-0 flex-1 flex-col" role="tabpanel" id={BODY_PANEL_ID} aria-labelledby={view === undefined ? undefined : tabId(view)}>
          <Center view={view} onMain={focusMain} />
        </div>
      </main>
      <aside aria-label="Main" className="mainbar rside flex min-h-0 min-w-0 flex-none flex-col border-l border-hair bg-chrome" style={{ width: "var(--main-w)" }} hidden={hidden}>
        <RightSide onFold={() => actions.setMainHidden(true)} />
      </aside>
      {/* The sidebar|centre boundary, straddling the column's border: drag it, arrow keys, double-click default. */}
      {shown.sidebar && (
        <PaneGutter
          pane="sidebar"
          label="왼쪽 사이드바"
          edge="right"
          width={fitted.sidebar}
          max={maxOf("sidebar")}
          anchor={{ left: fitted.sidebar - 12 }}
          onWidth={resizeTo("sidebar")}
          onReset={reset("sidebar")}
          onFold={() => setSidebarShown(false)}
        />
      )}
      {/* The centre|Main boundary; a widened Main has a fixed width, so it has none. */}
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
    </div>
  );
}
