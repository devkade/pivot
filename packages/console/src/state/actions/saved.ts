// What a person chose is kept in storage under these keys, and read back for the next visit's first state.

import { readLeftLayout } from "../left-layout.ts";
import { parseRoute } from "../route.ts";
import type { SavedChoices } from "../store.ts";
import { viewKey } from "../store.ts";
import { withTab } from "../tabs.ts";
import type { View } from "../types.ts";

export const THEME_KEY = "pivot.theme";
export const FINISHED_OPEN_KEY = "pivot.sidebar.finishedOpen";
export const INBOX_GROUPS_COLLAPSED_KEY = "pivot.inbox.groupsCollapsed";
export const HANDLED_OPEN_KEY = "pivot.inbox.handledOpen";
export const TABS_KEY = "pivot.tabs";
export const MAIN_HIDDEN_KEY = "pivot.main.hidden";
export const LEFT_LAYOUT_KEY = "pivot.left.layout";
export const LEFT_VIEW_KEY = "pivot.left.view";
export const RIGHT_VIEW_KEY = "pivot.right.view";
export const SIDEBAR_HIDDEN_KEY = "pivot.sidebar.hidden";
export const SIDEBAR_WIDTH_KEY = "pivot.sidebar.width";
export const MAIN_WIDTH_KEY = "pivot.main.width";
export const draftKey = (view: View): string => `pivot.draft.${viewKey(view)}`;

/** A saved pane width, or `undefined` for a missing or unreadable one (the pane then opens at its default). */
function readWidth(storage: Pick<Storage, "getItem">, key: string): number | undefined {
  const raw = storage.getItem(key);
  if (raw === null) return undefined;
  const width = Number(raw);
  return Number.isFinite(width) ? width : undefined;
}

// The tabs as the routes that name them; anything stored that names no view is dropped.
function readTabs(raw: string | null): readonly View[] {
  try {
    const routes: unknown = JSON.parse(raw ?? "[]");
    // Each saved route stands alone: one that is not a string or not a route is dropped, not the whole list.
    const views = Array.isArray(routes) ? routes.filter((route): route is string => typeof route === "string").map(parseRoute) : [];
    return views.filter((view): view is View => view !== undefined).reduce<readonly View[]>(withTab, []);
  } catch {
    return [];
  }
}

/** What an earlier visit chose, read from `storage` (a `localStorage`), for `initialState`. */
export function savedChoices(storage: Pick<Storage, "getItem">): SavedChoices {
  const theme = storage.getItem(THEME_KEY);
  return {
    theme: theme === "light" || theme === "dark" ? theme : "system",
    finishedOpen: storage.getItem(FINISHED_OPEN_KEY) === "1",
    handledOpen: storage.getItem(HANDLED_OPEN_KEY) === "1",
    inboxGroupsCollapsed: storage.getItem(INBOX_GROUPS_COLLAPSED_KEY) === "1",
    tabs: readTabs(storage.getItem(TABS_KEY)),
    mainHidden: storage.getItem(MAIN_HIDDEN_KEY) === "1",
    leftLayout: readLeftLayout(storage.getItem(LEFT_LAYOUT_KEY)),
    leftView: storage.getItem(LEFT_VIEW_KEY) === "tickets" ? "tickets" : "inbox",
    rightView: storage.getItem(RIGHT_VIEW_KEY) === "jobs" ? "jobs" : "main",
    sidebarHidden: storage.getItem(SIDEBAR_HIDDEN_KEY) === "1",
    sidebarWidth: readWidth(storage, SIDEBAR_WIDTH_KEY),
    mainWidth: readWidth(storage, MAIN_WIDTH_KEY),
  };
}
