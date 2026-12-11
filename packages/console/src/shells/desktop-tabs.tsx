// The centre column's tab bar (v29p): one tab per open view, each with its kind's icon, its title and its close; `+`
// opens a new tab. The bar runs only above the centre column, as each sidebar's first row runs above its own.

import { matchesShortcut } from "../state/shortcuts.ts";
import { type KeyboardEvent, type ReactNode, useLayoutEffect, useRef } from "react";
import { cx } from "../lib/cx.ts";
import { useStore } from "../lib/hooks.ts";
import { Icon, type IconName } from "../parts/icons.tsx";
import { BusyMarker } from "../parts/working.tsx";
import { Update } from "../parts/header.tsx";
import { titleOf } from "../state/actions/index.ts";
import { NEW, sameView, viewKey } from "../state/store.ts";
import { stepTab } from "../state/tabs.ts";
import type { View } from "../state/types.ts";

export const BODY_PANEL_ID = "body-panel";
export const tabId = (view: View) => {
  const key = viewKey(view);
  // Document paths may differ only by punctuation; replacing it would collapse their aria-labelledby identities.
  return `tab-${view.kind === "document" ? encodeURIComponent(key) : key.replace(/[^\w-]/g, "_")}`;
};

// Each tab names its kind with a glyph before its title (v29p); a new tab has none.
const TAB_ICON: Readonly<Record<View["kind"], IconName | undefined>> = { document: "report", report: "report", ticket: "ticket", all: "tickets", jobs: "jobs", main: "message", new: undefined };

/** The tab the centre shows: the open view when it has a tab (Main only through its linked tab), else none. */
export function shownTab(tabs: readonly View[], view: View): View | undefined {
  return tabs.some((tab) => sameView(tab, view)) ? view : undefined;
}

/**
 * v29p's tab bar: `start` and `end` hold what sits at its two ends (a folded sidebar's toggle, a phone's drawers). The
 * update chip, when there is one, sits before the end; its popover opens under it.
 */
export function TabBar({ start, end }: { readonly start?: ReactNode; readonly end?: ReactNode }) {
  const { actions } = useStore();
  return (
    <header className="tabbar body-bar relative z-6 flex h-9 min-w-0 flex-none items-stretch gap-0.5 border-b border-hair bg-chrome px-2 phone:h-[calc(44px+env(safe-area-inset-top))] phone:px-1 phone:pt-[env(safe-area-inset-top)]">
      {start}
      <div className="body-tabs flex min-w-0 flex-1 items-end">
        <TabStrip />
        <button type="button" className="tab-add mb-1 ml-0.5 grid size-7 flex-none place-items-center self-center rounded-sm text-mute hover:bg-block hover:text-ink" aria-label="새 탭" title="새 탭" onClick={() => actions.open(NEW)}>
          <Icon name="plus" size={14} />
        </button>
      </div>
      <div className="flex flex-none items-center"><Update /></div>
      {end}
    </header>
  );
}

