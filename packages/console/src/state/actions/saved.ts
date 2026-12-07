// What a person chose is kept in storage under these keys, and read back for the next visit's first state.

import { parseRoute } from "../route.ts";
import type { SavedChoices } from "../store.ts";
import { viewKey } from "../store.ts";
import { withTab } from "../tabs.ts";
import type { View } from "../types.ts";

export const PANEL_OPEN_KEY = "pivot.panel.open";
export const PANEL_TAB_KEY = "pivot.panel.tab";
export const FINISHED_OPEN_KEY = "pivot.sidebar.finishedOpen";
export const TABS_KEY = "pivot.tabs";
export const MAIN_HIDDEN_KEY = "pivot.main.hidden";
export const INBOX_HIDDEN_KEY = "pivot.inbox.hidden";
export const INBOX_READ_KEY = "pivot.inbox.read";
export const SIDEBAR_HIDDEN_KEY = "pivot.sidebar.hidden";
export const SIDEBAR_SIDE_KEY = "pivot.sidebar.side";
export const SIDEBAR_WIDTH_KEY = "pivot.sidebar.width";
export const INBOX_WIDTH_KEY = "pivot.inbox.width";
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

// The newest Report of each Ticket the person has read: ticketId → receivedAt. One record that a Report newer than
// it is unread; malformed entries are dropped, not the whole record.
function readInboxRead(raw: string | null): Readonly<Record<string, number>> {
  try {
    const parsed: unknown = JSON.parse(raw ?? "{}");
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    return Object.fromEntries(Object.entries(parsed).filter((entry): entry is [string, number] => entry[0] !== "" && typeof entry[1] === "number" && Number.isFinite(entry[1]) && entry[1] > 0));
  } catch {
    return {};
  }
}

/** What an earlier visit chose, read from `storage` (a `localStorage`), for `initialState`. */
export function savedChoices(storage: Pick<Storage, "getItem">): SavedChoices {
  return {
    panelOpen: storage.getItem(PANEL_OPEN_KEY) === "1",
    panelTab: storage.getItem(PANEL_TAB_KEY) ?? undefined,
    finishedOpen: storage.getItem(FINISHED_OPEN_KEY) === "1",
    tabs: readTabs(storage.getItem(TABS_KEY)),
    mainHidden: storage.getItem(MAIN_HIDDEN_KEY) === "1",
    listHidden: storage.getItem(INBOX_HIDDEN_KEY) === "1",
    inboxRead: readInboxRead(storage.getItem(INBOX_READ_KEY)),
    sidebarHidden: storage.getItem(SIDEBAR_HIDDEN_KEY) === "1",
    sidebarSide: storage.getItem(SIDEBAR_SIDE_KEY) ?? undefined,
    sidebarWidth: readWidth(storage, SIDEBAR_WIDTH_KEY),
    inboxWidth: readWidth(storage, INBOX_WIDTH_KEY),
    mainWidth: readWidth(storage, MAIN_WIDTH_KEY),
  };
}
