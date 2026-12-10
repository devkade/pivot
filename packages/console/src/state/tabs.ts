// The desktop body's tabs as plain values: which views are open as tabs, in what order, and which one a close or an
// arrow key lands on. No DOM; the desktop shell draws what these return. Opening Main opens no tab: it lives in its own
// sidebar, and only `openMainTab` adds its linked centre tab. The job list and a new tab are tabs like any other.

import { sameView } from "./store.ts";
import type { Tab, View } from "./types.ts";

/** `tabs` with `view` open: unchanged when it already has a tab (opening it again focuses that tab) or is Main, else appended. */
export function withTab(tabs: readonly Tab[], view: View): readonly Tab[] {
  if (view.kind === "main" || tabs.some((tab) => sameView(tab, view))) return tabs;
  return [...tabs, view];
}

/**
 * Closes `view`'s tab. `active` is the tab shown now (or `undefined`); the answer's `active` is the tab shown after:
 * closing another tab keeps the shown one, closing the shown one shows its right neighbour, else its left one, else
 * nothing.
 */
export function closeTab(tabs: readonly Tab[], active: View | undefined, view: View, explicit = false): { tabs: readonly Tab[]; active: View | undefined } {
  const at = tabs.findIndex((tab) => sameView(tab, view));
  if (at === -1 || (tabs[at]?.pinned && !explicit)) return { tabs, active };
  const rest = tabs.filter((_, index) => index !== at);
  if (!sameView(view, active)) return { tabs: rest, active };
  return { tabs: rest, active: rest[at] ?? rest[at - 1] };
}

/** Toggles a tab's pin, keeping relative order within each group and every pin before ordinary tabs. */
export function toggleTabPin(tabs: readonly Tab[], view: View): readonly Tab[] {
  if (!tabs.some((tab) => sameView(tab, view))) return tabs;
  const next = tabs.map((tab) => sameView(tab, view) ? { ...tab, pinned: !tab.pinned } : tab);
  return [...next.filter((tab) => tab.pinned), ...next.filter((tab) => !tab.pinned)];
}

/** The tab `step` places from `view` (ArrowRight: 1, ArrowLeft: -1), wrapping at either end. */
export function stepTab(tabs: readonly View[], view: View, step: number): View | undefined {
  if (tabs.length === 0) return undefined;
  const at = tabs.findIndex((tab) => sameView(tab, view));
  return tabs[(((at === -1 ? 0 : at + step) % tabs.length) + tabs.length) % tabs.length];
}
