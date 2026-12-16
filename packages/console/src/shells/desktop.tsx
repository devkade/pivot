// The desktop frame (v29p, the Obsidian-style frame): three columns that each start with their own 36 px first row, and
// nothing spanning the window above them. The left sidebar holds the Inbox and the Ticket list, the centre and the right
// column are two equal tab areas (each its own tab bar, location bar and body), and either sidebar folds; a folded one
// leaves its toggle at that end of the centre's tab bar. The right area folds away when it holds no tabs. Below all of
// them runs the frame's status bar, the owner's footer kept from before v29p: the one connection, Health board and tailnet
// address, as wide as the window.

import { type CSSProperties, type FocusEvent, useCallback, useLayoutEffect, useRef, useState } from "react";
import { cx } from "../lib/cx.ts";
import { useMedia, useStore, useStoreEvent } from "../lib/hooks.ts";
import { ViewBody } from "../parts/center.tsx";
import { Connection, Health, Tailnet } from "../parts/header.tsx";
import { Icon } from "../parts/icons.tsx";
import { LeftSide, RAIL_BUTTON } from "../parts/left-side.tsx";
import { LocationBar } from "../parts/location-bar.tsx";
import { PaneGutter } from "../parts/pane-gutter.tsx";
import { RightSide } from "../parts/right-side.tsx";
import { areaView } from "../state/tab-areas.ts";
import { rightAreaShown, shownIn, viewKey } from "../state/store.ts";
import { clampWidth, BODY_MIN, bodyWidthRight, fitWidths, maxWidthFor, PANE_DEFAULT, PANE_MIN, type ResizablePane } from "../state/widths.ts";
import { BODY_PANEL_ID, TabBar, tabId } from "../parts/tab-bar.tsx";

// At 900 px the default 248 px sidebar and a 320 px right area still leave the centre its 330 px. Narrower than that the
// left sidebar lies over the centre, on request. Both boundaries can be dragged, moved with the arrow keys, or put back to
// their default with a double-click (parts/pane-gutter.tsx); widths.ts keeps the range and the centre's room.
const NARROW_QUERY = "(max-width: 899px)";

type FocusRegion = "right" | "sidebar" | "body";

