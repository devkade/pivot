// The page's one state, shared by both layout shells (desktop and phone). No DOM: a shell or a part reads `store.state`
// and listens for the topic that names what changed; only the actions (`actions.js`) write it. Swapping the shell keeps
// this object, so what is open, the drafts and the scroll positions outlive the swap.

/** The views a person can open, and the one key each is stored under. */
export const MAIN = Object.freeze({ kind: "main" });
export const ALL = Object.freeze({ kind: "all" });
export const viewKey = (view) => (view.kind === "ticket" ? `ticket:${view.id}` : view.kind);
/** The view a key names (the inverse of `viewKey`), or `undefined` for anything else. */
export function viewOfKey(key) {
  if (key === "main") return MAIN;
  if (key === "all") return ALL;
  return typeof key === "string" && key.startsWith("ticket:") && key.length > "ticket:".length ? { kind: "ticket", id: key.slice("ticket:".length) } : undefined;
}
export const sameView = (a, b) => a !== undefined && b !== undefined && viewKey(a) === viewKey(b);
/** The `conversation` query parameter the API takes for a view: a Ticket's id, or `main`. */
export const conversationParam = (view) => (view.kind === "ticket" ? view.id : "main");

const FINISHED = new Set(["completed", "dropped", "stopped", "faulted", "failed"]);
/** The Tickets the All view follows: everything not finished. */
export const openTickets = (tickets) => tickets.filter((ticket) => !FINISHED.has(ticket.status));

/** A fresh state. `saved` holds what the person chose on an earlier visit (read from storage by the caller). */
export function initialState(saved = {}) {
  return {
    // What is open: a Ticket, All, or Main. The URL names it; each shell places it its own way.
    view: MAIN,
    // The views open as body tabs on the desktop, in their order; Main is never one. Kept between visits.
    tabs: saved.tabs ?? [],
    tickets: [],
    // Whether the latest read of the list failed, and when the list shown was read: a failed read keeps the list.
    ticketsRead: { failed: false, readAt: undefined },
    // keyed by viewKey: { entries: Map<id, entry>, oldest, exhausted, loaded, error }
    conversations: new Map(),
    // Rows and cards a person opened by hand, keyed `<viewKey>:<rowId>`, kept across view switches and shell swaps.
    rowOverrides: new Map(),
    cardOpen: new Map(),
    // The follows' link to Pivot: whether one is open, the failed attempts in a row since one last opened, the last
    // error's text, and when Pivot was last heard from (a follow opened or brought entries).
    connected: true,
    connFailures: 0,
    connDetail: undefined,
    lastEventAt: undefined,
    // Per conversation, keyed by viewKey: where the composer sends (`"ticket"` or `"main"`), whether a send is in flight,
    // the last error, and the { settings, catalogue } GET /api/agents returned.
    targets: new Map(),
    sending: new Set(),
    errors: new Map(),
    agents: new Map(),
    // GET /api/tickets/<id> per Ticket id, read for a Ticket the list's page does not hold and for an ended Ticket's
    // summary: the view, or `{ error }` when it failed.
    ticketViews: new Map(),
    // `{ key, which: "model" | "thinking" }` while a picker is open, at most one at a time.
    openPicker: undefined,
    // Where each conversation was scrolled to when its part last went away: `{ anchor, offset }` or `{ bottom: true }`.
    scroll: new Map(),
    // The composer's caret when its part last went away, keyed by viewKey: `{ start, end, focused }`.
    caret: new Map(),
    // GET /api/health: the entries of the last read that worked (`undefined` before one has), whether the latest read
    // failed, and when the entries were read.
    health: { entries: undefined, failed: false, readAt: undefined },
    access: undefined,
    // The panel of Jobs, Models and Extensions.
    panelOpen: saved.panelOpen === true,
    panelTab: saved.panelTab,
    finishedOpen: saved.finishedOpen === true,
    // The finished section: how many Tickets the core holds in it, whether more remain past those read, and how many
    // pages of it the person asked for ("더 보기"). The in-flight section is always read whole.
    finished: { total: 0, more: false },
    finishedPages: 1,
    // The desktop frame: Main's sidebar hidden, Main enlarged over the body, the primary sidebar collapsed, and the side
    // the primary sidebar sits on (Main sits on the other). The phone has no sidebars and ignores them.
    mainHidden: saved.mainHidden === true,
    mainWide: false,
    // The phone: whether the list of conversations lies over the open one. Not kept: opening anything clears it.
    phoneList: false,
    sidebarHidden: saved.sidebarHidden === true,
    sidebarSide: saved.sidebarSide === "right" ? "right" : "left",
    // What the title bar's search entry holds: the Ticket list shows only the Tickets whose title has it.
    query: "",
    // The shortcuts sheet (Cmd+Shift+/), over whichever shell is mounted.
    sheetOpen: false,
    // What the last action did, said on the page's one status line.
    status: "",
  };
}

/**
 * `{ state, on(topic, listener) -> off, emit(topic, detail) }`. Topics: `view`, `tabs`, `tickets`, `ticket` (detail: the
 * Ticket id), `conversation` (detail: the viewKey), `connection`, `health`, `access`, `agent` (viewKey), `composer`
 * (viewKey), `sent` (viewKey), `picker`, `panel`, `sidebar`, `frame`, `query`, `sheet`, `status`.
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
      const set = listeners.get(topic);
      // A listener a previous one removed (a part its shell just took down) is not called.
      for (const listener of [...(set ?? [])]) if (set.has(listener)) listener(detail);
    },
  };
}
