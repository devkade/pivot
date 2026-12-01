// The head over a Ticket's conversation: the Ticket's state in a word and, while it is in flight, Stop (#152). Stopping
// is for good (GLOSSARY: Stopped never resumes), so the first press only asks, saying so; the second stops. Once the
// Ticket has ended, the head is its summary (#153): when it ended, how long it ran, its Assignments, what its answers
// cost, and the outcome text with its evidence, so the outcome shows without scrolling. The part draws nothing over Main
// or All. It renders into the box a shell gives it, before the conversation.

import { entriesOfView, ticketOf } from "../state/actions.js";
import { formatCost, TICKET_SECTION } from "../state/model.js";
import { endedSummary, readKey } from "../state/outcome.js";
import { sameView, viewKey } from "../state/store.js";
import { ago } from "../state/time.js";
import { stateLabel } from "../state/tools.js";
import { el } from "./transcript.js";

const dateTime = new Intl.DateTimeFormat("ko-KR", { dateStyle: "medium", timeStyle: "short" });

function button(className, text) {
  const node = el("button", className, text);
  node.type = "button";
  return node;
}

/** Mounts the head of `of()` into `box`; returns `{ destroy() }`. */
export function mountTicketHead(box, { store, actions }, { of }) {
  const { state } = store;
  const head = el("div", "ticket-head");
  const status = el("span", "chip ticket-status");
  const stop = button("ticket-stop", "중지");
  stop.title = "이 Ticket의 Executor를 멈추고 Ticket을 끝냅니다";
  const ask = el("div", "ticket-stop-ask");
  ask.setAttribute("role", "group");
  ask.setAttribute("aria-label", "Ticket 중지 확인");
  const confirm = button("ticket-stop-confirm", "중지");
  const cancel = button("ticket-stop-cancel", "취소");
  ask.append(el("span", "ticket-stop-why", "중지한 Ticket은 다시 열리지 않습니다."), confirm, cancel);
  const facts = el("span", "ticket-facts");
  const summary = el("div", "ticket-summary");
  const outcome = el("p", "ticket-outcome");
  const evidence = el("details", "ticket-evidence");
  const evidenceText = el("pre", "code");
  evidence.append(el("summary", undefined, "근거"), evidenceText);
  summary.append(outcome, evidence);
  head.append(status, facts, stop, ask, summary);
  box.append(head);

  // The view whose stop is being asked about; another view, or the Ticket ending, takes the question away.
  let asking;
  let stopping = false;
  // A Ticket the list's page does not hold (an older one opened by a link or a kept tab) is read on its own when its
  // view opens, and again each time the list is read, so its state and Stop follow it as they would on the list.
  function readOffList(again) {
    const view = of();
    if (view.kind !== "ticket" || state.tickets.some((each) => each.ticketId === view.id)) return;
    if (again || !state.ticketViews.has(view.id)) void actions.loadTicket(view);
  }

  // The read last asked for, by `readKey`: a status change (a resume, a stop) or newer activity (a Ticket that resumed
  // and ended again) reads the Ticket again, once. A read that already matches the Ticket is not read again.
  let requested;
  function renderSummary(view, ticket) {
    const read = view.kind === "ticket" ? state.ticketViews.get(view.id) : undefined;
    const ended = ticket !== undefined && TICKET_SECTION[ticket.status] === "finished";
    const wanted = ended ? readKey(ticket) : undefined;
    if (wanted !== undefined && wanted !== requested && readKey(read) !== wanted) {
      requested = wanted;
      void actions.loadTicket(view);
    }
    const conversation = state.conversations.get(viewKey(view));
    const shown = ended && read?.error === undefined ? endedSummary(read, entriesOfView(state, view), conversation?.exhausted === true) : undefined;
    summary.hidden = !ended || (shown === undefined && read?.error === undefined);
    facts.hidden = !ended;
    if (ended && read?.error !== undefined) {
      facts.textContent = "";
      outcome.textContent = `요약을 불러오지 못했습니다: ${read.error}`;
      outcome.hidden = false;
      evidence.hidden = true;
      return;
    }
    if (shown === undefined) {
      facts.textContent = "";
      return;
    }
    const now = Date.now();
    const parts = [`${ago(shown.endedAt, now)} 종료`];
    if (shown.ranFor !== undefined) parts.push(`${shown.ranFor} 실행`);
    parts.push(`Assignment ${shown.assignments}개`, `${formatCost(shown.cost)}${shown.partial ? " 이상" : ""}`);
    facts.textContent = parts.join(" \u00b7 ");
    facts.title = `${dateTime.format(new Date(shown.endedAt))} 종료${shown.partial ? " \u00b7 비용은 불러온 기록만 더한 값입니다" : ""}`;
    outcome.textContent = shown.text ?? (shown.resumes ? "" : "중지된 Ticket입니다. 다시 열리지 않습니다.");
    outcome.hidden = outcome.textContent === "";
    evidence.hidden = shown.evidence === undefined;
    evidenceText.textContent = shown.evidence ?? "";
  }

  function render() {
    const view = of();
    const ticket = ticketOf(state, view);
    head.hidden = view.kind !== "ticket";
    status.textContent = ticket ? stateLabel(ticket.status) : "";
    status.hidden = ticket === undefined;
    const stoppable = ticket !== undefined && TICKET_SECTION[ticket.status] === "inFlight";
    if (!stoppable || (asking !== undefined && !sameView(asking, view))) asking = undefined;
    stop.hidden = !stoppable || asking !== undefined;
    ask.hidden = asking === undefined;
    for (const node of [stop, confirm, cancel]) node.disabled = stopping;
    renderSummary(view, ticket);
  }

  stop.addEventListener("click", () => {
    asking = of();
    render();
    cancel.focus();
  });
  cancel.addEventListener("click", () => {
    asking = undefined;
    render();
    stop.focus();
  });
  confirm.addEventListener("click", async () => {
    const view = asking;
    if (view === undefined) return;
    stopping = true;
    render();
    await actions.stopTicket(view);
    stopping = false;
    asking = undefined;
    render();
  });

  const offs = [
    store.on("view", () => {
      readOffList(false);
      render();
    }),
    store.on("tickets", () => {
      readOffList(true);
      render();
    }),
    store.on("ticket", (id) => id === of().id && render()),
  ];
  readOffList(false);
  // The cost follows the answers as they load or arrive.
  offs.push(store.on("conversation", (key) => key === viewKey(of()) && render()));
  render();
  return {
    destroy() {
      for (const off of offs) off();
      head.remove();
    },
  };
}