/** A folded area's way back, at its end of the centre's tab bar. */
function SideToggle({ side, onClick }: { readonly side: "left" | "right"; readonly onClick: () => void }) {
  const left = side === "left";
  return (
    <button
      type="button"
      className={cx(RAIL_BUTTON, "side-toggle self-center", left ? "toggle-sidebar" : "toggle-main")}
      aria-expanded="false"
      aria-label={left ? "왼쪽 사이드바 펴기" : "오른쪽 영역 펴기"}
      title={left ? "왼쪽 사이드바" : "오른쪽 영역 (Alt+M은 Main으로)"}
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
  const rightShown = rightAreaShown(state);
  // The shell tells the store whether Main is in sight: an answer that arrives while the right area is folded — or while
  // it shows another tab — counts on Main's rows until Main (the right area, or the centre's own Main tab) is looked at.
  const mainShown = rightShown && areaView(state.layout, "right")?.kind === "main";
  useLayoutEffect(() => {
    actions.setMainShown(mainShown);
  }, [mainShown, actions]);
  const centre = shownIn(state, "center");
  // The frame's measured width: what the columns may take without squeezing the centre below its reading width. The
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

  // A column the person dragged keeps the width they chose; the right area's, until they do, is the body's own
  // (widths.ts), so it takes no part in the fit below and the sidebar keeps the room instead.
  const chosen = state.layout.rightWidth;
  const widths = { sidebar: state.sidebarWidth, right: chosen ?? PANE_MIN.right } as const;
  const shown = { sidebar: sideShown && !narrow, right: rightShown };
  const room = (frameWidth ?? Number.POSITIVE_INFINITY) - BODY_MIN;
  const fitted = frameWidth === undefined ? widths : fitWidths(widths, { sidebar: shown.sidebar, right: shown.right && chosen !== undefined }, room);
  // The right area's width: the width a drag chose, or else the body's own, so its chat and the document beside it read
  // at one width. It is not a resizable width while it is the body's.
  const rightPixels = chosen !== undefined ? fitted.right : frameWidth === undefined ? PANE_DEFAULT.right : bodyWidthRight(frameWidth, shown.sidebar ? fitted.sidebar : 0);
  const columns: CSSProperties & Record<"--side-w" | "--main-w", string> = {
    "--side-w": `${fitted.sidebar}px`,
    "--main-w": rightShown ? `${rightPixels}px` : "0px",
  };
  const maxOf = (pane: ResizablePane) => maxWidthFor(pane, { sidebar: fitted.sidebar, right: rightPixels }, shown, room);
  const resizeTo = (pane: ResizablePane) => (width: number) => actions.setPaneWidth(pane, width);
  const reset = (pane: ResizablePane) => () => actions.resetPaneWidth(pane);
  // Which area a person is in, for the shortcuts and the palette that act on "the current area": a click says it, and so
  // does keyboard focus crossing into the area (#565). Each area's selected tab is in the tab order, so Tab carries focus
  // from one area to the other, and leaving the shortcut to read the area the mouse last entered closed a tab in the area
  // the person had left.
  // Only a crossing counts. A browser re-firing focus on the element it kept while the window was away, or a palette
  // handing focus back to the control that opened it, is not a person moving into an area: an overlay may have opened a
  // view in the other area meanwhile, and that area is still the one the last act left.
  const crossing = useCallback((event: FocusEvent<HTMLElement>) => event.relatedTarget instanceof Node && frame.current?.contains(event.relatedTarget) === true, []);
  const enterCenter = useCallback(() => actions.focusArea("center"), [actions]);
  const enterRight = useCallback(() => actions.focusArea("right"), [actions]);
  const focusedInto = useCallback(
    (event: FocusEvent<HTMLElement>, enter: () => void) => {
      if (crossing(event)) enter();
    },
    [crossing],
  );

  const pendingFocus = useRef<FocusRegion | undefined>(undefined);
  const rememberFocus = useCallback(() => {
    const focused = document.activeElement;
    if (!frame.current?.contains(focused)) return;
    if (focused?.closest(".rside")) pendingFocus.current = "right";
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
  // A tab change can fold the right area away (its last tab closed, or the palette's fold command); the region focus was
  // in is what the layout effect below hands to a toggle.
  useStoreEvent("tabs", rememberFocus);
  // Main's reading line survives a width change. A wider area re-wraps every row, and the browser's own scroll anchoring
  // cannot follow it: the scroller's height changes with the column, which switches anchoring off (#334). The row at the
  // top and its offset are taken before the frame changes and put back after it; a person reading the newest line stays at
  // the end instead, where a wider column would otherwise leave them behind.
  const reading = useRef<{ readonly key: string; readonly offset: number } | "end" | undefined>(undefined);
  const mainScroller = useCallback(() => {
    const scrollers = [...(frame.current?.querySelectorAll<HTMLElement>(`.conv[data-view="${viewKey({ kind: "main" })}"] .conv-scroller`) ?? [])];
    // A folded area has no column: its rows are laid out at no width, so nothing there is worth remembering.
    return scrollers.find((scroller) => scroller.getBoundingClientRect().width >= 1);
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
    const showing = (narrow ? peek : !store.state.sidebarHidden) && (store.state.leftLayout.mode === "split" || store.state.leftView === "inbox");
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
  const inboxListShown = sideShown && (state.leftLayout.mode === "split" || state.leftView === "inbox");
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
    if (!rightShown && region === "right") frame.current?.querySelector<HTMLElement>(".toggle-main")?.focus();
    if (!sideShown && region === "sidebar") frame.current?.querySelector<HTMLElement>(".toggle-sidebar")?.focus();
  });

  return (
    <div ref={frame} className="frame desk relative flex h-full min-w-0 flex-col overflow-hidden bg-chrome" data-narrow={narrow} style={columns}>
      {/* The three columns side by side, above the frame's status bar: the bar runs the window's bottom under all of
          them, as it did before v29p (the owner's footer). A narrow window's sidebar lies over the centre inside this
          row, so it never reaches the bar. */}
      <div className="desk-row relative flex min-h-0 min-w-0 flex-1">
        {/* biome-ignore lint/a11y/useKeyWithClickEvents: The rows are native buttons; their keyboard activation emits this same click, which only closes the narrow overlay. */}
        <aside
          aria-label="Workspace"
          className={cx(
            "sidebar lside flex min-h-0 min-w-0 flex-none flex-col overflow-hidden border-r border-hair bg-chrome",
            narrow ? "absolute inset-y-0 left-0 z-20 w-[min(18rem,100%)] [box-shadow:0_8px_24px_rgb(0_0_0/0.3)]" : "w-(--side-w)",
          )}
          hidden={!sideShown}
          onClick={(event) => {
            if (!narrow || !(event.target instanceof Element) || event.target.closest(".nav-item, .inbox-open, .lnav") === null) return;
            setSidebarShown(false);
            requestAnimationFrame(() => {
              const body = frame.current?.querySelector<HTMLElement>(".body");
              (body?.querySelector<HTMLElement>(".composer-input") ?? body)?.focus();
            });
          }}
        >
          <LeftSide onFold={() => setSidebarShown(false)} statusInFoot={false} />
        </aside>
        <main aria-label="본문" tabIndex={-1} className="body center flex min-h-0 min-w-0 flex-1 flex-col bg-paper" onFocusCapture={(event) => focusedInto(event, enterCenter)} onMouseDownCapture={enterCenter}>
          <TabBar area="center" chip start={sideShown && !narrow ? undefined : <SideToggle side="left" onClick={() => setSidebarShown(true)} />} end={rightShown ? undefined : <SideToggle side="right" onClick={() => actions.setRightCollapsed(false)} />} />
          <LocationBar view={centre} />
          <div className="body-content flex min-h-0 min-w-0 flex-1 flex-col" role="tabpanel" id={BODY_PANEL_ID} aria-labelledby={centre === undefined ? undefined : tabId("center", centre)}>
            <ViewBody view={centre} area="center" />
          </div>
        </main>
        {rightShown ? (
          <aside aria-label="오른쪽 탭" className="mainbar rside flex min-h-0 min-w-0 flex-none flex-col border-l border-hair bg-chrome" style={{ width: "var(--main-w)" }} onFocusCapture={(event) => focusedInto(event, enterRight)} onMouseDownCapture={enterRight}>
            <RightSide onFold={() => actions.setRightCollapsed(true)} />
          </aside>
        ) : null}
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
        {/* The centre|right boundary. */}
        {shown.right && (
          <PaneGutter
            pane="right"
            label="오른쪽 영역"
            edge="left"
            width={clampWidth("right", rightPixels)}
            max={maxOf("right")}
            anchor={{ right: rightPixels - 12 }}
            onWidth={resizeTo("right")}
            onReset={reset("right")}
            onFold={() => actions.setRightCollapsed(true)}
          />
        )}
      </div>
      {/* The owner's footer (2026-12-08, kept from before v29p): one 28 px status bar along the frame's bottom, holding the
          frame's one connection, Health board and tailnet address. The left sidebar's foot above it keeps the brand, the
          instance, the usage button, the theme and settings, so nothing appears twice. */}
      {/* biome-ignore lint/a11y/useAriaPropsSupportedByRole: Preserve the legacy status bar's region label. */}
      <footer className="statusbar flex h-7 min-w-0 flex-none items-center gap-4 overflow-hidden border-t border-hair bg-chrome px-3 font-mono text-xs leading-auto whitespace-nowrap text-mute" aria-label="상태 표시줄">
        <Connection />
        <Health />
        <Tailnet />
      </footer>
    </div>
  );
}
