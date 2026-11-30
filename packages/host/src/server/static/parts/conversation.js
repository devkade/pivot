// A conversation's transcript: the rows, "load older", the working line and the jump to the newest. It renders into the
// box a shell gives it and never asks which shell that is. `of()` names the view it shows (the open view, or later a
// fixed one), so the same part serves wherever a shell places a conversation.

import { conversationsOf, cardsFor, entriesOfView, overridesFor } from "../state/actions.js";
import { buildRows } from "../state/model.js";
import { openTickets, viewKey } from "../state/store.js";
import { el, renderRows } from "./transcript.js";

const NEAR_BOTTOM_PX = 80;
const rowSelector = (key) => `[data-row-key="${CSS.escape(key)}"]`;

// Why the transcript is empty: it is loading, it is empty, or it could not be read.
function placeholder(state, view) {
  if (view.kind === "all") return el("div", "placeholder", openTickets(state.tickets).length === 0 ? "no Ticket in flight" : "no entries yet");
  const conversation = state.conversations.get(viewKey(view));
  if (conversation?.error !== undefined) {
    const node = el("div", "placeholder placeholder-error");
    node.append(el("div", undefined, `could not load this conversation: ${conversation.error}`), el("div", "placeholder-note", "retrying…"));
    return node;
  }
  // A Ticket with no Executor conversation yet is not an error: the Executor is created on its first message.
  if (view.kind === "ticket" && !conversation?.loaded) return el("div", "placeholder", "no Executor conversation yet");
  return el("div", "placeholder", conversation?.loaded ? "no entries yet" : "loading…");
}

/** The first row whose bottom is below the scroller's top, and how far its top sits from that edge. */
function anchorOf(scroller, rows) {
  const near = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < NEAR_BOTTOM_PX;
  if (near) return { bottom: true };
  const top = scroller.getBoundingClientRect().top;
  for (const row of rows.children) {
    const box = row.getBoundingClientRect();
    if (box.bottom > top) return { anchor: row.getAttribute("data-row-key"), offset: box.top - top };
  }
  return { bottom: true };
}

/** Mounts the transcript of `of()` into `box`; returns `{ destroy() }`. */
export function mountConversation(box, { store, actions }, { of }) {
  const { state } = store;
  const wrap = el("div", "conv");
  const scroller = el("div", "conv-scroller");
  const column = el("div", "conv-column");
  const older = el("button", "conv-older", "load older");
  older.type = "button";
  const rows = el("div", "conv-rows");
  const working = el("div", "conv-working");
  const workingText = el("span", undefined, "working…");
  working.append(el("span", "dot"), workingText);
  const toBottom = el("button", "conv-bottom", "\u2193");
  toBottom.type = "button";
  toBottom.title = "scroll to the newest";
  toBottom.setAttribute("aria-label", "scroll to the newest");
  column.append(older, rows, working);
  scroller.append(column);
  wrap.append(scroller, toBottom);
  box.append(wrap);

  let view = of();
  let release = actions.watch(view);

  const atBottom = () => scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < NEAR_BOTTOM_PX;
  const scrollToBottom = () => {
    scroller.scrollTop = scroller.scrollHeight;
  };
  const updateToBottom = () => {
    toBottom.hidden = atBottom();
  };

  /** `keepRow`: a row whose place on screen must not move (one just opened or closed). */
  function render(keepRow) {
    wrap.dataset.view = viewKey(view);
    const wasAtBottom = atBottom();
    const before = keepRow === undefined ? undefined : rows.querySelector(rowSelector(keepRow))?.getBoundingClientRect().top;
    const built = buildRows(entriesOfView(state, view));
    rows.replaceChildren(
      renderRows(built.rows, {
        overrides: overridesFor(state, view),
        cards: cardsFor(state, view),
        runningRowId: built.runningRowId,
        onToggle: (rowKey, role, kind) => {
          actions.toggleRow(view, rowKey, role, kind);
          render(rowKey);
        },
        onCard: (itemId, open) => actions.rememberCard(view, itemId, open),
      }),
    );
    if (built.rows.length === 0) rows.append(placeholder(state, view));
    const after = keepRow === undefined ? undefined : rows.querySelector(rowSelector(keepRow))?.getBoundingClientRect().top;
    if (before !== undefined && after !== undefined) scroller.scrollTop += after - before;
    else if (wasAtBottom) scrollToBottom();
    const ticket = view.kind === "ticket" ? state.tickets.find((item) => item.ticketId === view.id) : undefined;
    // Only a tool call with no result is work in progress, and the model says which run that is.
    working.hidden = !(built.working || ticket?.status === "working");
    workingText.textContent = built.working ? "working…" : "the ticket is working…";
    older.hidden = view.kind === "all" || state.conversations.get(viewKey(view))?.exhausted === true;
    updateToBottom();
  }

  /** Puts the reading position back where the part last left this view, or at the newest entry. */
  function restore() {
    const saved = state.scroll.get(viewKey(view));
    state.scroll.delete(viewKey(view));
    const row = saved?.anchor === undefined ? undefined : rows.querySelector(rowSelector(saved.anchor));
    if (row) scroller.scrollTop += row.getBoundingClientRect().top - scroller.getBoundingClientRect().top - saved.offset;
    else scrollToBottom();
    updateToBottom();
  }

  const shows = (key) => conversationsOf(state, view).some((each) => viewKey(each) === key);
  const offs = [
    store.on("conversation", (key) => {
      if (shows(key)) render();
    }),
    store.on("tickets", () => render()),
    store.on("sent", (key) => {
      if (shows(key)) scrollToBottom();
    }),
    store.on("view", () => {
      const next = of();
      if (viewKey(next) === viewKey(view)) return;
      // Each view keeps its own reading position: coming back to a tab finds the line it was left at.
      actions.rememberScroll(view, anchorOf(scroller, rows));
      release();
      view = next;
      release = actions.watch(view);
      render();
      restore();
    }),
  ];

  older.addEventListener("click", () => void actions.loadOlder(view));
  toBottom.addEventListener("click", scrollToBottom);
  scroller.addEventListener("scroll", updateToBottom);
  // The copy button of a code block lives in rendered markdown, so one delegated listener serves every block.
  rows.addEventListener("click", (event) => {
    const button = event.target.closest?.("[data-copy]");
    const code = button?.parentElement?.querySelector("code");
    if (!code) return;
    void navigator.clipboard?.writeText(code.textContent ?? "");
    button.textContent = "copied";
    setTimeout(() => {
      button.textContent = "copy";
    }, 1200);
  });

  render();
  restore();

  return {
    destroy() {
      actions.rememberScroll(view, anchorOf(scroller, rows));
      for (const off of offs) off();
      release();
      wrap.remove();
    },
  };
}
