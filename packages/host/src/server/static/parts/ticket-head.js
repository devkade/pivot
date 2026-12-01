// The line over a Ticket's conversation: the Ticket's state in a word and, while it is in flight, Stop (#152). Stopping
// is for good (GLOSSARY: Stopped never resumes), so the first press only asks, saying so; the second stops. The part
// draws nothing over Main or All. It renders into the box a shell gives it, before the conversation.

import { TICKET_SECTION } from "../state/model.js";
import { sameView } from "../state/store.js";
import { stateLabel } from "../state/tools.js";
import { el } from "./transcript.js";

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
  head.append(status, stop, ask);
  box.append(head);

  // The view whose stop is being asked about; another view, or the Ticket ending, takes the question away.
  let asking;
  let stopping = false;
  function render() {
    const view = of();
    const ticket = view.kind === "ticket" ? state.tickets.find((each) => each.ticketId === view.id) : undefined;
    head.hidden = view.kind !== "ticket";
    status.textContent = ticket ? stateLabel(ticket.status) : "";
    status.hidden = ticket === undefined;
    const stoppable = ticket !== undefined && TICKET_SECTION[ticket.status] === "inFlight";
    if (!stoppable || (asking !== undefined && !sameView(asking, view))) asking = undefined;
    stop.hidden = !stoppable || asking !== undefined;
    ask.hidden = asking === undefined;
    for (const node of [stop, confirm, cancel]) node.disabled = stopping;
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

  const offs = ["view", "tickets"].map((topic) => store.on(topic, render));
  render();
  return {
    destroy() {
      for (const off of offs) off();
      head.remove();
    },
  };
}
