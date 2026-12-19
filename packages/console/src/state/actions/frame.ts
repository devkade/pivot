// What a person does to the frame: open a view in an area, close a tab, move one, fold the right area, open the panel or
// the sheet. Each writes the store and emits the topic that changed. The two tab areas are one model (state/tab-areas.ts),
// and the state's `view` is only ever its projection: `applyLayout` is the one writer.

import { AREAS, type AreaId, areaView, areaTransition, layoutView, ownerOf, type TabLayout } from "../tab-areas.ts";
import { saveTabLayout } from "../tab-layout.ts";
import { type LeftLayout, leftLayout } from "../left-layout.ts";
import { type Drawer, JOBS, type LeftView, MAIN, NEW, sameView, viewKey } from "../store.ts";
import { stepTab } from "../tabs.ts";
import type { Tab, Theme, View } from "../types.ts";
import { clampWidth, PANE_DEFAULT, type ResizablePane } from "../widths.ts";
import { announce } from "./connection.ts";
import { refreshTickets } from "./lists.ts";
import { isOrdinaryProgress } from "./selectors.ts";
import type { Context } from "./context.ts";
import { FINISHED_OPEN_KEY, HANDLED_OPEN_KEY, INBOX_GROUPS_COLLAPSED_KEY, LEFT_LAYOUT_KEY, LEFT_VIEW_KEY, SIDEBAR_HIDDEN_KEY, SIDEBAR_WIDTH_KEY, THEME_KEY } from "./saved.ts";

/** How the page says one area: the tab bar, its panel and the palette name it with this. */
const AREA_LABEL: Readonly<Record<AreaId, string>> = { center: "가운데", right: "오른쪽" };
export const areaLabel = (area: AreaId): string => AREA_LABEL[area];

/**
 * Writes the layout and everything that follows from it: the page's open view (the focused area's shown tab, else the
 * other area's), the saved layout, and the topics a shell draws from. The only writer of `state.view`, so no second
 * selection can disagree with the areas.
 */
export function applyLayout(ctx: Context, next: TabLayout): void {
  const { state, store } = ctx;
  if (next === state.layout) return;
  const before = viewKey(state.view);
  const settled = answeredReportsLeft(ctx, next, layoutView(next) ?? state.view);
  state.layout = settled;
  const view = layoutView(settled) ?? state.view;
  state.view = view;
  saveLayout(ctx);
  if (viewKey(view) !== before) store.emit("view");
  store.emit("tabs");
}

/** Keeps the layout for the next visit: one key, with the damaged originals backed up before it is replaced. */
function saveLayout(ctx: Context): void {
  const { state, storage } = ctx;
  const written = saveTabLayout(storage, {
    layout: state.layout,
    source: "saved",
    writable: state.layoutWritable,
    recovery: state.layoutRecovery,
    warnings: state.layoutWarnings,
  });
  if (written.saved) {
    if (Object.keys(state.layoutRecovery).length > 0) state.layoutRecovery = {};
    return;
  }
  // Said once, and only once a person has done something: a page that cannot keep its layout says so.
  if (state.status !== "" || written.warning === undefined) return;
  announce(ctx, written.warning);
}

/**
 * Runs one command over the two areas. A right area left with no tabs folds itself away, and its empty opening with it; a
 * hand-opened empty right area otherwise stays until it is folded or a tab opens in it.
 */
function transition(ctx: Context, action: Parameters<typeof areaTransition>[1]): void {
  applyLayout(ctx, areaTransition(ctx.state.layout, action));
}

/**
 * A Report whose follow-up request reached Main keeps the page where it is, so another instruction can follow from the
 * same tab; it closes when the person opens another tab or Report. A request that landed after they had already moved
 * on closes the tab they left at once, and the view they opened stays: nothing is brought forward here.
 */
export function holdAnsweredReport(ctx: Context, view: View & { kind: "report" }): void {
  const { state } = ctx;
  const key = viewKey(view);
  const area = AREAS.find((each) => state.layout.areas[each].tabs.some((tab) => viewKey(tab) === key));
  if (area === undefined) return;
  // A pinned tab is the person's own choice, and the guard that keeps it is in `areaTransition`. A send that lands after
  // they left is closed by hand below, so it must not be the one path that closes a tab the guard would refuse.
  if (state.layout.areas[area].tabs.find((tab) => viewKey(tab) === key)?.pinned === true) return;
  // The page shows it, or its own area does, so the person can still see the Report: its tab waits for them.
  if (sameView(state.view, view) || state.layout.areas[area].activeKey === key) {
    state.closeOnLeave.add(key);
    return;
  }
  closeTab(ctx, view, true);
}

