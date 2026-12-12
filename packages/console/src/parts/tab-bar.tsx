// One tab area's bar, drawn by whichever shell shows that area: a tab per view it holds, each with its kind's icon, its title, its pin, its menu and its close; `+`
// opens a new tab in that area. The centre and the right area draw the same bar, each named for its side.

import { matchesShortcut } from "../state/shortcuts.ts";
import { type KeyboardEvent, type ReactNode, useLayoutEffect, useRef, useState } from "react";
import { cx } from "../lib/cx.ts";
import { useStore } from "../lib/hooks.ts";
import { Icon, type IconName } from "../parts/icons.tsx";
import { Update } from "../parts/header.tsx";
import { titleOf } from "../state/actions/index.ts";
import { areaLabel } from "../state/actions/frame.ts";
import type { AreaId } from "../state/tab-areas.ts";
import { shownIn, tabsOf, viewKey } from "../state/store.ts";
import { stepTab } from "../state/tabs.ts";
import type { Tab, View } from "../state/types.ts";

export const BODY_PANEL_ID = "body-panel";
export const RIGHT_PANEL_ID = "right-panel";
export const panelId = (area: AreaId): string => (area === "center" ? BODY_PANEL_ID : RIGHT_PANEL_ID);

/** A tab's own name on the page: the area is part of it, so the two bars never share an id. */
export const tabId = (area: AreaId, view: View) => {
  const key = viewKey(view);
  // Document paths may differ only by punctuation; replacing it would collapse their aria-labelledby identities.
  return `tab-${area}-${view.kind === "document" ? encodeURIComponent(key) : key.replace(/[^\w-]/g, "_")}`;
};

// Each tab names its kind with a glyph before its title (v29p); a new tab has none.
const TAB_ICON: Readonly<Record<View["kind"], IconName | undefined>> = { document: "report", report: "report", ticket: "ticket", all: "tickets", jobs: "jobs", main: "message", new: undefined };

/** The tab an area shows: its active tab when it holds one, else none. */
export function shownTab(state: Parameters<typeof tabsOf>[0], area: AreaId): View | undefined {
  return shownIn(state, area);
}

/**
 * v29p's tab bar, one per area: `start` and `end` hold what sits at its two ends (a folded sidebar's toggle, a phone's
 * drawers). The update chip, when there is one, sits before the end only in the centre: it belongs to the page.
 */
export function TabBar({ area, start, end, chip = false }: { readonly area: AreaId; readonly start?: ReactNode; readonly end?: ReactNode; readonly chip?: boolean }) {
  const { actions } = useStore();
  return (
    <header className={cx("tabbar flex h-9 min-w-0 flex-none items-stretch gap-0.5 border-b border-hair bg-chrome px-2 phone:h-[calc(44px+env(safe-area-inset-top))] phone:px-1 phone:pt-[env(safe-area-inset-top)]", area === "center" ? "body-bar relative z-6" : "right-bar relative z-5")}>
      {start}
      <div className={cx("flex min-w-0 flex-1 items-end", area === "center" ? "body-tabs" : "right-tabs")}>
        <TabStrip area={area} />
        <button
          type="button"
          className="tab-add mb-1 ml-0.5 grid size-7 flex-none place-items-center self-center rounded-sm text-mute hover:bg-block hover:text-ink"
          aria-label={`${areaLabel(area)} 새 탭`}
          title="새 탭"
          onClick={() => actions.openNewTab(area)}
        >
          <Icon name="plus" size={14} />
        </button>
      </div>
      {chip ? (
        <div className="flex flex-none items-center"><Update /></div>
      ) : null}
      {end}
    </header>
  );
}

