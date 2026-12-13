// What a person chose is kept in storage under these keys, and read back for the next visit's first state.

import { readLeftLayout } from "../left-layout.ts";
import { parseTabLayout, TAB_LAYOUT_KEY } from "../tab-layout.ts";
import { type SavedChoices, viewKey } from "../store.ts";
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
/** Holds one draft’s long text blocks in clipboard order. */
export const pasteKey = (key: string): string => `pivot.pastes.${key}`;
export const draftKey = (view: View): string => `pivot.draft.${viewKey(view)}`;

/** A saved pane width, or `undefined` for a missing or unreadable one (the pane then opens at its default). */
function readWidth(storage: Pick<Storage, "getItem">, key: string): number | undefined {
  const raw = storage.getItem(key);
  if (raw === null) return undefined;
  const width = Number(raw);
  return Number.isFinite(width) ? width : undefined;
}

/**
 * The two tab areas as they were left. A stored layout is read as it stands; older keys (`pivot.tabs` and Main's
 * sidebar) are migrated once by `parseTabLayout`, and never deleted or written again by this page.
 */
function readLayout(storage: Pick<Storage, "getItem">, location?: SavedLocation): ReturnType<typeof parseTabLayout> {
  const stored = {
    [TAB_LAYOUT_KEY]: storage.getItem(TAB_LAYOUT_KEY),
    [TABS_KEY]: storage.getItem(TABS_KEY),
    [RIGHT_VIEW_KEY]: storage.getItem(RIGHT_VIEW_KEY),
    [MAIN_HIDDEN_KEY]: storage.getItem(MAIN_HIDDEN_KEY),
    [MAIN_WIDTH_KEY]: storage.getItem(MAIN_WIDTH_KEY),
  };
  return parseTabLayout(stored, location ?? {});
}

/** The page's own place, as the layout reader needs it: the URL's fragment and whether it was emptied on purpose. */
export interface SavedLocation {
  readonly hash?: string;
  readonly emptyWorkspace?: boolean;
}

/** What an earlier visit chose, read from `storage` (a `localStorage`), for `initialState`. */
export function savedChoices(storage: Pick<Storage, "getItem">, location?: SavedLocation): SavedChoices {
  const theme = storage.getItem(THEME_KEY);
  const parsed = readLayout(storage, location);
  return {
    theme: theme === "light" || theme === "dark" ? theme : "system",
    finishedOpen: storage.getItem(FINISHED_OPEN_KEY) === "1",
    handledOpen: storage.getItem(HANDLED_OPEN_KEY) === "1",
    inboxGroupsCollapsed: storage.getItem(INBOX_GROUPS_COLLAPSED_KEY) === "1",
    layout: parsed.layout,
    layoutWritable: parsed.writable,
    layoutRecovery: parsed.recovery,
    layoutWarnings: parsed.warnings,
    leftLayout: readLeftLayout(storage.getItem(LEFT_LAYOUT_KEY)),
    leftView: storage.getItem(LEFT_VIEW_KEY) === "tickets" ? "tickets" : "inbox",
    sidebarHidden: storage.getItem(SIDEBAR_HIDDEN_KEY) === "1",
    sidebarWidth: readWidth(storage, SIDEBAR_WIDTH_KEY),
  };
}