/**
 * Closes the Report tabs a person has left: one still shown stays where it is, and the first layout that shows another
 * view takes it away with its mark. A pinned tab is the person's own choice and stays; one closed already is only
 * forgotten. 확인함 closes its Report through `closeTab` as before, and this only forgets the mark that tab carried.
 */
function answeredReportsLeft({ state }: Context, layout: TabLayout, shown: View | undefined): TabLayout {
  if (state.closeOnLeave.size === 0) return layout;
  const shownKey = shown === undefined ? undefined : viewKey(shown);
  let next = layout;
  for (const key of [...state.closeOnLeave]) {
    const area = AREAS.find((each) => next.areas[each].tabs.some((tab) => viewKey(tab) === key));
    if (area === undefined) {
      state.closeOnLeave.delete(key);
      continue;
    }
    // The tab it lives in still shows it, so this layout change is no departure: a pane's width, a re-render, or another
    // area's tab. A folded right area displays nothing, so a Report left in it is left.
    const own = next.areas[area];
    if (key === shownKey || (own.activeKey === key && !(area === "right" && next.rightCollapsed))) continue;
    if (own.tabs.find((tab) => viewKey(tab) === key)?.pinned === true) continue;
    state.closeOnLeave.delete(key);
    next = areaTransition(next, { type: "close", key, explicit: true });
  }
  return next;
}

/** Moving to Main or a new ordinary progress document retires only progress tabs already read, in both areas. */
export function replaceReadProgressTabs(ctx: Context, view: View): void {
  if (view.kind !== "main" && !isOrdinaryProgress(ctx.state, view)) return;
  const { state } = ctx;
  const read = (tab: Tab & { kind: "report" }): boolean => {
    const mark = state.inbox.marks[tab.ticketId];
    return state.readProgressTabs.has(viewKey(tab)) || mark?.seen?.seq === tab.seq || mark?.handled?.seq === tab.seq;
  };
  const retired = (["center", "right"] as const).flatMap((area) => state.layout.areas[area].tabs.filter((tab) => !tab.pinned && !sameView(tab, view) && tab.kind === "report" && isOrdinaryProgress(state, tab) && read(tab)));
  if (retired.length === 0) return;
  let next = state.layout;
  for (const tab of retired) next = areaTransition(next, { type: "close", key: viewKey(tab), explicit: true });
  applyLayout(ctx, next);
}

// The left sidebar's fold, kept for the next visit.
function setFrame({ state, storage, store }: Context, on: boolean): void {
  if (state.sidebarHidden === on) return;
  state.sidebarHidden = on;
  storage.setItem(SIDEBAR_HIDDEN_KEY, on ? "1" : "0");
  store.emit("frame");
}

// The phone's drawer: not kept, and opening anything closes it.
function setDrawer(ctx: Context, drawer: Drawer): void {
  const { state, store } = ctx;
  if (state.drawer === drawer) return;
  state.drawer = drawer;
  // The right drawer on Main is Main in sight: what came while it was shut has been looked at. The same drawer on
  // another tab shows no conversation, so Main's answers are still unread.
  if ((drawer === "right" && areaView(state.layout, "right")?.kind === "main") || (drawer === undefined && areaView(state.layout, "center")?.kind === "main")) clearMainUnread(ctx);
  store.emit("frame");
}

/** Main is in sight now: the answers that waited are read, so Main's entries stop counting them. Their words stay in the
 * live region, where a screen reader has already heard them. */
export function clearMainUnread({ state, store }: Context): void {
  if (state.mainUnread === 0) return;
  state.mainUnread = 0;
  store.emit("main-news");
}

// How wide an adjustable column is: kept between the pane's bounds (widths.ts) and saved, so the next visit opens the way
// this one was left. The right area's width lives in the layout; the sidebar's is its own choice.
function setPaneWidth(ctx: Context, pane: ResizablePane, width: number): void {
  const next = clampWidth(pane, width);
  if (pane === "sidebar") {
    if (ctx.state.sidebarWidth === next) return;
    ctx.state.sidebarWidth = next;
    ctx.storage.setItem(SIDEBAR_WIDTH_KEY, String(next));
    ctx.store.emit("frame");
    return;
  }
  if (ctx.state.layout.rightWidth === next) return;
  applyLayout(ctx, { ...ctx.state.layout, rightWidth: next });
  ctx.store.emit("frame");
}

