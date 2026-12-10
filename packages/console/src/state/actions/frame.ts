// What a person does to the frame: open a view, close a tab, show or hide a region, open the panel or the sheet. Each
// writes the store and emits the topic that changed.

import { formatRoute } from "../route.ts";
import { type Drawer, type LeftView, MAIN, sameView, viewKey } from "../store.ts";
import { closeTab as closeTabIn, withTab } from "../tabs.ts";
import type { Theme, View } from "../types.ts";
import { clampWidth, PANE_DEFAULT, type ResizablePane } from "../widths.ts";
import { announce } from "./connection.ts";
import type { Context } from "./context.ts";
import { FINISHED_OPEN_KEY, LEFT_VIEW_KEY, MAIN_HIDDEN_KEY, MAIN_WIDTH_KEY, SIDEBAR_HIDDEN_KEY, SIDEBAR_WIDTH_KEY, TABS_KEY, THEME_KEY } from "./saved.ts";

function setTabs({ state, storage, store }: Context, tabs: readonly View[], emit = true): void {
  if (tabs === state.tabs) return;
  state.tabs = tabs;
  storage.setItem(TABS_KEY, JSON.stringify(tabs.map(formatRoute)));
  if (emit) store.emit("tabs");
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
function setDrawer({ state, store }: Context, drawer: Drawer): void {
  if (state.drawer === drawer) return;
  state.drawer = drawer;
  store.emit("frame");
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

/** Brings Main's sidebar into sight (the desktop; the phone shows Main by opening it), and leaves the body as it was. */
export function showMain(ctx: Context): void {
  setFrame(ctx, "mainHidden", MAIN_HIDDEN_KEY, false);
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
  if (view.kind === "main") setFrame(ctx, "mainHidden", MAIN_HIDDEN_KEY, false);
  // Opening anything on the phone closes the drawer over it, so what was opened is what shows.
  setDrawer(ctx, undefined);
  // The job tab is a detour: remember what it covers, so closing it returns there rather than to a neighbour.
  if (view.kind === "jobs" && state.view.kind !== "jobs") state.jobsReturnTo = state.view;
  if (sameView(view, state.view)) return;
  state.view = view;
  // The Inbox remembers what it had open, whichever way the view changed; the job list is not the Inbox's.
  if (view.kind !== "main" && view.kind !== "jobs" && view.kind !== "new") state.inboxView = view;
  setTabs(ctx, withTab(state.tabs, view));
  // A view opens as it did the first time: its composer sends to its default, with no error left from before.
  state.targets.delete(viewKey(view));
  state.errors.delete(viewKey(view));
  const picker = state.openPicker !== undefined;
  state.openPicker = undefined;
  store.emit("view");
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
  if (!state.tabs.some((tab) => tab.kind === "main")) setTabs(ctx, [...state.tabs, MAIN]);
  if (state.view.kind === "main") store.emit("view");
  else open(ctx, MAIN);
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
    closeTab: (view: View): void => {
      const covered = view.kind === "jobs" && sameView(state.view, view) ? state.jobsReturnTo : undefined;
      const back = covered !== undefined && (covered.kind === "main" || state.tabs.some((tab) => sameView(tab, covered))) ? covered : undefined;
      const shown = state.tabs.some((tab) => sameView(tab, state.view)) ? state.view : undefined;
      const next = back === undefined
        ? closeTabIn(state.tabs, shown, view)
        : { tabs: state.tabs.filter((tab) => !sameView(tab, view)), active: back };
      if (next.tabs === state.tabs) return;
      if (view.kind === "jobs") state.jobsReturnTo = undefined;
      // The shown view moves first, so nothing is ever drawn showing a tab that is already gone.
      setTabs(ctx, next.tabs, false);
      if (!sameView(next.active ?? MAIN, state.view)) open(ctx, next.active ?? MAIN);
      // Closing the linked Main tab while Main is the open view leaves Main in its sidebar and the centre empty.
      else store.emit("view");
      store.emit("tabs");
    },
    openMainTab: () => openMainTab(ctx),
    /** Widens Main's sidebar (넓게) or puts it back (기본). Not kept between visits. */
    setMainWide: (wide: boolean): void => {
      if (wide) setFrame(ctx, "mainHidden", MAIN_HIDDEN_KEY, false);
      setWide(ctx, wide);
    },
    /** What the left sidebar lists: the Inbox's bands or every Ticket. Kept between visits. */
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
