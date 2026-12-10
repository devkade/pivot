// What a person does to the frame: open a view, close a tab, show or hide a region, open the panel or the sheet. Each
// writes the store and emits the topic that changed.

import { type LeftLayout, leftLayout } from "../left-layout.ts";
import { formatRoute } from "../route.ts";
import { type Drawer, type LeftView, MAIN, type RightView, sameView, viewKey } from "../store.ts";
import { closeTab as closeTabIn, toggleTabPin, withTab } from "../tabs.ts";
import type { Tab, Theme, View } from "../types.ts";
import { clampWidth, PANE_DEFAULT, type ResizablePane } from "../widths.ts";
import { announce } from "./connection.ts";
import { isOrdinaryProgress } from "./selectors.ts";
import type { Context } from "./context.ts";
import { FINISHED_OPEN_KEY, HANDLED_OPEN_KEY, INBOX_GROUPS_COLLAPSED_KEY, LEFT_LAYOUT_KEY, LEFT_VIEW_KEY, MAIN_HIDDEN_KEY, MAIN_WIDTH_KEY, RIGHT_VIEW_KEY, SIDEBAR_HIDDEN_KEY, SIDEBAR_WIDTH_KEY, TABS_KEY, THEME_KEY } from "./saved.ts";

function setTabs({ state, storage, store }: Context, tabs: readonly Tab[], emit = true): void {
  if (tabs === state.tabs) return;
  state.tabs = tabs;
  storage.setItem(TABS_KEY, JSON.stringify(tabs.map((tab) => tab.pinned ? { route: formatRoute(tab), pinned: true } : formatRoute(tab))));
  if (emit) store.emit("tabs");
}

/** Moving to Main or a new ordinary progress document retires only progress tabs already read. */
export function replaceReadProgressTabs(ctx: Context, view: View): void {
  if (view.kind !== "main" && !isOrdinaryProgress(ctx.state, view)) return;
  const tabs = ctx.state.tabs.filter((tab) => {
    if (tab.pinned || sameView(tab, view) || tab.kind !== "report" || !isOrdinaryProgress(ctx.state, tab)) return true;
    const mark = ctx.state.inbox.marks[tab.ticketId];
    const read = ctx.state.readProgressTabs.has(viewKey(tab)) || mark?.seen?.seq === tab.seq || mark?.handled?.seq === tab.seq;
    return !read;
  });
  if (tabs.length !== ctx.state.tabs.length) setTabs(ctx, tabs);
}

// One of the desktop frame's on/off choices, kept for the next visit.
function setFrame({ state, storage, store }: Context, field: "mainHidden" | "sidebarHidden", key: string, on: boolean): void {
  if (state[field] === on) return;
  state[field] = on;
  storage.setItem(key, on ? "1" : "0");
  store.emit("frame");
}

// Main's sidebar widened (넓게): a choice for this visit only, as v29p's is.
function setWide({ state, store }: Context, on: boolean): void {
  if (state.mainWide === on) return;
  state.mainWide = on;
  store.emit("frame");
}

// The phone's drawer: not kept, and opening anything closes it.
function setDrawer(ctx: Context, drawer: Drawer): void {
  const { state, store } = ctx;
  if (state.drawer === drawer) return;
  state.drawer = drawer;
  // Main's drawer on Main's own tab is Main in sight: what came while it was shut has been looked at. The same drawer on
  // its job tab shows no conversation, so Main's answers are still unread.
  if (drawer === "right" && state.rightView === "main") clearMainUnread(ctx);
  store.emit("frame");
}

/** Main is in sight now: the answers that waited are read, so Main's entries stop counting them. Their words stay in the
 * live region, where a screen reader has already heard them. */
export function clearMainUnread({ state, store }: Context): void {
  if (state.mainUnread === 0) return;
  state.mainUnread = 0;
  store.emit("main-news");
}

const WIDTH_FIELD = { sidebar: "sidebarWidth", main: "mainWidth" } as const;
const WIDTH_KEY = { sidebar: SIDEBAR_WIDTH_KEY, main: MAIN_WIDTH_KEY } as const;

// How wide one of the desktop's adjustable columns is: kept between the pane's bounds (widths.ts) and saved, so the next
// visit opens the way this one was left.
function setPaneWidth(ctx: Context, pane: ResizablePane, width: number): void {
  const field = WIDTH_FIELD[pane];
  const next = clampWidth(pane, width);
  if (ctx.state[field] === next) return;
  ctx.state[field] = next;
  ctx.storage.setItem(WIDTH_KEY[pane], String(next));
  ctx.store.emit("frame");
}

