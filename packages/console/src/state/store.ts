// The page's one state, shared by both layout shells (desktop and phone). No DOM and no React: a shell or a part reads
// `store.state` and listens for the topic that names what changed; only the actions (`actions.ts`) write it. Swapping
// the shell keeps this object, so what is open, the drafts and the scroll positions outlive the swap.

import type { Access, Agent, Caret, ConversationState, Echo, HealthRow, InboxMarks, InboxReportRef, OpenPicker, PlanCard, ScrollPosition, Theme, Ticket, TicketRead, UpdateInfo, View } from "./types.ts";
import { clampWidth, PANE_DEFAULT } from "./widths.ts";

/** The views a person can open, and the one key each is stored under. */
export const MAIN: View = Object.freeze({ kind: "main" });
export const ALL: View = Object.freeze({ kind: "all" });
export const JOBS: View = Object.freeze({ kind: "jobs" });
export const viewKey = (view: View): string => (view.kind === "ticket" ? `ticket:${view.id}` : view.kind);
/** The view a key names (the inverse of `viewKey`), or `undefined` for anything else. */
export function viewOfKey(key: string | undefined): View | undefined {
  if (key === "main") return MAIN;
  if (key === "all") return ALL;
  if (key === "jobs") return JOBS;
  return typeof key === "string" && key.startsWith("ticket:") && key.length > "ticket:".length ? { kind: "ticket", id: key.slice("ticket:".length) } : undefined;
}
export const sameView = (a: View | undefined, b: View | undefined): boolean => a !== undefined && b !== undefined && viewKey(a) === viewKey(b);
/** The `conversation` query parameter the API takes for a view: a Ticket's id, or `main`. A job list has no conversation. */
export const conversationParam = (view: View): string => (view.kind === "ticket" ? view.id : "main");

const FINISHED = new Set(["completed", "dropped", "stopped", "faulted", "failed"]);
/** The Tickets the All view follows: everything not finished. */
export const openTickets = (tickets: readonly Ticket[]): Ticket[] => tickets.filter((ticket) => !FINISHED.has(ticket.status));

/** What the person chose on an earlier visit, read from storage by the caller. */
export interface SavedChoices {
  readonly tabs?: readonly View[];
  readonly theme?: Theme;
  readonly finishedOpen?: boolean;
  readonly mainHidden?: boolean;
  readonly listHidden?: boolean;
  readonly sidebarHidden?: boolean;
  readonly sidebarWidth?: number;
  readonly inboxWidth?: number;
  readonly mainWidth?: number;
}

/** The accepted Report an Inbox row asked Main to show: its place in the Ticket's count, and the time its mark names. */
export interface ReportRef {
  readonly ticketId: string;
  readonly receivedAt: number;
  /** The accepted Report's place in the Ticket's count, the only thing that names its card; absent on a record from before it. */
  readonly seq?: number;
}

