// The page's one state, shared by both layout shells (desktop and phone). No DOM and no React: a shell or a part reads
// `store.state` and listens for the topic that names what changed; only the actions (`actions.ts`) write it. Swapping
// the shell keeps this object, so what is open, the drafts and the scroll positions outlive the swap.

import type { Attachment } from "./attachments.ts";
import type { LeftLayout } from "./left-layout.ts";
import type { Paste } from "./pastes.ts";
import { areaView, firstLayout, layoutView, rightShown, type TabArea, type TabLayout } from "./tab-areas.ts";
import type { createReportCache } from "./report-cache.ts";
import { MAIN } from "./views.ts";
import type { Access, Agent, Caret, ConversationState, Echo, HealthRow, InboxMarks, InboxReportRef, MessageMode, OpenPicker, ScrollPosition, Tab, Theme, Ticket, TicketRead, UpdateInfo, View } from "./types.ts";
import { clampWidth, PANE_DEFAULT } from "./widths.ts";

// A view's identity belongs to every part of the page, so it is re-exported where it always was read from.
export { ALL, JOBS, MAIN, NEW, sameView, viewKey, viewOfKey } from "./views.ts";

/**
 * The `conversation` query parameter the API takes for a view: a Ticket's id, or `main`. A job list has no
 * conversation; a Report document sends follow-ups to Main.
 */
export const conversationParam = (view: View): string => (view.kind === "ticket" ? view.id : "main");

const FINISHED = new Set(["completed", "dropped", "stopped", "faulted", "failed"]);
/** The Tickets the All view follows: everything not finished. */
export const openTickets = (tickets: readonly Ticket[]): Ticket[] => tickets.filter((ticket) => !FINISHED.has(ticket.status));

/** What the left sidebar lists (v29p): the Inbox's bands, or every Ticket. */
export type LeftView = "inbox" | "tickets";

/** The phone's drawer over the open view: the left sidebar, Main's, or none. */
export type Drawer = "left" | "right" | undefined;

/** What the person chose on an earlier visit, read from storage by the caller. */
export interface SavedChoices {
  /** The two tab areas as they were left, or a first visit's when nothing usable was stored. */
  readonly layout?: TabLayout;
  /** Whether that layout may be written over: a newer version's is read but never replaced. */
  readonly layoutWritable?: boolean;
  /** The damaged stored values to back up before the first write, and what was wrong with them. */
  readonly layoutRecovery?: Readonly<Record<string, string>>;
  readonly layoutWarnings?: readonly string[];
  readonly theme?: Theme;
  readonly finishedOpen?: boolean;
  /** Whether the Inbox's 처리됨 band shows what it holds. */
  readonly handledOpen?: boolean;
  readonly inboxGroupsCollapsed?: boolean;
  /** Main question ids opened from the Inbox, so their Question Report arrivals show as read. */
  readonly inboxMainSeen?: readonly string[];
  readonly leftLayout?: LeftLayout;
  readonly leftView?: LeftView;
  readonly sidebarHidden?: boolean;
  readonly sidebarWidth?: number;
}

/** The accepted Report an Inbox row asked Main to show: its place in the Ticket's count, and the time its mark names. */
export interface ReportRef {
  readonly ticketId: string;
  readonly receivedAt: number;
  /** The accepted Report's place in the Ticket's count, the only thing that names its card; absent on a record from before it. */
  readonly seq?: number;
}