/**
 * Puts a column back the way a first visit has it: the sidebar at its default width, and Main on the body's own width
 * again, so a drag, an arrow key or a double-click can always come back to the two columns matching.
 */
function resetPaneWidth(ctx: Context, pane: ResizablePane): void {
  if (pane === "sidebar") {
    setPaneWidth(ctx, pane, PANE_DEFAULT.sidebar);
    return;
  }
  if (ctx.state.mainWidth === undefined) return;
  ctx.state.mainWidth = undefined;
  ctx.storage.removeItem(WIDTH_KEY.main);
  ctx.store.emit("frame");
}

// What the right sidebar shows: Main's conversation (its first tab) or the job list. Kept between visits.
function setRightView({ state, storage, store }: Context, view: RightView): void {
  if (state.rightView === view) return;
  state.rightView = view;
  storage.setItem(RIGHT_VIEW_KEY, view);
  store.emit("frame");
}

/** Brings Main's sidebar into sight (the desktop; the phone shows Main by opening it), and leaves the body as it was. */
export function showMain(ctx: Context): void {
  setFrame(ctx, "mainHidden", MAIN_HIDDEN_KEY, false);
  clearMainUnread(ctx);
}

/**
 * Opens `view`: the one thing both shells show as open, and what the URL names. A Ticket, All, a Report, the job list
 * or a new tab also opens as a body tab (or focuses the tab it has); Main opens in its own sidebar, which opening it
 * shows, and in the centre only when its linked tab is open (`openMainTab`).
 */
export function open(ctx: Context, view: View): void {
  const { state, store } = ctx;
  // A focus names one Ticket's one Report in Main; opening anything else ends it, so a later visit cannot be scrolled.
  if (state.reportFocus !== undefined && view.kind !== "main") state.reportFocus = undefined;
  // The Report a person could have answered in Main belongs to that visit; another view ends the offer.
  if (view.kind !== "main") state.replyTarget = undefined;
  // Main's tab and Main's column hold one conversation, so the column gives way while the centre shows Main and comes
  // forward when there is no tab. This settles where Main lands, nothing more: a person who opens the column again
  // (Alt+M, the palette, the tab bar's toggle) keeps it open. Opening Main at all is looking at it.
  if (view.kind === "main" && !sameView(view, state.view)) {
    setFrame(ctx, "mainHidden", MAIN_HIDDEN_KEY, state.tabs.some((tab) => tab.kind === "main"));
    clearMainUnread(ctx);
  }
  // Opening anything on the phone closes the drawer over it, so what was opened is what shows.
  setDrawer(ctx, undefined);
  // The job tab is a detour: remember what it covers, so closing it returns there rather than to a neighbour.
  if (view.kind === "jobs" && state.view.kind !== "jobs") state.jobsReturnTo = state.view;
  replaceReadProgressTabs(ctx, view);
  if (sameView(view, state.view)) {
    if (view.kind === "main") store.emit("view", "main");
    return;
  }
  state.view = view;
  // The Inbox remembers what it had open, whichever way the view changed; the job list is not the Inbox's.
  if (view.kind !== "main" && view.kind !== "jobs" && view.kind !== "new") state.inboxView = view;
  setTabs(ctx, withTab(state.tabs, view));
  // A view opens as it did the first time: its composer sends to its default, with no error left from before.
  state.targets.delete(viewKey(view));
  state.errors.delete(viewKey(view));
  const picker = state.openPicker !== undefined;
  state.openPicker = undefined;
  store.emit("view", view.kind === "main" ? "main" : undefined);
  if (picker) store.emit("picker");
  // The status line never speaks of a view that is no longer in front.
  if (state.status !== "") announce(ctx, "");
}

/**
 * Opens Main in the centre too (v29p's linked Main tab: the left sidebar's Main row, Main's ⤢, a Report's
 * `Main 대화로`). The same conversation stays in Main's sidebar.
 */
export function openMainTab(ctx: Context): void {
  const { state, store } = ctx;
  setDrawer(ctx, undefined);
  const created = !state.tabs.some((tab) => tab.kind === "main");
  if (created) setTabs(ctx, [...state.tabs, MAIN]);
  // Main's tab takes Main's place: the column folds so the same conversation is not twice on screen. The person opens
  // it again by hand and it stays open; this is only where Main lands the first time.
  if (created || state.view.kind !== "main") setFrame(ctx, "mainHidden", MAIN_HIDDEN_KEY, true);
  replaceReadProgressTabs(ctx, MAIN);
  clearMainUnread(ctx);
  if (state.view.kind === "main") store.emit("view", "main");
  else open(ctx, MAIN);
}