export interface State {
  // What is open: a Ticket, All, or Main. The URL names it; each shell places it its own way.
  view: View;
  // The views open as body tabs on the desktop, in their order; Main is never one. Kept between visits.
  tabs: readonly View[];
  // The view the job tab covered when it was opened, so closing it returns there rather than to a neighbour. Not kept:
  // a fresh open has no job tab.
  jobsReturnTo: View | undefined;
  tickets: readonly Ticket[];
  // Whether the latest read of the list failed, and when the list shown was read: a failed read keeps the list.
  ticketsRead: { failed: boolean; readAt: number | undefined };
  // keyed by viewKey
  conversations: Map<string, ConversationState>;
  // Rows and cards a person opened by hand, keyed `<viewKey>:<rowId>`, kept across view switches and shell swaps.
  rowOverrides: Map<string, string>;
  cardOpen: Map<string, boolean>;
  // The follows' link to Pivot: whether one is open, the failed attempts in a row since one last opened, the last
  // error's text, and when Pivot was last heard from (a follow opened or brought entries).
  connected: boolean;
  connFailures: number;
  connDetail: string | undefined;
  lastEventAt: number | undefined;
  // Per conversation, keyed by viewKey: where the composer sends (`"ticket"` or `"main"`), whether a send is in flight,
  // the last error, and the { settings, catalogue } GET /api/agents returned.
  targets: Map<string, "ticket" | "main">;
  sending: Set<string>;
  errors: Map<string, string>;
  agents: Map<string, Agent>;
  // GET /api/tickets/<id> per Ticket id, read for a Ticket the list's page does not hold and for an ended Ticket's
  // summary: the view, or `{ error }` when it failed.
  ticketViews: Map<string, TicketRead>;
  // `{ key, which }` while a picker is open, at most one at a time.
  openPicker: OpenPicker | undefined;
  // Where each conversation was scrolled to when its part last went away.
  scroll: Map<string, ScrollPosition>;
  // The composer's caret when its part last went away, keyed by viewKey.
  caret: Map<string, Caret>;
  // GET /api/health: the entries of the last read that worked (`undefined` before one has), whether the latest read
  // failed, and when the entries were read.
  health: { entries: readonly HealthRow[] | undefined; failed: boolean; readAt: number | undefined };
  access: Access | undefined;
  // GET /api/update: this checkout's stand against its origin (`undefined` before a read, and on a host without the
  // check, where the header draws no chip at all).
  update: UpdateInfo | undefined;
  // The full-page settings (Models and Extensions), over the view that stays exactly as it was. Not kept.
  settingsOpen: boolean;
  finishedOpen: boolean;
  // The finished section: how many Tickets the core holds in it, whether more remain past those read, and how many
  // pages of it the person asked for ("더 보기"). The in-flight section is always read whole.
  finished: { total: number; more: boolean };
  finishedPages: number;
  // The page's appearance: follow the system, or hold light or dark. Kept between visits.
  theme: Theme;
  // The desktop frame: Main's sidebar hidden, Main enlarged over the body, the Workspace sidebar collapsed, and the side
  // the Workspace sidebar sits on (Main sits on the other). The phone has no sidebars and ignores them.
  mainHidden: boolean;
  mainWide: boolean;
  // The Inbox list folded to its 40 px rail. Kept between visits, like the sidebar's own choice.
  listHidden: boolean;
  // What the Inbox remembers, read from the core (GET /api/inbox): what a person opened, handled and set aside. It is
  // durable there, not here, so the phone and the desktop read one list.
  inbox: InboxMarks;
  // Whether the latest read of the marks failed, and when the marks shown were read: a failed read keeps them.
  inboxRead: { failed: boolean; readAt: number | undefined };
  // GET /api/plans: the plan cards waiting for a person, and whether the latest read failed (the last list is kept).
  plans: readonly PlanCard[];
  plansRead: { failed: boolean; readAt: number | undefined };
  // The plan card a person opened from the Inbox, drawn whole in the body pane in place of the open Ticket. Not a view:
  // a card has no conversation and no URL, so the view and the tabs stay as they were. The plan list keeps it current;
  // a decision, the card's own close, or opening anything else clears it. Not kept between visits.
  planOpen: PlanCard | undefined;
  // The Inbox's second view: the handled Reports, newest first, kept till the person presses 처리됨 again.
  handledOpen: boolean;
  // The Report a person opened from the Inbox and has not answered yet: a message to Main from here about it counts as
  // the reply that handles it. Cleared by the send, by another Inbox row, and by opening another view.
  replyTarget: { readonly ticketId: string; readonly report: InboxReportRef } | undefined;
  // The accepted Report the Inbox opened: the conversation reads Main back to that card, scrolls it into view, marks
  // it read once drawn, and clears this. Only `seq` names the card; a row from before the count opens Main and stops.
  reportFocus: ReportRef | undefined;
  // The view the Inbox last had open, so its workspace can return to it after Main. Not saved: a reload falls back to
  // the last tab.
  inboxView: View | undefined;
  // The phone: whether the list of conversations lies over the open one. Not kept: opening anything clears it.
  phoneList: boolean;
  // What the mounted shell actually shows of the Inbox list: the wide pane, the narrow overlay, the phone list.
  // Reported by the shell, read by the palette's list label.
  inboxListShown: boolean;
  sidebarHidden: boolean;
  // How wide each adjustable desktop column is, in px: the Workspace sidebar, the Inbox list and Main. Kept between
  // visits; the shell fits them to the window (widths.ts), so a saved width never squeezes the body away.
  sidebarWidth: number;
  inboxWidth: number;
  mainWidth: number;
  // What the title bar's search entry holds: the Ticket list shows only the Tickets whose title has it.
  query: string;
  // The command palette (Cmd/Ctrl+K), over whichever shell is mounted.
  paletteOpen: boolean;
  // The new-Workspace dialog. UI only: nothing it shows can be created yet.
  workspaceOpen: boolean;
  // The shortcuts sheet (Cmd+Shift+/), over whichever shell is mounted.
  sheetOpen: boolean;
  // The picture viewer (#392, #414), over whichever shell is mounted: the page behind it is inert and hears no shortcuts.
  pictureOpen: boolean;
  // What the last action did, said on the page's one status line.
  status: string;
  // What slash commands wrote into each conversation, oldest first, keyed by viewKey.
  echoes: Map<string, readonly Echo[]>;
}

