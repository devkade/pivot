// The page's one state, shared by both layout shells (desktop and phone). No DOM and no React: a shell or a part reads
// `store.state` and listens for the topic that names what changed; only the actions (`actions.ts`) write it. Swapping
// the shell keeps this object, so what is open, the drafts and the scroll positions outlive the swap.

import type { Attachment } from "./attachments.ts";
import type { Paste } from "./pastes.ts";
import type { Access, Agent, Caret, ConversationState, Echo, HealthRow, InboxMarks, InboxReportRef, OpenPicker, ScrollPosition, Tab, Theme, Ticket, TicketRead, UpdateInfo, View } from "./types.ts";
import { clampWidth, PANE_DEFAULT } from "./widths.ts";

/** The views a person can open, and the one key each is stored under. */
export const MAIN: View = Object.freeze({ kind: "main" });
export const ALL: View = Object.freeze({ kind: "all" });
export const JOBS: View = Object.freeze({ kind: "jobs" });
export const NEW: View = Object.freeze({ kind: "new" });
export const viewKey = (view: View): string =>
  view.kind === "document" ? `document:${encodeURIComponent(view.ticketId)}:${encodeURIComponent(view.path)}` : view.kind === "ticket" ? `ticket:${view.id}` : view.kind === "report" ? `report:${view.ticketId}:${view.seq}` : view.kind;
/** The view a key names (the inverse of `viewKey`), or `undefined` for anything else. */
export function viewOfKey(key: string | undefined): View | undefined {
  if (key === "main") return MAIN;
  if (key === "all") return ALL;
  if (key === "jobs") return JOBS;
  if (key === "new") return NEW;
  if (typeof key !== "string") return undefined;
  if (key.startsWith("ticket:") && key.length > "ticket:".length) return { kind: "ticket", id: key.slice("ticket:".length) };
  const document = /^document:([^:]+):([^:]+)$/.exec(key);
  if (document !== null) {
    try {
      return { kind: "document", ticketId: decodeURIComponent(document[1] ?? ""), path: decodeURIComponent(document[2] ?? "") };
    } catch {
      return undefined;
    }
  }
  const report = /^report:(.+):(\d+)$/.exec(key);
  return report === null ? undefined : { kind: "report", ticketId: report[1] ?? "", seq: Number(report[2]) };
}
export const sameView = (a: View | undefined, b: View | undefined): boolean => a !== undefined && b !== undefined && viewKey(a) === viewKey(b);
/**
 * The `conversation` query parameter the API takes for a view: a Ticket's id, or `main`. A job list has no
 * conversation; a Report's document reads Main's, where the core admitted it.
 */
export const conversationParam = (view: View): string => (view.kind === "ticket" ? view.id : "main");

const FINISHED = new Set(["completed", "dropped", "stopped", "faulted", "failed"]);
/** The Tickets the All view follows: everything not finished. */
export const openTickets = (tickets: readonly Ticket[]): Ticket[] => tickets.filter((ticket) => !FINISHED.has(ticket.status));

/** What the left sidebar lists (v29p): the Inbox's bands, or every Ticket. */
export type LeftView = "inbox" | "tickets";

/** What the right sidebar shows (v29p): Main's conversation, or the job list. */
export type RightView = "main" | "jobs";

/** The phone's drawer over the open view: the left sidebar, Main's, or none. */
export type Drawer = "left" | "right" | undefined;

