// Compatibility exports for composer and sheet callers; the registry owns every key and label.
import { matchesShortcut } from "../state/shortcuts.ts";
import type { KeyEvent } from "../state/shortcuts.ts";
export { modKey } from "../state/shortcuts.ts";
export const isSheetKey = (event: KeyEvent): boolean => matchesShortcut("sheet", event);
export const isCloseTabKey = (event: KeyEvent): boolean => matchesShortcut("close-tab", event);
/** Only plain Enter sends. Modified Enter belongs to the editor, not an implicit send alias. */
export const isSendKey = (event: KeyEvent): boolean => matchesShortcut("send", event);
/** Option/Alt+Enter sends this one message the other way than the setting (`input.mode`), as pi's Alt+Enter follows up. */
export const isOtherModeSendKey = (event: KeyEvent): boolean => matchesShortcut("send-other", event);
export { filterShortcuts } from "../state/shortcuts.ts";