/** Puts a column back the way a first visit has it: the sidebar at its default width, the right area on the body's own. */
function resetPaneWidth(ctx: Context, pane: ResizablePane): void {
  if (pane === "sidebar") {
    setPaneWidth(ctx, pane, PANE_DEFAULT.sidebar);
    return;
  }
  if (ctx.state.layout.rightWidth === undefined) return;
  applyLayout(ctx, { ...ctx.state.layout, rightWidth: undefined });
  ctx.store.emit("frame");
}

/**
 * Opens `view`: the one thing both shells show as open, and what the URL names. A view already open anywhere is shown
 * where it is — one tab never has two homes. A new one opens in `area` when the caller names one (the left sidebar's
 * Inbox and Tickets name the centre), else in the focused area. Opening a view says which one, by key, so the phone can
 * lay the drawer that view lives in over the centre — where the centre cannot show it.
 */
export function open(ctx: Context, view: View, area?: AreaId): void {
  const { state, store } = ctx;
  const key = viewKey(view);
  const shown = layoutView(state.layout);
  const alreadyShown = area === undefined && shown !== undefined && viewKey(shown) === key && state.layout.areas[state.layout.focusedArea].activeKey === key;
  // A focus names one Ticket's one Report or one Main question in Main; opening anything else ends it, so a later
  // visit cannot be scrolled. It does not keep a stale scroll after a view change.
  if (view.kind !== "main") {
    state.reportFocus = undefined;
    state.mainQuestionFocus = undefined;
  }
  // The Report a person could have answered in Main belongs to that visit; another view ends the offer.
  if (view.kind !== "main") state.replyTarget = undefined;
  // Opening anything on the phone closes the drawer over it, so what was opened is what shows.
  setDrawer(ctx, undefined);
  replaceReadProgressTabs(ctx, view);
  if (!alreadyShown) transition(ctx, { type: "open", view, ...(area === undefined ? {} : { area }) });
  // The Inbox remembers what it had open, whichever way the view changed; the job list and a new tab are not the Inbox's.
  if (view.kind !== "main" && view.kind !== "jobs" && view.kind !== "new") state.inboxView = view;
  // A view opens as it did the first time: its composer sends to its default, with no error left from before.
  state.targets.delete(key);
  state.errors.delete(key);
  const picker = state.openPicker !== undefined;
  state.openPicker = undefined;
  if (view.kind === "main") clearMainUnread(ctx);
  // The view that was opened, by key: Main's own entry points and the palette read `main`, and the phone opens the drawer
  // a view lives in, since one the right area holds shows nowhere over the centre, even when its tab is already selected.
  if (view.kind === "main" || ownerOf(state.layout, key) === "right") store.emit("view", key);
  if (picker) store.emit("picker");
  // The status line never speaks of a view that is no longer in front.
  if (state.status !== "") announce(ctx, "");
}

/**
 * Brings Main forward where it is — Alt+M and every entry point that means Main. Its own area is focused and shown, a
 * folded right area unfolds, and its composer takes focus (the page hears `view:main`). Nothing moves: no area, order or
 * pin changes. A page with Main open nowhere opens it in the centre, its default home.
 */
export function focusMain(ctx: Context): void {
  setDrawer(ctx, undefined);
  replaceReadProgressTabs(ctx, MAIN);
  transition(ctx, { type: "focus-main" });
  clearMainUnread(ctx);
  ctx.store.emit("view", "main");
  if (ctx.state.status !== "") announce(ctx, "");
}

/** Closes `view`'s tab. Closing the shown tab shows its right neighbour, else its left one, else nothing. */
export function closeTab(ctx: Context, view: View, explicit = false): void {
  transition(ctx, { type: "close", key: viewKey(view), explicit });
}

/**
 * Moves `view`'s tab into `area` at `index`; the destination shows it and takes the focus. Within one area it reorders.
 * `index` counts the destination's tabs after the old position is given up, and stays inside the tab's pin group.
 */
export function moveTab(ctx: Context, view: View, area: AreaId, index: number): void {
  transition(ctx, { type: "move", key: viewKey(view), area, index });
}