function TabStrip() {
  const { store, actions, state } = useStore("tabs", "view", "tickets");
  const strip = useRef<HTMLDivElement>(null);
  const restoreSelection = useRef(false);
  const active = shownTab(state.tabs, state.view);

  useLayoutEffect(() => store.on("tabs", () => {
    const focused = document.activeElement;
    if (!(focused instanceof HTMLElement) || !strip.current?.contains(focused)) return;
    const key = focused.dataset.view;
    restoreSelection.current ||= key !== undefined && !store.state.tabs.some((tab) => viewKey(tab) === key);
  }), [store]);

  // Keyed tabs keep their focus through a redraw. Only a removed tab needs a new focus target.
  useLayoutEffect(() => {
    if (!restoreSelection.current) return;
    restoreSelection.current = false;
    strip.current?.querySelector<HTMLElement>('[aria-selected="true"]')?.focus();
  });
  // The shown tab is always in sight: a strip wider than its bar scrolls to it, never the page around it.
  const activeKey = active === undefined ? "" : viewKey(active);
  useLayoutEffect(() => {
    const bar = strip.current;
    const tab = activeKey === "" ? null : bar?.querySelector<HTMLElement>(`[data-view="${CSS.escape(activeKey)}"]`)?.parentElement;
    if (!bar || !tab) return;
    if (tab.offsetLeft < bar.scrollLeft) bar.scrollLeft = tab.offsetLeft;
    else if (tab.offsetLeft + tab.offsetWidth > bar.scrollLeft + bar.clientWidth) bar.scrollLeft = tab.offsetLeft + tab.offsetWidth - bar.clientWidth;
  }, [activeKey]);

  function navigate(event: KeyboardEvent<HTMLDivElement>) {
    const key = event.target instanceof HTMLElement ? event.target.dataset.view : undefined;
    const view = store.state.tabs.find((tab) => viewKey(tab) === key);
    if (view === undefined) return;
    if (matchesShortcut("tab-move", event.nativeEvent)) {
      event.preventDefault();
      const next = stepTab(store.state.tabs, view, event.key === "ArrowRight" ? 1 : -1);
      if (next === undefined) return;
      if (next.kind === "main") actions.openMainTab();
      else actions.open(next);
      strip.current?.querySelector<HTMLElement>(`[data-view="${CSS.escape(viewKey(next))}"]`)?.focus();
    } else if (matchesShortcut("tab-delete", event.nativeEvent)) {
      event.preventDefault();
      actions.closeTab(view);
    }
  }

  return (
    <div ref={strip} className="tabs relative -mb-px flex min-w-0 items-end gap-0.5 overflow-x-auto pt-1 [scrollbar-width:none]" role="tablist" aria-label="열린 탭" onKeyDown={navigate}>
      {state.tabs.map((view, index) => {
        const selected = sameView(view, active);
        const title = titleOf(state, view);
        const icon = TAB_ICON[view.kind];
        return (
          <div
            key={viewKey(view)}
            className={cx("tab group/tab flex h-8 max-w-52 flex-none items-center rounded-t-lg phone:max-w-37", selected ? "active bg-paper text-ink" : "text-mute hover:bg-block hover:text-ink")}
            role="presentation"
            data-pinned={view.pinned || undefined}
          >
            {icon === undefined ? null : (
              <span className={cx("tico ml-2 grid flex-none place-items-center", selected ? "text-mute" : "text-faint")}>
                <Icon name={icon} size={14} />
              </span>
            )}
            <button
              type="button"
              className="tab-label flex h-full min-w-0 max-w-37 items-center rounded-sm pr-1 pl-2 text-left text-sm whitespace-nowrap text-inherit phone:max-w-28"
              id={tabId(view)}
              data-view={viewKey(view)}
              role="tab"
              aria-selected={selected}
              aria-controls={selected ? BODY_PANEL_ID : undefined}
              tabIndex={selected || (active === undefined && index === 0) ? 0 : -1}
              onClick={() => (view.kind === "main" ? actions.openMainTab() : actions.open(view))}
            >
              <span className="min-w-0 truncate">{title}</span>
              <BusyMarker view={view} />
            </button>
            <button
              type="button"
              className={cx("tab-pin grid size-6 flex-none place-items-center rounded-sm hover:bg-block focus-visible:opacity-100", view.pinned ? "text-brand" : "text-faint opacity-0 group-hover/tab:opacity-100 group-focus-within/tab:opacity-100")}
              aria-label={`${title} ${view.pinned ? "고정 해제" : "고정"}`}
              aria-pressed={!!view.pinned}
              title={view.pinned ? "탭 고정 해제" : "탭 고정"}
              onClick={() => actions.toggleTabPin(view)}
            >
              <Icon name="pin" size={14} />
            </button>
            <button
              type="button"
              className={cx("tab-close mr-1 grid size-6 flex-none place-items-center rounded-sm text-faint hover:bg-block hover:text-ink focus-visible:opacity-100", selected ? "opacity-100" : "opacity-0 group-hover/tab:opacity-100")}
              tabIndex={-1}
              aria-label={`${title} 닫기`}
              title={`${title} 닫기`}
              onClick={() => actions.closeTabFromButton(view)}
            >
              <Icon name="close" size={14} />
            </button>
          </div>
        );
      })}
    </div>
  );
}