function TabStrip({ area }: { readonly area: AreaId }) {
  const { store, actions, state } = useStore("tabs", "view", "tickets");
  const strip = useRef<HTMLDivElement>(null);
  const restoreSelection = useRef(false);
  const tabs = tabsOf(state, area);
  const active = shownIn(state, area);

  useLayoutEffect(() => store.on("tabs", () => {
    const focused = document.activeElement;
    if (!(focused instanceof HTMLElement) || !strip.current?.contains(focused)) return;
    const key = focused.dataset.view;
    restoreSelection.current ||= key !== undefined && !tabsOf(store.state, area).some((tab) => viewKey(tab) === key);
  }), [store, area]);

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
    // A strip that fits says nothing: a bar nothing has to scroll must not sit a few pixels off its own edge.
    if (bar.scrollWidth <= bar.clientWidth) {
      bar.scrollLeft = 0;
      return;
    }
    if (tab.offsetLeft < bar.scrollLeft) bar.scrollLeft = tab.offsetLeft;
    else if (tab.offsetLeft + tab.offsetWidth > bar.scrollLeft + bar.clientWidth) bar.scrollLeft = tab.offsetLeft + tab.offsetWidth - bar.clientWidth;
  }, [activeKey]);

  function navigate(event: KeyboardEvent<HTMLDivElement>) {
    const key = event.target instanceof HTMLElement ? event.target.dataset.view : undefined;
    const view = tabsOf(store.state, area).find((tab) => viewKey(tab) === key);
    if (view === undefined) return;
    if (matchesShortcut("tab-move", event.nativeEvent)) {
      event.preventDefault();
      const next = stepTab(tabsOf(store.state, area), view, event.key === "ArrowRight" ? 1 : -1);
      if (next === undefined) return;
      actions.open(next);
      strip.current?.querySelector<HTMLElement>(`[data-view="${CSS.escape(viewKey(next))}"]`)?.focus();
    } else if (matchesShortcut("tab-delete", event.nativeEvent)) {
      event.preventDefault();
      actions.closeTab(view);
    }
  }

  return (
    <div ref={strip} className="tabs relative -mb-px flex min-w-0 items-end gap-0.5 overflow-x-auto pt-1 [scrollbar-width:none]" role="tablist" aria-label={`${areaLabel(area)} 탭`} onKeyDown={navigate}>
      {tabs.map((view, index) => {
        const selected = active !== undefined && viewKey(active) === viewKey(view);
        const title = titleOf(state, view);
        const icon = TAB_ICON[view.kind];
        return (
          <div
            key={viewKey(view)}
            className={cx("tab group/tab flex h-8 max-w-52 flex-none items-center rounded-t-lg phone:max-w-37 phone:min-w-0 phone:shrink", selected ? "active bg-paper text-ink" : "text-mute hover:bg-block hover:text-ink")}
            role="presentation"
            data-pinned={view.pinned || undefined}
          >
            {icon === undefined ? null : (
              <span className={cx("tico ml-2 grid flex-none place-items-center phone:hidden", selected ? "text-mute" : "text-faint")}>
                <Icon name={icon} size={14} />
              </span>
            )}
            <button
              type="button"
              className="tab-label flex h-full min-w-0 max-w-37 items-center rounded-sm pr-1 pl-2 text-left text-sm whitespace-nowrap text-inherit phone:max-w-24"
              id={tabId(area, view)}
              data-view={viewKey(view)}
              role="tab"
              aria-selected={selected}
              aria-controls={selected ? panelId(area) : undefined}
              tabIndex={selected || (active === undefined && index === 0) ? 0 : -1}
              onClick={() => actions.open(view)}
            >
              <span className="min-w-0 truncate">{title}</span>
            </button>
            <TabMenu area={area} view={view} title={title} />
            <button
              type="button"
              className={cx("tab-pin grid size-6 flex-none place-items-center rounded-sm hover:bg-block focus-visible:opacity-100 phone:hidden", view.pinned ? "text-brand" : "text-faint opacity-0 group-hover/tab:opacity-100 group-focus-within/tab:opacity-100")}
              aria-label={`${title} ${view.pinned ? "고정 해제" : "고정"}`}
              aria-pressed={!!view.pinned}
              title={view.pinned ? "탭 고정 해제" : "탭 고정"}
              onClick={() => actions.toggleTabPin(view)}
            >
              <Icon name="pin" size={14} />
            </button>
            <button
              type="button"
              className={cx("tab-close mr-1 grid size-6 flex-none place-items-center rounded-sm text-faint hover:bg-block hover:text-ink focus-visible:opacity-100 phone:hidden", selected ? "opacity-100" : "opacity-0 group-hover/tab:opacity-100")}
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

const MENU_ROW = "tab-menu-row flex min-h-7 w-full items-center gap-2 rounded-sm px-2 text-left text-sm text-ink hover:bg-block phone:min-h-(--target)";

/**
 * A tab's own menu: pin, its place in its area, and the other area. The keyboard path to everything a drag will do
 * (moving a tab between the two areas), so a tab never needs a pointer to change side. It is drawn over the page, under
 * its own tab, because the strip clips what is longer than the bar.
 */
function TabMenu({ area, view, title }: { readonly area: AreaId; readonly view: Tab; readonly title: string }) {
  const { actions } = useStore("tabs");
  const [place, setPlace] = useState<{ readonly top: number; readonly left: number } | undefined>(undefined);
  const other = area === "center" ? "오른쪽으로 이동" : "가운데로 이동";
  const item = (label: string, run: () => void, className?: string) => (
    <button
      type="button"
      role="menuitem"
      className={cx(MENU_ROW, className)}
      onClick={(event) => {
        (event.currentTarget.closest("details") as HTMLDetailsElement | null)?.removeAttribute("open");
        run();
      }}
    >
      {label}
    </button>
  );
  return (
    <details
      className="tab-menu flex-none"
      onToggle={({ currentTarget }) => {
        // The strip clips its overflow, so the tray is drawn over the page, under the summary that opened it.
        const summary = currentTarget.querySelector("summary");
        if (!currentTarget.open || summary === null) return;
        const box = summary.getBoundingClientRect();
        setPlace({ top: Math.round(box.bottom + 4), left: Math.max(8, Math.round(box.right) - 176) });
      }}
    >
      <summary
        className={cx("tab-more grid size-6 cursor-pointer list-none place-items-center rounded-sm text-faint hover:bg-block hover:text-ink [&::-webkit-details-marker]:hidden", view.pinned && "text-brand")}
        aria-label={`${title} 탭 메뉴`}
        title="탭 메뉴"
        data-view={viewKey(view)}
      >
        <Icon name="list" size={14} />
      </summary>
      <div
        className="tab-menu-list fixed z-30 flex w-44 flex-col gap-px rounded-md border border-soft bg-paper p-1 shadow-[0_12px_32px_-8px_rgb(0_0_0/0.35)]"
        style={place === undefined ? undefined : { top: `${place.top}px`, left: `${place.left}px` }}
        role="menu"
        aria-label={`${title} 탭 메뉴`}
      >
        {item(view.pinned ? "고정 해제" : "고정", () => actions.toggleTabPin(view))}
        {item("앞으로 이동", () => actions.reorderTab(view, -1))}
        {item("뒤로 이동", () => actions.reorderTab(view, 1))}
        {item(other, () => actions.moveTabToOtherArea(view), "tab-move-area")}
        {item("닫기", () => actions.closeTabFromButton(view))}
      </div>
    </details>
  );
}