export function frameActions(ctx: Context) {
  const { state, store } = ctx;
  return {
    /** Opens `view` in `area` (the left sidebar's Inbox and Tickets name the centre), else in the focused area. */
    open: (view: View, area?: AreaId) => open(ctx, view, area),
    /** Where the page now stands in the visits it pushed, as the router reads it from the browser's history. */
    setVisit(at: number, last: number): void {
      if (state.visit.at === at && state.visit.last === last) return;
      state.visit = { at, last };
      store.emit("visit");
    },
    /** Closes `view`'s tab; closing the shown one shows its right neighbour, else its left one, else nothing. */
    closeTab: (view: View) => closeTab(ctx, view),
    closeTabFromButton: (view: View) => closeTab(ctx, view, true),
    toggleTabPin: (view: View) => {
      const area = ownerOf(state.layout, viewKey(view));
      const tab = area === undefined ? undefined : state.layout.areas[area].tabs.find((item) => sameView(item, view));
      if (tab === undefined) return;
      transition(ctx, { type: "pin", key: viewKey(view), pinned: tab.pinned !== true });
    },
    /** Moves a tab to the other area, keeping its pin and its place in that group; the destination shows it. */
    moveTabToOtherArea: (view: View) => {
      const from = ownerOf(state.layout, viewKey(view));
      if (from === undefined) return;
      const to: AreaId = from === "center" ? "right" : "center";
      moveTab(ctx, view, to, state.layout.areas[to].tabs.length);
    },
    moveTab,
    /** Within one area: `step` places along, inside the tab's own pin group. */
    reorderTab: (view: View, step: number) => {
      const area = ownerOf(state.layout, viewKey(view));
      if (area === undefined) return;
      const tabs = state.layout.areas[area].tabs;
      const index = tabs.findIndex((tab) => sameView(tab, view));
      const next = stepTab(tabs, view, step);
      if (index === -1 || next === undefined) return;
      moveTab(ctx, next, area, index);
    },
    /** Alt+M and every "Main" entry point: focus Main where it is, and open it in the centre when it is nowhere. */
    focusMain: () => focusMain(ctx),
    /** What the left sidebar's Main row, the palette and a Report's `Main 대화로` do. */
    openMain: () => focusMain(ctx),
    /** The area a person last worked in: where a new tab opens, and what close, pin and the palette act on. */
    focusArea: (area: AreaId) => transition(ctx, { type: "focus", area }),
    /** Folds the right area away, or opens it; opening it empty says so instead of inventing a tab. */
    setRightCollapsed: (collapsed: boolean) => transition(ctx, { type: "collapse-right", collapsed }),
    /** An area's own `+`. */
    openNewTab: (area: AreaId) => open(ctx, NEW, area),
    /** The job list: a tab like any other, in the centre unless it is open somewhere already. */
    openJobs: () => open(ctx, JOBS, "center"),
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
    /** The mounted shell reports whether Main is in sight: the desktop's right area, the phone's right drawer. */
    setMainShown(shown: boolean): void {
      if (state.mainShown === shown) return;
      state.mainShown = shown;
      // Seeing Main is reading it: what waited there is no longer news.
      if (shown) clearMainUnread(ctx);
      store.emit("main-news");
    },
    /** The phone: lays the left drawer (Inbox and Tickets) or the right one (the right tab area) over the open view. */
    setDrawer: (drawer: Drawer) => setDrawer(ctx, drawer),
    setSidebarHidden: (hidden: boolean) => setFrame(ctx, hidden),
    /** Sets a column's width from its boundary: a drag or the arrow keys. */
    setPaneWidth: (pane: ResizablePane, width: number) => setPaneWidth(ctx, pane, width),
    /** The width a first visit has: the sidebar's default, the right area on the body's own. A double-click or Enter asks for it. */
    resetPaneWidth: (pane: ResizablePane) => resetPaneWidth(ctx, pane),
  };
}

export function uiActions(ctx: Context) {
  const { state, storage, store } = ctx;
  return {
    setQuery(query: string) {
      if (state.query === query) return;
      const starting = state.query.trim() === "" && query.trim() !== "";
      state.query = query;
      store.emit("query");
      if (starting && (state.finished.more || state.ticketsRead.failed || state.ticketsRead.readAt === undefined)) void refreshTickets(ctx);
    },
    setPage(page: "settings" | "usage" | undefined) {
      if (state.page === page) return;
      state.page = page;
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
