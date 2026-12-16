// What a person chose is kept in storage under these keys, and read back for the next visit's first state.

import { readLeftLayout } from "../left-layout.ts";
import { parseTabLayout, serializeTabLayout, TAB_LAYOUT_KEY } from "../tab-layout.ts";
import { type SavedChoices, type State, viewKey } from "../store.ts";
import type { View } from "../types.ts";

export const THEME_KEY = "pivot.theme";
export const FINISHED_OPEN_KEY = "pivot.sidebar.finishedOpen";
export const INBOX_GROUPS_COLLAPSED_KEY = "pivot.inbox.groupsCollapsed";
/** The storage key holding Main question ids opened from the Inbox. */
export const INBOX_MAIN_SEEN_KEY = "pivot.inbox.mainSeen";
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

type DraftStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

/** A full tab store must not roll the field back on remount. Keep failed writes until the next edit or send. */
export function draftStorage(storage: DraftStorage, unsaved: State["unsavedDrafts"]): DraftStorage {
  function write(key: string, text: string | null): void {
    try {
      if (text === null) storage.removeItem(key);
      else storage.setItem(key, text);
      unsaved.delete(key);
    } catch {
      unsaved.set(key, text);
    }
  }
  return {
    getItem: (key) => unsaved.has(key) ? unsaved.get(key) ?? null : storage.getItem(key),
    setItem: write,
    removeItem: (key) => write(key, null),
  };
}

/** History structured-clones these maps for this entry alone. Draft text stays in sessionStorage. */
export function resumeSnapshot(state: State, hash: string) {
  return {
    version: 1, hash, layout: serializeTabLayout(state.layout),
    caret: state.caret, scroll: state.scroll, targets: state.targets,
    answerTargets: state.answerTargets, answerChoices: state.answerChoices,
    updateOpen: state.updateOpen, drawer: state.drawer, leftView: state.leftView, sidebarHidden: state.sidebarHidden,
  };
}

type Resume = ReturnType<typeof resumeSnapshot>;

/** Ignore an older page's incompatible snapshot or one for another URL. */
export function readResume(entry: unknown, hash: string): Resume | undefined {
  if (!entry || typeof entry !== "object" || !("resume" in entry)) return;
  const saved = entry.resume as Partial<Resume> | undefined;
  if (saved?.version !== 1 || saved.hash !== hash || typeof saved.layout !== "string") return;
  if (!(saved.caret instanceof Map && saved.scroll instanceof Map && saved.targets instanceof Map &&
    saved.answerTargets instanceof Map && saved.answerChoices instanceof Map)) return;
  if (saved.drawer !== undefined && saved.drawer !== "left" && saved.drawer !== "right") return;
  if (saved.leftView !== "tickets" && saved.leftView !== "inbox") return;
  if (typeof saved.sidebarHidden !== "boolean" || typeof saved.updateOpen !== "boolean") return;
  return saved as Resume;
}

/** A saved pane width, or `undefined` for a missing or unreadable one (the pane then opens at its default). */
function readWidth(storage: Pick<Storage, "getItem">, key: string): number | undefined {
  const raw = storage.getItem(key);
  if (raw === null) return undefined;
  const width = Number(raw);
  return Number.isFinite(width) ? width : undefined;
}

/** Main question ids opened from the Inbox; unreadable storage reads as none read, as a fresh list would. */
function readMainSeen(storage: Pick<Storage, "getItem">): readonly string[] | undefined {
  const raw = storage.getItem(INBOX_MAIN_SEEN_KEY);
  if (raw === null) return undefined;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return undefined;
    return parsed.filter((id): id is string => typeof id === "string").slice(-200);
  } catch {
    return undefined;
  }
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
  const shared = parseTabLayout(stored, location ?? {});
  if (!location?.resume) return shared;
  const own = parseTabLayout({ [TAB_LAYOUT_KEY]: location.resume.layout }, location);
  return own.source === "saved" ? { ...shared, layout: own.layout } : shared;
}

/** The page's own place, as the layout reader needs it: the URL's fragment and whether it was emptied on purpose. */
export interface SavedLocation {
  readonly resume?: Resume;
  readonly hash?: string;
  readonly emptyWorkspace?: boolean;
}

/** What an earlier visit chose, read from `storage` (a `localStorage`), for `initialState`. */
export function savedChoices(storage: Pick<Storage, "getItem">, location?: SavedLocation): SavedChoices {
  const theme = storage.getItem(THEME_KEY);
  const parsed = readLayout(storage, location);
  const mainSeen = readMainSeen(storage);
  return {
    theme: theme === "light" || theme === "dark" ? theme : "system",
    finishedOpen: storage.getItem(FINISHED_OPEN_KEY) === "1",
    handledOpen: storage.getItem(HANDLED_OPEN_KEY) === "1",
    inboxGroupsCollapsed: storage.getItem(INBOX_GROUPS_COLLAPSED_KEY) === "1",
    ...(mainSeen === undefined ? {} : { inboxMainSeen: mainSeen }),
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