/** What the person chose on an earlier visit, read from storage by the caller. */
export interface SavedChoices {
  readonly tabs?: readonly Tab[];
  readonly theme?: Theme;
  readonly finishedOpen?: boolean;
  /** Whether the Inbox's 처리됨 band shows what it holds. */
  readonly handledOpen?: boolean;
  readonly inboxGroupsCollapsed?: boolean;
  readonly mainHidden?: boolean;
  readonly leftLayout?: import("./left-layout.ts").LeftLayout;
  readonly leftView?: LeftView;
  readonly rightView?: RightView;
  readonly sidebarHidden?: boolean;
  readonly sidebarWidth?: number;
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
  // The views open as body tabs on the desktop, in their order. Main is one only when a person opens it in the centre
  // (v29p's linked Main tab); it lives in its own sidebar either way. Kept between visits, pinned tabs first.
  tabs: readonly Tab[];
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
  answerTargets: Map<string, string | null>;
  // A staged Interview choice, with the Report seq of the Interview it was made on: a newer one that republished the
  // question shows another label for the same key, and only a choice from the version on screen may be sent.
  answerChoices: Map<string, { readonly key: string; readonly label: string; readonly seq?: number }>;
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
  // Pictures waiting in one composer's message, keyed by viewKey (`attachments.ts`). They live only until the message is
  // sent: a draft is text, and a picture kept in storage would outlive the message it belongs to.
  attachments: Map<string, readonly Attachment[]>;
  // Long pastes waiting in one composer's message, keyed by viewKey (`pastes.ts`): the field stays readable and what was
  // pasted is sent after what the person wrote. Not kept either, for the same reason.
  pastes: Map<string, readonly Paste[]>;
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
  // Whether the Inbox's 처리됨 band is unfolded: what was handled is looked back through, never worked again, so it opens
  // folded, as the Ticket list's 종료 does. Kept between visits.
  handledOpen: boolean;
  inboxGroupsCollapsed: boolean;
  inboxGroupOpen: Map<string, boolean>;
  readProgressTabs: Set<string>;
  // The finished section: how many Tickets the core holds in it, whether more remain past those read, and how many
  // pages of it the person asked for ("더 보기"). The in-flight section is always read whole.
  finished: { total: number; more: boolean };
  finishedPages: number;
  // The page's appearance: follow the system, or hold light or dark. Kept between visits.
  theme: Theme;
  // The desktop frame (v29p): Main's sidebar hidden, Main's sidebar widened (넓게), the left sidebar collapsed, and what
  // the left sidebar lists. The phone shows both sidebars as drawers and ignores the first three.
  mainHidden: boolean;
  mainWide: boolean;
  // What the left sidebar lists: the Inbox's bands or every Ticket. Kept between visits.
  leftLayout: import("./left-layout.ts").LeftLayout;
  leftView: LeftView;
  // What the right sidebar shows: Main's conversation or the job list, the two tabs its first row switches. Kept.
  rightView: RightView;
  // What the Inbox remembers, read from the core (GET /api/inbox): what a person opened, handled and set aside. It is
  // durable there, not here, so the phone and the desktop read one list.
  inbox: InboxMarks;
  // Whether the latest read of the marks failed, and when the marks shown were read: a failed read keeps them.
  inboxRead: { failed: boolean; readAt: number | undefined };
  // The Report a person showed in Main and has not answered yet: a message to Main from there about it counts as the
  // reply that handles it. Cleared by the send, by another Report, and by opening another view.
  replyTarget: { readonly ticketId: string; readonly report: InboxReportRef } | undefined;
  // The accepted Report shown in Main: the conversation reads Main back to that card, scrolls it into view, marks it
  // read once drawn, and clears this. Only `seq` names the card; a row from before the count opens Main and stops.
  reportFocus: ReportRef | undefined;
  // Where the page stands in its own run of visits (the browser history entries this page pushed): the location bar's
  // back and forward are live only while there is a visit of this page to go to.
  visit: { at: number; last: number };
  // The view the Inbox last had open, so its workspace can return to it after Main. Not saved: a reload falls back to
  // the last tab.
  inboxView: View | undefined;
  // The phone: the drawer laid over the open view, the left one (the Inbox and the Tickets) or the right one (Main).
  // Not kept: opening anything closes it.
  drawer: Drawer;
  // What the mounted shell actually shows of the Inbox list: the left sidebar on its Inbox, or the phone's left drawer.
  // Reported by the shell, read by the palette's list label.
  inboxListShown: boolean;
  sidebarHidden: boolean;
  // How wide each adjustable desktop column is, in px: the left sidebar and Main. Kept between visits; the shell fits
  // them to the window (widths.ts), so a saved width never squeezes the body away. Main's is `undefined` until a person
  // drags its boundary: then it is the body's own width (widths.ts, `bodyWidthMain`).
  sidebarWidth: number;
  mainWidth: number | undefined;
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
  // What the last local action did, or how the connection changed: said on the page's one status line, which fades as
  // a toast. A finished answer never goes here: Main's answers are said in the live region without a popup and counted
  // on Main's own entries (`mainNews`, `mainUnread`).
  status: string;
  // Main's newest finished answer, for the page's live region, with the moment it came (a new one re-announces). Empty
  // until Main has said something; never drawn as a toast.
  mainNews: { readonly text: string; readonly at: number } | undefined;
  // How many of Main's answers came while Main was out of sight (`mainInSight`): Main's entries in the left sidebar and
  // on the phone's tab bar count them, and opening or looking at Main clears them.
  mainUnread: number;
  // Whether the mounted shell has Main in sight: the desktop's Main column, the phone's right drawer. Reported by the
  // shell, because only it knows what it draws.
  mainShown: boolean;
  // What slash commands wrote into each conversation, oldest first, keyed by viewKey.
  echoes: Map<string, readonly Echo[]>;
  // How many follow-up requests this page sent Main from a Report's document; Main's head counts them (v29p). Not kept.
  followUps: number;
}