export interface State {
  // The centre and the right area: each an ordered list of tabs with the one it shows, plus the width and fold the
  // person chose. Kept between visits under one key (state/tab-layout.ts); the migration reads the older keys.
  layout: TabLayout;
  // What is open: the focused area's shown tab, else the other area's. A projection of `layout`, written only by
  // `applyLayout` (state/actions/frame.ts), so nothing can name a view the areas do not hold. The URL names it.
  view: View;
  // Whether a stored layout may be replaced, the damaged values to back up before the first write, and what was wrong
  // with them. Read once at boot (state/actions/saved.ts).
  layoutWritable: boolean;
  layoutRecovery: Readonly<Record<string, string>>;
  layoutWarnings: readonly string[];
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
  readingImages: number;
  composing: boolean;
  unsavedDrafts: Map<string, string | null>;
  updateOpen: boolean;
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
  // pasted is sent after what the person wrote. Its storage belongs to this browser tab across shell swaps.
  pasteStorage?: Pick<Storage, "getItem" | "setItem" | "removeItem">;
  pastes: Map<string, readonly Paste[]>;
  unsavedPastes: Set<string>;
  inputMode?: MessageMode;
  // GET /api/health: the entries of the last read that worked (`undefined` before one has), whether the latest read
  // failed, and when the entries were read.
  health: { entries: readonly HealthRow[] | undefined; failed: boolean; readAt: number | undefined };
  reports?: ReturnType<typeof createReportCache>;
  access: Access | undefined;
  // GET /api/update: this checkout's stand against its origin (`undefined` before a read, and on a host without the
  // check, where the header draws no chip at all).
  update: UpdateInfo | undefined;
  // Full-page views leave the workspace underneath intact. Not persisted.
  page: "settings" | "usage" | undefined;
  finishedOpen: boolean;
  // Whether the Inbox's 처리됨 band is unfolded: what was handled is looked back through, never worked again, so it opens
  // folded, as the Ticket list's 종료 does. Kept between visits.
  handledOpen: boolean;
  inboxGroupsCollapsed: boolean;
  inboxGroupOpen: Map<string, boolean>;
  readProgressTabs: Set<string>;
  // The Report tabs a follow-up request reached Main from, keyed by viewKey: each one keeps the page it was sent from,
  // so another instruction can follow, and closes once the page shows something else (frame.ts). Not kept: the saved
  // layout is the tabs themselves, and a reload opens them as any other tab.
  closeOnLeave: Set<string>;
  // The finished section: how many Tickets the core holds in it, whether more remain past those read, and how many
  // pages of it the person asked for ("더 보기"). The in-flight section is always read whole.
  finished: { total: number; more: boolean };
  finishedPages: number;
  // The page's appearance: follow the system, or hold light or dark. Kept between visits.
  theme: Theme;
  // The left sidebar collapsed, and what it lists. The phone shows both sidebars as drawers and ignores the fold.
  // What the left sidebar lists: the Inbox's bands or every Ticket. Kept between visits.
  leftLayout: LeftLayout;
  leftView: LeftView;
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
  // A Main question the Inbox asked Main to show: its card is scrolled into view and highlighted, then cleared.
  mainQuestionFocus: string | undefined;
  // Main question ids whose Question Report arrival was opened from the Inbox.
  inboxMainSeen: Set<string>;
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
  // How wide the left sidebar is, in px. Kept between visits; the shell fits it to the window (widths.ts), so a saved
  // width never squeezes the body away. The right area's width is `layout.rightWidth`, `undefined` until a person drags
  // its boundary: then it is the body's own width (widths.ts, `bodyWidthRight`).
  sidebarWidth: number;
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
}

/**
 * Whether Main is in sight on the page: the shell reported it (the desktop's right area on Main, the phone's right drawer
 * on Main), or the centre shows Main's own tab. Only the shell knows what it draws: the phone's right area is in sight
 * when its drawer is open, not whenever the area holds Main. What is in sight needs no count.
 */
export const mainInSight = (state: State): boolean => state.mainShown || (state.drawer === undefined && areaView(state.layout, "center")?.kind === "main");

/** The tabs one area holds, in their order. */
export const tabsOf = (state: State, area: "center" | "right"): readonly Tab[] => state.layout.areas[area].tabs;

/** The tab one area shows, as the plain view; `undefined` when it shows none. */
export const shownIn = (state: State, area: "center" | "right"): View | undefined => areaView(state.layout, area);

/** Whether the right area is on screen: it holds tabs, or a person opened it empty by hand. */
export const rightAreaShown = (state: State): boolean => rightShown(state.layout);

