import { type KeyboardEvent, useLayoutEffect, useRef } from "react";
import { cx } from "../lib/cx.ts";
import { useStore } from "../lib/hooks.ts";
import { Icon, type IconName } from "../parts/icons.tsx";
import { titleOf } from "../state/actions/index.ts";
import { sameView, viewKey } from "../state/store.ts";
import { stepTab } from "../state/tabs.ts";
import type { View } from "../state/types.ts";

export const BODY_PANEL_ID = "body-panel";
export const tabId = (view: View) => `tab-${viewKey(view).replace(/[^\w-]/g, "_")}`;

// Each tab names its kind with a glyph before its title (v29p). Main is never a tab, but the map covers every view.
const TAB_ICON: Readonly<Record<View["kind"], IconName>> = { report: "report", ticket: "ticket", all: "tickets", jobs: "jobs", main: "main" };

export function TabStrip() {
  const { store, actions, state } = useStore("tabs", "view", "tickets");
  const strip = useRef<HTMLDivElement>(null);
  const restoreSelection = useRef(false);
  const active = state.view.kind === "main" ? undefined : state.view;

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

  function navigate(event: KeyboardEvent<HTMLDivElement>) {
    const key = event.target instanceof HTMLElement ? event.target.dataset.view : undefined;
    const view = store.state.tabs.find((tab) => viewKey(tab) === key);
    if (view === undefined) return;
    if (event.key === "ArrowRight" || event.key === "ArrowLeft") {
      event.preventDefault();
      const next = stepTab(store.state.tabs, view, event.key === "ArrowRight" ? 1 : -1);
      if (next === undefined) return;
      actions.open(next);
      strip.current?.querySelector<HTMLElement>(`[data-view="${CSS.escape(viewKey(next))}"]`)?.focus();
    } else if (event.key === "Delete") {
      event.preventDefault();
      actions.closeTab(view);
    }
  }

  return (
    <div ref={strip} className="tabs flex min-h-9 overflow-x-auto" role="tablist" aria-label="열린 탭" onKeyDown={navigate}>
      {state.tabs.map((view, index) => {
        const selected = sameView(view, active);
        const title = titleOf(state, view);
        return (
          <div
            key={viewKey(view)}
            className={cx("tab flex max-w-64 flex-none items-center border-r border-hair", selected ? "active bg-paper text-ink [box-shadow:inset_0_2px_0_var(--brand)]" : "text-mute")}
            role="presentation"
          >
            <button
              type="button"
              className="tab-label flex min-w-0 flex-1 items-center gap-2 py-2 pr-1 pl-3 text-left text-sm text-inherit"
              id={tabId(view)}
              data-view={viewKey(view)}
              role="tab"
              aria-selected={selected}
              aria-controls={selected ? BODY_PANEL_ID : undefined}
              tabIndex={selected || (active === undefined && index === 0) ? 0 : -1}
              onClick={() => actions.open(view)}
            >
              <Icon name={TAB_ICON[view.kind]} size={14} />
              <span className="min-w-0 truncate">{title}</span>
            </button>
            <button
              type="button"
              className="tab-close mr-1 grid size-6 flex-none place-items-center rounded-sm text-inherit hover:bg-block hover:text-ink"
              tabIndex={-1}
              aria-label={`${title} 닫기`}
              title={`${title} 닫기`}
              onClick={() => actions.closeTab(view)}
            >
              <Icon name="close" size={14} />
            </button>
          </div>
        );
      })}
    </div>
  );
}
