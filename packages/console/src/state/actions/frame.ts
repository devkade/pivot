// What a person does to the frame: open a view, close a tab, show or hide a region, open the panel or the sheet. Each
// writes the store and emits the topic that changed.

import { formatRoute } from "../route.ts";
import { MAIN, sameView, viewKey } from "../store.ts";
import { closeTab as closeTabIn, withTab } from "../tabs.ts";
import type { Theme, View } from "../types.ts";
import { clampWidth, type ResizablePane } from "../widths.ts";
import { announce } from "./connection.ts";
import type { Context } from "./context.ts";
import { FINISHED_OPEN_KEY, INBOX_HIDDEN_KEY, INBOX_WIDTH_KEY, MAIN_HIDDEN_KEY, MAIN_WIDTH_KEY, SIDEBAR_HIDDEN_KEY, SIDEBAR_WIDTH_KEY, TABS_KEY, THEME_KEY } from "./saved.ts";

function setTabs({ state, storage, store }: Context, tabs: readonly View[], emit = true): void {
  if (tabs === state.tabs) return;
  state.tabs = tabs;
  storage.setItem(TABS_KEY, JSON.stringify(tabs.map(formatRoute)));
  if (emit) store.emit("tabs");
}

// One of the desktop frame's on/off choices, kept for the next visit.
function setFrame({ state, storage, store }: Context, field: "listHidden" | "mainHidden" | "sidebarHidden", key: string, on: boolean): void {
  if (state[field] === on) return;
  state[field] = on;
  storage.setItem(key, on ? "1" : "0");
  store.emit("frame");
}

// A frame field not kept between visits (Main enlarged, the phone's list): a fresh open starts without it, and only
// `firstScreen` enlarges Main.
function setUnsaved({ state, store }: Context, field: "mainWide" | "phoneList", on: boolean): void {
  if (state[field] === on) return;
  state[field] = on;
  store.emit("frame");
}

const WIDTH_FIELD = { sidebar: "sidebarWidth", inbox: "inboxWidth", main: "mainWidth" } as const;
const WIDTH_KEY = { sidebar: SIDEBAR_WIDTH_KEY, inbox: INBOX_WIDTH_KEY, main: MAIN_WIDTH_KEY } as const;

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

/** Brings Main's sidebar into sight (the desktop; the phone shows Main by opening it), and leaves the body as it was. */
export function showMain(ctx: Context): void {
  setFrame(ctx, "mainHidden", MAIN_HIDDEN_KEY, false);
  setUnsaved(ctx, "mainWide", false);
}

/**
 * Opens `view`: the one thing both shells show as open, and what the URL names. A Ticket, All or a Report also opens as
 * a body tab (or focuses the tab it has); Main opens in its own sidebar, which opening it shows.
 */
export function open(ctx: Context, view: View): void {
  const { state, store } = ctx;
  // A focus names one Ticket's one Report in Main; opening anything else ends it, so a later visit cannot be scrolled.
  if (state.reportFocus !== undefined && view.kind !== "main") state.reportFocus = undefined;
  // The Report a person could have answered in Main belongs to that visit; another view ends the offer.
  if (view.kind !== "main") state.replyTarget = undefined;
  if (view.kind === "main") setFrame(ctx, "mainHidden", MAIN_HIDDEN_KEY, false);
  // A tab opened from an enlarged Main (a Ticket link, say) has to show: Main goes back to its sidebar.
  else setUnsaved(ctx, "mainWide", false);
  // Opening anything on the phone closes the list over it, so what was opened is what shows.
  setUnsaved(ctx, "phoneList", false);
  // The job tab is a detour: remember what it covers, so closing it returns there rather than to a neighbour.
  if (view.kind === "jobs" && state.view.kind !== "jobs") state.jobsReturnTo = state.view;
  if (sameView(view, state.view)) return;
  state.view = view;
  // The Inbox remembers what it had open, whichever way the view changed; the job list is not the Inbox's.
  if (view.kind !== "main" && view.kind !== "jobs") state.inboxView = view;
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
      const next = back === undefined
        ? closeTabIn(state.tabs, state.view.kind === "main" ? undefined : state.view, view)
        : { tabs: state.tabs.filter((tab) => !sameView(tab, view)), active: back };
      if (next.tabs === state.tabs) return;
      if (view.kind === "jobs") state.jobsReturnTo = undefined;
      // The shown view moves first, so nothing is ever drawn showing a tab that is already gone.
      setTabs(ctx, next.tabs, false);
      if (!sameView(next.active ?? MAIN, state.view)) open(ctx, next.active ?? MAIN);
      store.emit("tabs");
    },
    // Only a person can enlarge Main. It preserves the body's tabs, drafts, and reading positions. Shrinking Main
    // restores its sidebar without changing the open tab.
    setMainWide: (wide: boolean): void => {
      if (wide) setFrame(ctx, "mainHidden", MAIN_HIDDEN_KEY, false);
      setUnsaved(ctx, "mainWide", wide);
    },
    /** Folds the Inbox list to its rail, or unfolds it (the pane's header button, the rail, `]`, the handle's double-click). */
    setListHidden: (hidden: boolean) => setFrame(ctx, "listHidden", INBOX_HIDDEN_KEY, hidden),
    /** The mounted shell reports what it actually shows of the Inbox list, so the palette's label matches the pane. */
    setInboxListShown: (shown: boolean): void => {
      if (state.inboxListShown === shown) return;
      state.inboxListShown = shown;
      store.emit("inbox-shown");
    },
    /**
     * Folds or unfolds the Inbox list through the mounted shell: a wide desktop saves its rail, a narrow one toggles
     * its overlay, and the phone the list over the conversation. The palette's row runs this, not `setListHidden`.
     */
    toggleInboxList: (): void => {
      store.emit("inbox-list");
    },
    /**
     * The Inbox workspace, from any entry point: Main goes back to its column, the Ticket it had open comes back, and
     * the shell opens its narrow overlay. Emits `inbox` every time, even when nothing else changed, so `]`, the
     * header, the rail, the sidebar and the palette all end in the same place.
     */
    openInbox: (): void => {
      if (state.mainWide) setUnsaved(ctx, "mainWide", false);
      if (state.view.kind === "main") {
        // The remembered view only counts while its tab is still open: a Ticket the person closed stays closed.
        const remembered = state.inboxView;
        const back = remembered !== undefined && state.tabs.some((tab) => viewKey(tab) === viewKey(remembered)) ? remembered : state.tabs.at(-1);
        if (back !== undefined) open(ctx, back);
      }
      store.emit("inbox");
    },
    /** Hides or shows Main's sidebar (the title bar's toggle, Alt+M). Its draft and reading position stay as they were. */
    setMainHidden(hidden: boolean) {
      if (hidden) setUnsaved(ctx, "mainWide", false);
      setFrame(ctx, "mainHidden", MAIN_HIDDEN_KEY, hidden);
    },
    /** The phone: lays the list of conversations over the open one, or takes it away (the top bar's list button). */
    setPhoneList: (shown: boolean) => setUnsaved(ctx, "phoneList", shown),
    setSidebarHidden: (hidden: boolean) => setFrame(ctx, "sidebarHidden", SIDEBAR_HIDDEN_KEY, hidden),
    /** Sets a column's width from its boundary: a drag, the arrow keys, or the default a double-click restores. */
    setPaneWidth: (pane: ResizablePane, width: number) => setPaneWidth(ctx, pane, width),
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
