// The dialog Tab trap the palette and the Workspace dialog share: the page behind the dialog is inert, so Tab wraps
// between its first and last visible controls instead of leaving it.

import { matchesShortcut, type KeyEvent } from "../state/shortcuts.ts";

/** What the trap reads from a keyboard event: React's KeyboardEvent satisfies it, and so does a plain object in a test. */
export interface TabEvent extends KeyEvent {
  readonly nativeEvent?: KeyEvent;
  readonly key: string;
  readonly shiftKey: boolean;
  preventDefault: () => void;
}

/** Keeps Tab inside `container`: a forward Tab on the last control goes to the first, a back Tab on the first to the last. */
export function trapTab(event: TabEvent, container: HTMLElement | null): void {
  if (!matchesShortcut("overlay-focus", event.nativeEvent ?? event)) return;
  const nodes = [...(container?.querySelectorAll<HTMLElement>("input, button:not([disabled]), [href]") ?? [])].filter((node) => node.offsetParent !== null);
  if (nodes.length === 0) return;
  const index = nodes.indexOf(document.activeElement as HTMLElement);
  const next = event.shiftKey ? (index <= 0 ? nodes.length - 1 : index - 1) : index === nodes.length - 1 || index === -1 ? 0 : index + 1;
  event.preventDefault();
  nodes[next]?.focus();
}
