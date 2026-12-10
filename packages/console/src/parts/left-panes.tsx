// Inbox and Tickets share a tab strip, or each own one above independently scrolling panes.
import { matchesShortcut } from "../state/shortcuts.ts";
import { type ReactNode, useRef, useState } from "react";
import { useStore } from "../lib/hooks.ts";
import { runningTicketCount } from "../state/model.ts";
import type { LeftView } from "../state/store.ts";
import { Count, RAIL_BUTTON, RAIL_TOP } from "./rail.tsx";
import { cx } from "../lib/cx.ts";
import { Icon } from "./icons.tsx";
import { InboxList } from "./inbox.tsx";
import { TicketList } from "./tickets.tsx";

export function LeftPanes({ children, pending, onFold }: { readonly children: ReactNode; readonly pending: number; readonly onFold?: () => void }) {
  const { state, actions } = useStore("frame", "query", "tickets");
  // Only the desktop supplies folding; the phone keeps its drawer tabbed even with a saved split.
  const desktop = onFold !== undefined;
  const layout = state.leftLayout;
  const running = runningTicketCount(state.tickets);
  const split = desktop && layout.mode === "split";
  const other = (view: LeftView): LeftView => view === "inbox" ? "tickets" : "inbox";
  const top = split ? layout.top : state.leftView;
  const [dragging, setDragging] = useState<LeftView | undefined>();
  const [zone, setZone] = useState<"merge" | "split" | undefined>();
  const area = useRef<HTMLDivElement>(null);
  const resizing = useRef(false);
  function arrange(mode: "tabs" | "split", bottom: LeftView = other(top)) {
    actions.setLeftLayout({ ...layout, mode, top: mode === "split" ? other(bottom) : layout.top });
    if (mode === "tabs") actions.setLeftView(bottom);
    setDragging(undefined);
    setZone(undefined);
    requestAnimationFrame(() => area.current?.parentElement?.querySelector<HTMLElement>(`.left-${bottom}`)?.focus());
  }
  function strip(views: readonly LeftView[], lower = false) {
    // biome-ignore lint/a11y/noStaticElementInteractions: Drag target only; the adjacent native menu offers the same layout action by keyboard.
    return <div className={cx(RAIL_TOP, "left-tab-row", zone === "merge" && !lower && "left-drop-active")}
      onDragOver={(event) => { if (!dragging || lower) return; event.preventDefault(); setZone("merge"); }}
      onDrop={(event) => { if (!dragging || lower) return; event.preventDefault(); arrange("tabs", dragging); }}>
      <div role="tablist" aria-label={lower ? "아래 사이드바" : "왼쪽 사이드바"} className="flex min-w-0 items-center gap-px">
        {views.map((view) => <button key={view} type="button" role="tab" id={`left-tab-${view}`} aria-controls={split || state.leftView === view ? `left-panel-${view}` : undefined} aria-selected={split || state.leftView === view} tabIndex={split || state.leftView === view ? 0 : -1}
          className={cx(RAIL_BUTTON, `left-${view}`, "left-layout-tab")} title={view === "inbox" ? "Inbox" : "Ticket 목록"} aria-label={view === "inbox" ? "Inbox 보기" : "Ticket 목록"}
          draggable={desktop} onDragStart={(event) => { event.dataTransfer.setData("text/plain", view); event.dataTransfer.effectAllowed = "move"; setDragging(view); }} onDragEnd={() => { setDragging(undefined); setZone(undefined); }}
          onClick={() => actions.setLeftView(view)} onKeyDown={(event) => {
            if (split || !matchesShortcut("sidebar-switch", event.nativeEvent)) return;
            event.preventDefault();
            const next = event.key === "Home" ? layout.top : event.key === "End" ? other(layout.top) : other(view);
            actions.setLeftView(next);
            event.currentTarget.parentElement?.querySelector<HTMLElement>(`.left-${next}`)?.focus();
          }}>
          <Icon name={view === "inbox" ? "tray" : "list"} /><Count value={view === "inbox" ? pending : running} title={view === "tickets" ? "진행 중인 Ticket (질문 있음 포함)" : undefined} />
        </button>)}
      </div>
      <span className="flex-1" />
      {desktop ? <details className="left-layout-menu relative"><summary aria-label="사이드바 배치" title="사이드바 배치">⋯</summary><div className="left-layout-options"><button type="button" onClick={(event) => { event.currentTarget.closest("details")?.removeAttribute("open"); arrange(split ? "tabs" : "split", split ? top : other(top)); }}>{split ? "탭으로 합치기" : "위아래로 나누기"}</button></div></details> : null}
      {!lower && onFold ? <button type="button" className={cx(RAIL_BUTTON, "toggle-sidebar side-toggle")} aria-expanded="true" aria-label="왼쪽 사이드바 접기" title="왼쪽 사이드바" onClick={onFold}><Icon name="fold" /></button> : null}
    </div>;
  }
  function panel(view: LeftView) {
    return <div role="tabpanel" id={`left-panel-${view}`} aria-labelledby={`left-tab-${view}`} className="lview flex min-h-0 flex-1 flex-col">
      <div className="lview-h flex flex-none items-center gap-2 pt-3 pr-2 pb-1 pl-3"><h2 className="m-0 text-sm font-semibold text-ink">{view === "inbox" ? "Inbox" : "Tickets"}</h2><Count value={view === "inbox" ? pending : state.tickets.length} /></div>
      {view === "tickets" ? <div className="lsearch flex-none px-2 pb-2"><input className="title-search h-7 w-full min-w-0 rounded-sm bg-block px-2 py-0 text-sm placeholder:text-faint" type="search" placeholder="Ticket 검색" aria-label="Ticket 검색" value={state.query} onChange={(event) => actions.setQuery(event.currentTarget.value)} /></div> : null}
      <div className="lscroll min-h-0 flex-1 overflow-y-auto overscroll-contain px-2 pb-3">{view === "inbox" ? <InboxList /> : <TicketList />}</div>
    </div>;
  }
  return <>
    {strip(split ? [top] : [layout.top, other(layout.top)])}
    {children}
    <div ref={area} className="left-pane-area relative flex min-h-0 flex-1 flex-col" data-layout={split ? "split" : "tabs"}>
      <div className="left-pane flex min-h-0 flex-col" style={{ flex: split ? `${layout.ratio} 1 0` : "1 1 0" }}>{panel(top)}</div>
      {split ? <>
        {/* biome-ignore lint/a11y/useSemanticElements: A focusable adjustable splitter, not a document rule. */}
        <div role="separator" tabIndex={0} aria-label="사이드바 높이" aria-orientation="horizontal" aria-valuemin={20} aria-valuemax={80} aria-valuenow={Math.round(layout.ratio * 100)} className="left-split-gutter"
          onPointerDown={(event) => { if (event.button !== 0) return; event.preventDefault(); event.currentTarget.focus(); event.currentTarget.setPointerCapture(event.pointerId); resizing.current = true; }}
          onPointerMove={(event) => { if (!resizing.current || !area.current) return; const rect = area.current.getBoundingClientRect(); actions.setLeftLayout({ ...layout, ratio: (event.clientY - rect.top) / rect.height }); }}
          onPointerUp={() => { resizing.current = false; }} onPointerCancel={() => { resizing.current = false; }} onLostPointerCapture={() => { resizing.current = false; }}
          onDoubleClick={() => actions.setLeftLayout({ ...layout, ratio: 0.5 })}
          onKeyDown={(event) => { if (!matchesShortcut("sidebar-resize", event.nativeEvent) && !matchesShortcut("sidebar-reset", event.nativeEvent)) return; event.preventDefault(); actions.setLeftLayout({ ...layout, ratio: event.key === "Home" ? 0.2 : event.key === "End" ? 0.8 : event.key === "Enter" ? 0.5 : layout.ratio + (event.key === "ArrowUp" ? -0.05 : 0.05) }); }} />
        <div className="left-pane flex min-h-0 flex-col" style={{ flex: `${1 - layout.ratio} 1 0` }}>{strip([other(top)], true)}{panel(other(top))}</div>
      </> : null}
      {/* biome-ignore lint/a11y/noStaticElementInteractions: Pointer-only drop preview; the layout menu is the keyboard equivalent. */}
      {dragging ? <div className={cx("left-split-drop", zone === "split" && "left-drop-active")} onDragOver={(event) => { event.preventDefault(); setZone("split"); }} onDragLeave={() => setZone(undefined)} onDrop={(event) => { event.preventDefault(); arrange("split", dragging); }}>아래에 놓아 위아래로 나누기</div> : null}
    </div>
  </>;
}