/** A fresh state. `saved` holds what the person chose on an earlier visit. */
export function initialState(saved: SavedChoices = {}): State {
  return {
    view: MAIN,
    tabs: saved.tabs ?? [],
    jobsReturnTo: undefined,
    tickets: [],
    ticketsRead: { failed: false, readAt: undefined },
    conversations: new Map(),
    rowOverrides: new Map(),
    cardOpen: new Map(),
    connected: true,
    connFailures: 0,
    connDetail: undefined,
    lastEventAt: undefined,
    targets: new Map(),
    sending: new Set(),
    errors: new Map(),
    agents: new Map(),
    ticketViews: new Map(),
    openPicker: undefined,
    scroll: new Map(),
    caret: new Map(),
    health: { entries: undefined, failed: false, readAt: undefined },
    access: undefined,
    update: undefined,
    settingsOpen: false,
    finishedOpen: saved.finishedOpen === true,
    finished: { total: 0, more: false },
    finishedPages: 1,
    theme: saved.theme === "light" || saved.theme === "dark" ? saved.theme : "system",
    mainHidden: saved.mainHidden === true,
    mainWide: false,
    listHidden: saved.listHidden === true,
    inbox: { marks: {}, asOf: 0 },
    inboxRead: { failed: false, readAt: undefined },
    plans: [],
    plansRead: { failed: false, readAt: undefined },
    planOpen: undefined,
    handledOpen: false,
    replyTarget: undefined,
    reportFocus: undefined,
    inboxView: undefined,
    phoneList: false,
    inboxListShown: true,
    sidebarHidden: saved.sidebarHidden === true,
    sidebarWidth: clampWidth("sidebar", saved.sidebarWidth ?? PANE_DEFAULT.sidebar),
    inboxWidth: clampWidth("inbox", saved.inboxWidth ?? PANE_DEFAULT.inbox),
    mainWidth: clampWidth("main", saved.mainWidth ?? PANE_DEFAULT.main),
    query: "",
    paletteOpen: false,
    workspaceOpen: false,
    sheetOpen: false,
    pictureOpen: false,
    status: "",
    echoes: new Map(),
  };
}

/**
 * Topics: `view`, `tabs`, `tickets`, `ticket` (detail: the Ticket id), `conversation` (detail: the viewKey), `rows`
 * (viewKey; a row or a card was opened or shut), `connection`, `health`, `access`, `update`, `agent` (viewKey), `composer`
 * (viewKey), `sent` (viewKey), `picker`, `settings`, `theme`, `sidebar`, `frame`, `query`, `palette`, `workspace`, `inbox`,
 * `inbox-list`, `inbox-shown`, `inbox-marks`, `sheet`, `diagram`, `status`, `echo` (viewKey).
 */
export type Topic =
  | "view" | "tabs" | "tickets" | "ticket" | "plans" | "conversation" | "rows" | "connection" | "health" | "access" | "update"
  | "agent" | "composer" | "sent" | "picker" | "settings" | "theme" | "sidebar" | "frame" | "query" | "palette" | "workspace" | "inbox" | "inbox-list" | "inbox-shown" | "inbox-marks" | "sheet" | "picture" | "status" | "echo";

export interface Store {
  readonly state: State;
  /** Calls `listener` with the detail of each `emit(topic)`; returns the way to stop. */
  on(topic: Topic, listener: (detail?: string) => void): () => void;
  emit(topic: Topic, detail?: string): void;
  /** How many times `topic` (or, with `detail`, that one key of it) has been emitted: what a React binding watches. */
  version(topic: Topic, detail?: string): number;
}

export function createStore(state: State = initialState()): Store {
  const listeners = new Map<Topic, Set<(detail?: string) => void>>();
  const versions = new Map<string, number>();
  const bump = (key: string): void => void versions.set(key, (versions.get(key) ?? 0) + 1);
  return {
    state,
    on(topic, listener) {
      const set = listeners.get(topic) ?? new Set();
      listeners.set(topic, set);
      set.add(listener);
      return () => void set.delete(listener);
    },
    emit(topic, detail) {
      bump(topic);
      if (detail !== undefined) bump(`${topic}:${detail}`);
      const set = listeners.get(topic);
      // A listener a previous one removed (a part its shell just took down) is not called.
      for (const listener of [...(set ?? [])]) if (set?.has(listener)) listener(detail);
    },
    version: (topic, detail) => versions.get(detail === undefined ? topic : `${topic}:${detail}`) ?? 0,
  };
}