/**
 * Closes `view`'s body tab; closing the open one opens its neighbour, or Main when it was the last. A closed job tab
 * returns to the view it covered when that view is still open. The actions that end a document (확인함) close it too.
 */
export function closeTab(ctx: Context, view: View, explicit = false): void {
  const { state, store } = ctx;
  if (!explicit && state.tabs.some((tab) => sameView(tab, view) && tab.pinned)) return;
  const covered = view.kind === "jobs" && sameView(state.view, view) ? state.jobsReturnTo : undefined;
  const back = covered !== undefined && (covered.kind === "main" || state.tabs.some((tab) => sameView(tab, covered))) ? covered : undefined;
  const shown = state.tabs.some((tab) => sameView(tab, state.view)) ? state.view : undefined;
  const next = back === undefined ? closeTabIn(state.tabs, shown, view, explicit) : { tabs: state.tabs.filter((tab) => !sameView(tab, view)), active: back };
  if (next.tabs === state.tabs) return;
  if (view.kind === "jobs") state.jobsReturnTo = undefined;
  // Closing Main's tab gives Main back to its column: the conversation is still there, in its own place.
  if (view.kind === "main") setFrame(ctx, "mainHidden", MAIN_HIDDEN_KEY, false);
  // The shown view moves first, so nothing is ever drawn showing a tab that is already gone.
  setTabs(ctx, next.tabs, false);
  if (!sameView(next.active ?? MAIN, state.view)) open(ctx, next.active ?? MAIN);
  // Closing the linked Main tab while Main is the open view leaves Main in its sidebar and the centre empty.
  else store.emit("view");
  store.emit("tabs");
}

export function frameActions(ctx: Context) {
  const { state, store } = ctx;
  return {
    open: (view: View) => open(ctx, view),
    /** Where the page now stands in the visits it pushed, as the router reads it from the browser's history. */
    setVisit(at: number, last: number): void {
      if (state.visit.at === at && state.visit.last === last) return;
      state.visit = { at, last };
      store.emit("visit");
    },
    /** Closes `view`'s body tab; closing the open one opens its neighbour, or Main when it was the last. A closed job
     * tab returns to the view it covered when that view is still open. */
    closeTab: (view: View) => closeTab(ctx, view),
    closeTabFromButton: (view: View) => closeTab(ctx, view, true),
    toggleTabPin: (view: View): void => setTabs(ctx, toggleTabPin(state.tabs, view)),
    openMainTab: () => openMainTab(ctx),
    /** Widens Main's sidebar (넓게) or puts it back (기본). Not kept between visits. */
    setMainWide: (wide: boolean): void => {
      if (wide) setFrame(ctx, "mainHidden", MAIN_HIDDEN_KEY, false);
      setWide(ctx, wide);
    },
    /** What the left sidebar lists: the Inbox's bands or every Ticket. Kept between visits. */
    /** What the right sidebar shows: Main's conversation or the job list. Kept between visits. */
    setRightView: (view: RightView) => setRightView(ctx, view),
    /**
     * The job list, from the sidebar foot or the palette: the right sidebar shows its 작업 tab and comes into sight.
     */
    openJobs: (): void => {
      setRightView(ctx, "jobs");
      // The sidebar comes into sight, but Main itself is not what it shows: what waited in Main is still unread.
      setFrame(ctx, "mainHidden", MAIN_HIDDEN_KEY, false);
      // Emitted every time, as `openInbox` does: the phone lays the right drawer over the centre, which the desktop's
      // frame toggle cannot say.
      store.emit("jobs");
    },
    setLeftLayout: (layout: LeftLayout): void => {
      state.leftLayout = leftLayout(layout);
      ctx.storage.setItem(LEFT_LAYOUT_KEY, JSON.stringify(state.leftLayout));
      store.emit("frame");
    },
    setLeftView: (view: LeftView): void => {
      if (state.leftView === view) return;
      state.leftView = view;
      ctx.storage.setItem(LEFT_VIEW_KEY, view);
      store.emit("frame");
    },
    /** The mounted shell reports what it actually shows of the Inbox list, so the palette's label matches the pane. */
    setInboxListShown: (shown: boolean): void => {
      if (state.inboxListShown === shown) return;
      state.inboxListShown = shown;
      store.emit("inbox-shown");
    },
    /**
     * Shows or hides the Inbox list through the mounted shell: the desktop's left sidebar on its Inbox, the phone's left
     * drawer. The palette's row and `]` run this.
     */
    toggleInboxList: (): void => {
      store.emit("inbox-list");
    },
    /**
     * The Inbox, from any entry point: the left sidebar lists it again, and the shell shows that sidebar (the phone opens
     * its drawer). Emits `inbox` every time, so `]`, the sidebar and the palette all end in the same place.
     */
    openInbox: (): void => {
      if (state.leftView !== "inbox") {
        state.leftView = "inbox";
        ctx.storage.setItem(LEFT_VIEW_KEY, "inbox");
        store.emit("frame");
      }
      store.emit("inbox");
    },
    /** Hides or shows Main's sidebar (the title bar's toggle, Alt+M). Its draft and reading position stay as they were. */
    setMainHidden(hidden: boolean) {
      setFrame(ctx, "mainHidden", MAIN_HIDDEN_KEY, hidden);
    },
    /** The mounted shell reports whether Main is in sight: the desktop's Main column, the phone's right drawer. */
    setMainShown(shown: boolean): void {
      if (state.mainShown === shown) return;
      state.mainShown = shown;
      // Seeing Main is reading it: what waited there is no longer news.
      if (shown) clearMainUnread(ctx);
      store.emit("main-news");
    },
    /** The phone: lays the left drawer (Inbox and Tickets) or the right one (Main) over the open view, or closes it. */
    setDrawer: (drawer: Drawer) => setDrawer(ctx, drawer),
    setSidebarHidden: (hidden: boolean) => setFrame(ctx, "sidebarHidden", SIDEBAR_HIDDEN_KEY, hidden),
    /** Sets a column's width from its boundary: a drag or the arrow keys. */
    setPaneWidth: (pane: ResizablePane, width: number) => setPaneWidth(ctx, pane, width),
    /** The width a first visit has: the sidebar's default, Main on the body's own width. A double-click or Enter asks for it. */
    resetPaneWidth: (pane: ResizablePane) => resetPaneWidth(ctx, pane),
  };
}

