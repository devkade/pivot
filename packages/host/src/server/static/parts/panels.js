// The panel's sections, one tab each: Jobs, Models, Extensions. Each section owns its markup and returns a refresh; this
// part shows one at a time and reads it from the host when its tab is chosen and on every open, so a section nobody
// looks at asks for nothing. Where the panel sits, and whether it shows, is the shell's.

import { mountExtensions } from "./extensions.js";
import { mountJobs } from "./jobs.js";
import { mountModels } from "./models.js";
import { el } from "./transcript.js";

// Each section takes only the actions it uses: Jobs says a kill on the status line, Models tells the page a role's model
// changed so Main's composer reads it again.
const SECTIONS = [
  { id: "jobs", label: "작업", mount: (node, actions) => mountJobs(node, actions.request, actions.announce) },
  { id: "models", label: "모델", mount: (node, actions) => mountModels(node, actions.request, actions.modelSaved) },
  { id: "extensions", label: "Extension", mount: (node, actions) => mountExtensions(node, actions.request) },
];

/** The tab a stored id names, or the first when nothing (or a tab since removed) was stored. */
export const panelTabOf = (id) => (SECTIONS.find((section) => section.id === id) ?? SECTIONS[0]).id;

export function mountPanels(box, { store, actions }) {
  const { state } = store;
  const head = el("header", "panel-head");
  const close = el("button", "panel-close", "\u00d7");
  close.type = "button";
  close.title = "닫기 (Esc)";
  close.setAttribute("aria-label", "패널 닫기");
  head.append(el("span", "panel-title", "패널"), close);
  const tabs = el("div", "panel-tabs");
  tabs.setAttribute("role", "tablist");
  tabs.setAttribute("aria-label", "패널 탭");
  const body = el("div", "panel-body");
  box.append(head, tabs, body);

  const sections = SECTIONS.map((section) => {
    const node = el("section", "panel-section");
    node.id = `panel-${section.id}`;
    node.setAttribute("role", "tabpanel");
    node.setAttribute("aria-labelledby", `panel-tab-${section.id}`);
    body.append(node);
    return { ...section, node, refresh: section.mount(node, actions) };
  });

  function render() {
    const chosen = panelTabOf(state.panelTab);
    tabs.replaceChildren(
      ...sections.map((section) => {
        const tab = el("button", `panel-tab${chosen === section.id ? " active" : ""}`, section.label);
        tab.type = "button";
        tab.id = `panel-tab-${section.id}`;
        tab.setAttribute("role", "tab");
        tab.setAttribute("aria-selected", String(chosen === section.id));
        tab.addEventListener("click", () => actions.selectPanelTab(section.id));
        return tab;
      }),
    );
    for (const section of sections) section.node.hidden = section.id !== chosen;
    if (state.panelOpen) void sections.find((section) => section.id === chosen)?.refresh();
  }

  close.addEventListener("click", () => actions.setPanelOpen(false));
  const off = store.on("panel", render);
  render();
  return {
    destroy() {
      off();
      head.remove();
      tabs.remove();
      body.remove();
    },
  };
}