/** The area Main's tab is in, or `undefined` while Main is open nowhere. */
export const areaOfMain = (state: State): "center" | "right" | undefined =>
  (["center", "right"] as const).find((area) => state.layout.areas[area].tabs.some((tab) => tab.kind === "main"));

/** One area's state, as the tab model keeps it. */
export const areaIn = (state: State, area: "center" | "right"): TabArea => state.layout.areas[area];

/** A fresh state. `saved` holds what the person chose on an earlier visit. */
export function initialState(saved: SavedChoices = {}): State {
  const layout = saved.layout ?? firstLayout();
  return {
    layout,
    view: layoutView(layout) ?? MAIN,
    layoutWritable: saved.layoutWritable !== false,
    layoutRecovery: saved.layoutRecovery ?? {},
    layoutWarnings: saved.layoutWarnings ?? [],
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
    readingImages: 0,
    composing: false,
    unsavedDrafts: new Map(),
    updateOpen: false,
    errors: new Map(),
    agents: new Map(),
    ticketViews: new Map(),
    openPicker: undefined,
    scroll: new Map(),
    caret: new Map(),
    attachments: new Map(),
    pastes: new Map(),
    unsavedPastes: new Set(),
    health: { entries: undefined, failed: false, readAt: undefined },
    access: undefined,
    update: undefined,
    page: undefined,
    finishedOpen: saved.finishedOpen === true,
    handledOpen: saved.handledOpen === true,
    inboxGroupsCollapsed: saved.inboxGroupsCollapsed === true,
    inboxGroupOpen: new Map(),
    readProgressTabs: new Set(),
    closeOnLeave: new Set(),
    finished: { total: 0, more: false },
    finishedPages: 1,
    theme: saved.theme === "light" || saved.theme === "dark" ? saved.theme : "system",
    leftLayout: saved.leftLayout ?? { mode: "tabs", top: "inbox", ratio: 0.5 },
    leftView: saved.leftView === "tickets" ? "tickets" : "inbox",
    inbox: { marks: {}, asOf: 0 },
    inboxRead: { failed: false, readAt: undefined },
    replyTarget: undefined,
    reportFocus: undefined,
    mainQuestionFocus: undefined,
    inboxMainSeen: new Set(saved.inboxMainSeen ?? []),
    visit: { at: 0, last: 0 },
    inboxView: undefined,
    drawer: undefined,
    inboxListShown: true,
    sidebarHidden: saved.sidebarHidden === true,
    sidebarWidth: clampWidth("sidebar", saved.sidebarWidth ?? PANE_DEFAULT.sidebar),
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
  };
}

/**
 * Topics: `view`, `tabs`, `tickets`, `ticket` (detail: the Ticket id), `conversation` (detail: the viewKey), `rows`
 * (viewKey; a row or a card was opened or shut), `connection`, `health`, `access`, `update`, `agent` (viewKey), `composer`
 * (viewKey), `sent` (viewKey), `compose` (viewKey; a waiting message came back to the composer), `picker`, `settings`, `theme`, `sidebar`, `frame`, `query`, `palette`, `workspace`, `inbox`,
 * `inbox`, `jobs` (the job list is asked for), `inbox-list`, `inbox-shown`, `inbox-marks`, `report-focus`, `visit`, `sheet`, `diagram`, `status`, `main-news`,
 * `echo` (viewKey).
 */
export type Topic =
  | "snapshot" | "view" | "tabs" | "tickets" | "ticket" | "conversation" | "rows" | "connection" | "health" | "input-mode" | "access" | "update"
  | "agent" | "composer" | "sent" | "compose" | "picker" | "settings" | "theme" | "sidebar" | "frame" | "query" | "palette" | "workspace" | "inbox" | "jobs" | "inbox-list" | "inbox-shown" | "inbox-marks" | "report-focus" | "visit" | "sheet" | "picture" | "status" | "main-news" | "echo";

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