export function uiActions(ctx: Context) {
  const { state, storage, store } = ctx;
  return {
    setQuery(query: string) {
      if (state.query === query) return;
      state.query = query;
      store.emit("query");
    },
    /** The full-page settings; the view under it is untouched, so closing returns to exactly that view. */
    setSettingsOpen(shown: boolean) {
      if (state.settingsOpen === shown) return;
      state.settingsOpen = shown;
      store.emit("settings");
    },
    /** System → light → dark → system, kept for the next visit. */
    cycleTheme() {
      const next: Theme = state.theme === "system" ? "light" : state.theme === "light" ? "dark" : "system";
      state.theme = next;
      storage.setItem(THEME_KEY, next);
      store.emit("theme");
    },
    setFinishedOpen(shown: boolean) {
      state.finishedOpen = shown;
      storage.setItem(FINISHED_OPEN_KEY, shown ? "1" : "0");
      store.emit("sidebar");
    },
    /** The Inbox's 처리됨 band, folded by default: what was handled cannot be handled again. */
    setHandledOpen(shown: boolean) {
      if (state.handledOpen === shown) return;
      state.handledOpen = shown;
      storage.setItem(HANDLED_OPEN_KEY, shown ? "1" : "0");
      store.emit("sidebar");
    },
    setInboxGroupsCollapsed(collapsed: boolean) {
      state.inboxGroupsCollapsed = collapsed;
      state.inboxGroupOpen.clear();
      storage.setItem(INBOX_GROUPS_COLLAPSED_KEY, collapsed ? "1" : "0");
      store.emit("sidebar");
    },
    setInboxGroupOpen(ticketId: string, open: boolean) {
      state.inboxGroupOpen.set(ticketId, open);
      store.emit("sidebar");
    },
    setPaletteOpen(shown: boolean) {
      if (state.paletteOpen === shown) return;
      state.paletteOpen = shown;
      store.emit("palette");
    },
    /** The new-Workspace dialog, UI only: it has no create path yet. */
    setWorkspaceOpen(shown: boolean) {
      if (state.workspaceOpen === shown) return;
      state.workspaceOpen = shown;
      store.emit("workspace");
    },
    setSheetOpen(shown: boolean) {
      if (state.sheetOpen === shown) return;
      state.sheetOpen = shown;
      store.emit("sheet");
    },
    /** The picture viewer (#392, #414): the page behind it is inert and its shortcuts stay off while it is open. */
    setPictureOpen(shown: boolean) {
      if (state.pictureOpen === shown) return;
      state.pictureOpen = shown;
      store.emit("picture");
    },
  };
}
