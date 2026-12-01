// The list of views a person can open: Main, All, the Tickets in flight and, folded, the finished ones. Picking one
// opens it through the actions (on the phone, opening also takes the list away: `actions.open`).

import { TICKET_SECTION } from "../state/model.js";
import { ALL, MAIN, sameView } from "../state/store.js";
import { listWords } from "../state/status.js";
import { ago } from "../state/time.js";
import { stateLabel } from "../state/tools.js";
import { el } from "./transcript.js";

// The ages are redrawn this often, so "now" does not stay on a list left open.
const AGE_REDRAW_MS = 30_000;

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
export function mountTicketList(box, { store, actions }) {
  const { state } = store;
  const nav = el("nav", "nav-items");
  nav.setAttribute("aria-label", "대화");
  box.append(nav);

  function item(view, label, status, age) {
    const active = sameView(view, state.view);
    const button = el("button", `nav-item${active ? " active" : ""}`);
    button.type = "button";
    if (active) button.setAttribute("aria-current", "page");
    const look = status ? (STATES[status] ?? { icon: "\u00b7", tone: "muted" }) : undefined;
    button.append(el("span", look ? `state ${look.tone}` : "state", look ? look.icon : ""), el("span", "nav-title", label), el("span", "nav-age", age ?? ""));
    if (status) button.title = `${label} \u00b7 ${stateLabel(status)}`;
    button.addEventListener("click", () => actions.open(view));
    return button;
  }

  const ticketItem = (ticket, now) => item({ kind: "ticket", id: ticket.ticketId }, ticket.title || ticket.ticketId, ticket.status, ago(ticket.updatedAt, now));

  function render() {
    const now = Date.now();
    const frag = document.createDocumentFragment();
    // A failed read of the list leaves the list it had; the line says how old it is.
    const stale = listWords(state.ticketsRead, now);
    if (stale !== undefined) frag.append(el("div", "nav-stale", stale));
    // A search narrows the list to the Tickets whose title or id holds it, finished ones included and unfolded.
    const query = state.query.trim().toLowerCase();
    const tickets = query === "" ? state.tickets : state.tickets.filter((ticket) => `${ticket.title ?? ""} ${ticket.ticketId}`.toLowerCase().includes(query));
    if (query === "") frag.append(item(MAIN, "Main"), item(ALL, "전체"));
    else if (tickets.length === 0) frag.append(el("div", "nav-empty", "일치하는 Ticket이 없습니다"));
    const inFlight = tickets.filter((ticket) => (TICKET_SECTION[ticket.status] ?? "inFlight") === "inFlight");
    const finished = tickets.filter((ticket) => TICKET_SECTION[ticket.status] === "finished");
    if (inFlight.length > 0) {
      frag.append(el("div", "nav-section", "진행 중"));
      for (const ticket of inFlight) frag.append(ticketItem(ticket, now));
    }
    if (finished.length > 0 && query !== "") {
      frag.append(el("div", "nav-section", "종료"));
      for (const ticket of finished) frag.append(ticketItem(ticket, now));
    } else if (finished.length > 0) {
      const open = state.finishedOpen;
      const header = el("button", "nav-section nav-section-toggle");
      header.type = "button";
      header.setAttribute("aria-expanded", String(open));
      header.append(el("span", `chevron${open ? " open" : ""}`, "\u203a"), el("span", undefined, `종료 (${finished.length.toLocaleString("ko-KR")})`));
      header.addEventListener("click", () => actions.setFinishedOpen(!open));
      frag.append(header);
      if (open) for (const ticket of finished) frag.append(ticketItem(ticket, now));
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
