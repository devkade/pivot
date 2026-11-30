// The page's one state, shared by both layout shells (desktop and phone). No DOM: a shell or a part reads `store.state`
// and listens for the topic that names what changed; only the actions (`actions.js`) write it. Swapping the shell keeps
// this object, so what is open, the drafts and the scroll positions outlive the swap.

/** The views a person can open, and the one key each is stored under. */
export const MAIN = Object.freeze({ kind: "main" });
export const ALL = Object.freeze({ kind: "all" });
export const viewKey = (view) => (view.kind === "ticket" ? `ticket:${view.id}` : view.kind);
export const sameView = (a, b) => a !== undefined && b !== undefined && viewKey(a) === viewKey(b);
/** The `conversation` query parameter the API takes for a view: a Ticket's id, or `main`. */
export const conversationParam = (view) => (view.kind === "ticket" ? view.id : "main");

const FINISHED = new Set(["completed", "dropped", "stopped", "faulted", "failed"]);
/** The Tickets the All view follows: everything not finished. */
export const openTickets = (tickets) => tickets.filter((ticket) => !FINISHED.has(ticket.status));

/** A fresh state. `saved` holds what the person chose on an earlier visit (read from storage by the caller). */
export function initialState(saved = {}) {
  return {
    view: MAIN,
    tickets: [],
    // keyed by viewKey: { entries: Map<id, entry>, oldest, exhausted, loaded, error }
    conversations: new Map(),
    // Rows and cards a person opened by hand, keyed `<viewKey>:<rowId>`, kept across view switches and shell swaps.
    rowOverrides: new Map(),
    cardOpen: new Map(),
    connected: true,
    connDetail: undefined,
    // Per conversation, keyed by viewKey: where the composer sends (`"ticket"` or `"main"`), whether a send is in flight,
    // the last error, and the { settings, catalogue } GET /api/agents returned.
    targets: new Map(),
    sending: new Set(),
    errors: new Map(),
    agents: new Map(),
    // `{ key, which: "model" | "thinking" }` while a picker is open, at most one at a time.
    openPicker: undefined,
    // Where each conversation was scrolled to when its part last went away: `{ anchor, offset }` or `{ bottom: true }`.
    scroll: new Map(),
    // The composer's caret when its part last went away, keyed by viewKey: `{ start, end, focused }`.
    caret: new Map(),
    // GET /api/health's entries; `null` when the last read failed, `undefined` before the first.
    health: undefined,
    access: undefined,
    panelOpen: saved.panelOpen === true,
    panelTab: saved.panelTab,
    finishedOpen: saved.finishedOpen === true,
    // The shortcuts sheet (Cmd+Shift+/), over whichever shell is mounted.
    sheetOpen: false,
  };
}

/**
 * `{ state, on(topic, listener) -> off, emit(topic, detail) }`. Topics: `view`, `tickets`, `conversation` (detail: the
 * viewKey), `connection`, `health`, `access`, `agent` (viewKey), `composer` (viewKey), `sent` (viewKey), `picker`,
 * `panel`, `sidebar`, `sheet`.
 */
export function createStore(state = initialState()) {
  const listeners = new Map();
  return {
    state,
    on(topic, listener) {
      const set = listeners.get(topic) ?? new Set();
      listeners.set(topic, set);
      set.add(listener);
      return () => set.delete(listener);
    },
    emit(topic, detail) {
      for (const listener of [...(listeners.get(topic) ?? [])]) listener(detail);
    },
  };
}