/**
 * Whether Main is in sight on the page: the shell reported its own Main (the desktop's column, the phone's right drawer),
 * or the centre shows Main's own tab. What is in sight needs no count: its answers appear in it as they come.
 */
export const mainInSight = (state: State): boolean => state.mainShown || (state.view.kind === "main" && state.tabs.some((tab) => tab.kind === "main"));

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
    answerTargets: new Map(),
    answerChoices: new Map(),
    sending: new Set(),
    errors: new Map(),
    agents: new Map(),
    ticketViews: new Map(),
    openPicker: undefined,
    scroll: new Map(),
    caret: new Map(),
    attachments: new Map(),
    pastes: new Map(),
    health: { entries: undefined, failed: false, readAt: undefined },
    access: undefined,
    update: undefined,
    settingsOpen: false,
    finishedOpen: saved.finishedOpen === true,
    handledOpen: saved.handledOpen === true,
    inboxGroupsCollapsed: saved.inboxGroupsCollapsed === true,
    inboxGroupOpen: new Map(),
    readProgressTabs: new Set(),
    finished: { total: 0, more: false },
    finishedPages: 1,
    theme: saved.theme === "light" || saved.theme === "dark" ? saved.theme : "system",
    mainHidden: saved.mainHidden === true,
    mainWide: false,
    leftLayout: saved.leftLayout ?? { mode: "tabs", top: "inbox", ratio: 0.5 },
    leftView: saved.leftView === "tickets" ? "tickets" : "inbox",
    rightView: saved.rightView === "jobs" ? "jobs" : "main",
    inbox: { marks: {}, asOf: 0 },
    inboxRead: { failed: false, readAt: undefined },
    replyTarget: undefined,
    reportFocus: undefined,
    visit: { at: 0, last: 0 },
    inboxView: undefined,
    drawer: undefined,
    inboxListShown: true,
    sidebarHidden: saved.sidebarHidden === true,
    sidebarWidth: clampWidth("sidebar", saved.sidebarWidth ?? PANE_DEFAULT.sidebar),
    mainWidth: saved.mainWidth === undefined ? undefined : clampWidth("main", saved.mainWidth),
    query: "",
    paletteOpen: false,
    workspaceOpen: false,
    sheetOpen: false,
    pictureOpen: false,
    status: "",
    mainNews: undefined,
    mainUnread: 0,
    mainShown: true,
    echoes: new Map(),
    followUps: 0,
  };
}

/**
 * Topics: `view`, `tabs`, `tickets`, `ticket` (detail: the Ticket id), `conversation` (detail: the viewKey), `rows`
 * (viewKey; a row or a card was opened or shut), `connection`, `health`, `access`, `update`, `agent` (viewKey), `composer`
 * (viewKey), `sent` (viewKey), `picker`, `settings`, `theme`, `sidebar`, `frame`, `query`, `palette`, `workspace`, `inbox`,
 * `inbox`, `jobs` (the job list is asked for), `inbox-list`, `inbox-shown`, `inbox-marks`, `report-focus`, `visit`, `sheet`, `diagram`, `status`, `main-news`,
 * `echo` (viewKey), `follow-ups`.
 */
export type Topic =
  | "view" | "tabs" | "tickets" | "ticket" | "conversation" | "rows" | "connection" | "health" | "access" | "update"
  | "agent" | "composer" | "sent" | "picker" | "settings" | "theme" | "sidebar" | "frame" | "query" | "palette" | "workspace" | "inbox" | "jobs" | "inbox-list" | "inbox-shown" | "inbox-marks" | "report-focus" | "visit" | "sheet" | "picture" | "status" | "main-news" | "echo"
  | "follow-ups";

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
