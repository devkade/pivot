// The list of views a person can open: Main, All, the Tickets in flight and, folded, the finished ones. Picking one
// opens it through the actions; `onPick` lets the shell that placed the list follow the pick (the phone leaves its list).

import { TICKET_SECTION } from "../state/model.js";
import { ALL, MAIN, sameView } from "../state/store.js";
import { el } from "./transcript.js";

// The ages are redrawn this often, so "now" does not stay on a list left open.
const AGE_REDRAW_MS = 30_000;

function ago(at, now = Date.now()) {
  if (!at) return "";
  const seconds = Math.max(0, Math.round((now - at) / 1000));
  if (seconds < 60) return "now";
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m`;
  if (seconds < 86_400) return `${Math.floor(seconds / 3600)}h`;
  if (seconds < 86_400 * 7) return `${Math.floor(seconds / 86_400)}d`;
  return new Date(at).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

const STATES = {
  working: { icon: "\u25cf", tone: "working" },
  completed: { icon: "\u2713", tone: "completed" },
  failed: { icon: "\u2717", tone: "failed" },
  faulted: { icon: "\u2717", tone: "failed" },
  attention: { icon: "?", tone: "attention" },
  blocked: { icon: "?", tone: "attention" },
  stopped: { icon: "\u2013", tone: "muted" },
  dropped: { icon: "\u2013", tone: "muted" },
};

/** Mounts the list into `box`; returns `{ destroy() }`. */
export function mountTicketList(box, { store, actions }, { onPick } = {}) {
  const { state } = store;
  const nav = el("nav", "nav-items");
  nav.setAttribute("aria-label", "Conversations");
  box.append(nav);

  function item(view, label, status, age) {
    const active = sameView(view, state.view);
    const button = el("button", `nav-item${active ? " active" : ""}`);
    button.type = "button";
    if (active) button.setAttribute("aria-current", "page");
    const look = status ? (STATES[status] ?? { icon: "\u00b7", tone: "muted" }) : undefined;
    button.append(el("span", look ? `state ${look.tone}` : "state", look ? look.icon : ""), el("span", "nav-title", label), el("span", "nav-age", age ?? ""));
    if (status) button.title = `${label} \u00b7 ${status}`;
    button.addEventListener("click", () => {
      actions.open(view);
      onPick?.(view);
    });
    return button;
  }

  const ticketItem = (ticket) => item({ kind: "ticket", id: ticket.ticketId }, ticket.title || ticket.ticketId, ticket.status, ago(ticket.updatedAt));

  function render() {
    const frag = document.createDocumentFragment();
    // A search narrows the list to the Tickets whose title or id holds it, finished ones included and unfolded.
    const query = state.query.trim().toLowerCase();
    const tickets = query === "" ? state.tickets : state.tickets.filter((ticket) => `${ticket.title ?? ""} ${ticket.ticketId}`.toLowerCase().includes(query));
    if (query === "") frag.append(item(MAIN, "Main"), item(ALL, "All"));
    else if (tickets.length === 0) frag.append(el("div", "nav-empty", "no Ticket matches"));
    const inFlight = tickets.filter((ticket) => (TICKET_SECTION[ticket.status] ?? "inFlight") === "inFlight");
    const finished = tickets.filter((ticket) => TICKET_SECTION[ticket.status] === "finished");
    if (inFlight.length > 0) {
      frag.append(el("div", "nav-section", "in flight"));
      for (const ticket of inFlight) frag.append(ticketItem(ticket));
    }
    if (finished.length > 0 && query !== "") {
      frag.append(el("div", "nav-section", "finished"));
      for (const ticket of finished) frag.append(ticketItem(ticket));
    } else if (finished.length > 0) {
      const open = state.finishedOpen;
      const header = el("button", "nav-section nav-section-toggle");
      header.type = "button";
      header.setAttribute("aria-expanded", String(open));
      header.append(el("span", `chevron${open ? " open" : ""}`, "\u203a"), el("span", undefined, `finished (${finished.length})`));
      header.addEventListener("click", () => actions.setFinishedOpen(!open));
      frag.append(header);
      if (open) for (const ticket of finished) frag.append(ticketItem(ticket));
    }
    nav.replaceChildren(frag);
  }

  const offs = ["tickets", "view", "sidebar", "query"].map((topic) => store.on(topic, render));
  const timer = setInterval(render, AGE_REDRAW_MS);
  render();
  return {
    destroy() {
      clearInterval(timer);
      for (const off of offs) off();
      nav.remove();
    },
  };
}
