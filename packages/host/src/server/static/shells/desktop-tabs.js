// The desktop body's tab strip: one tab per open Ticket (or All), in the order they were opened. It is a `tablist`:
// ArrowLeft and ArrowRight move between tabs (and show the one they land on), Delete closes the focused tab, and each
// close button is named after its tab. Which tab a close or an arrow lands on is `state/tabs.js`'s.

import { titleOf } from "../parts/header.js";
import { icon } from "../parts/icons.js";
import { el } from "../parts/transcript.js";
import { stepTab } from "../state/tabs.js";
import { sameView, viewKey } from "../state/store.js";

export const BODY_PANEL_ID = "body-panel";
export const tabId = (view) => `tab-${viewKey(view).replace(/[^\w-]/g, "_")}`;

export function mountTabStrip(box, { store, actions }) {
  const { state } = store;
  const strip = el("div", "tabs");
  strip.setAttribute("role", "tablist");
  strip.setAttribute("aria-label", "Open tabs");
  box.append(strip);

  function render() {
    const focused = strip.contains(document.activeElement) ? document.activeElement.dataset.view : undefined;
    const active = state.view.kind === "main" ? undefined : state.view;
    strip.replaceChildren(
      ...state.tabs.map((view, index) => {
        const selected = sameView(view, active);
        const title = titleOf(state, view);
        const wrap = el("div", `tab${selected ? " active" : ""}`);
        wrap.setAttribute("role", "presentation");
        const tab = el("button", "tab-label", title);
        tab.type = "button";
        tab.id = tabId(view);
        tab.dataset.view = viewKey(view);
        tab.setAttribute("role", "tab");
        tab.setAttribute("aria-selected", String(selected));
        if (selected) tab.setAttribute("aria-controls", BODY_PANEL_ID);
        // One tab in the page's Tab order: the shown one, else the first.
        tab.tabIndex = selected || (active === undefined && index === 0) ? 0 : -1;
        tab.addEventListener("click", () => actions.open(view));
        const close = el("button", "tab-close");
        close.type = "button";
        close.tabIndex = -1;
        close.setAttribute("aria-label", `Close ${title}`);
        close.title = `Close ${title}`;
        close.append(icon("close"));
        close.addEventListener("click", () => actions.closeTab(view));
        wrap.append(tab, close);
        return wrap;
      }),
    );
    // A redraw keeps focus on the tab that had it, or moves it to the tab now shown when that one is gone.
    if (focused !== undefined) (strip.querySelector(`[data-view="${CSS.escape(focused)}"]`) ?? strip.querySelector('[aria-selected="true"]'))?.focus();
  }

  strip.addEventListener("keydown", (event) => {
    const key = event.target.dataset?.view;
    const view = state.tabs.find((tab) => viewKey(tab) === key);
    if (view === undefined) return;
    if (event.key === "ArrowRight" || event.key === "ArrowLeft") {
      event.preventDefault();
      const next = stepTab(state.tabs, view, event.key === "ArrowRight" ? 1 : -1);
      actions.open(next);
      strip.querySelector(`[data-view="${CSS.escape(viewKey(next))}"]`)?.focus();
    } else if (event.key === "Delete") {
      event.preventDefault();
      actions.closeTab(view);
    }
  });

  const offs = ["tabs", "view", "tickets"].map((topic) => store.on(topic, render));
  render();
  return {
    destroy() {
      for (const off of offs) off();
      strip.remove();
    },
  };
}
