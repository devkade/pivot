// One tab area's tabs as plain values: which view an arrow key lands on. The order, the pins and the neighbour a close
// lands on belong to the two-area model (state/tab-areas.ts); this is the one reading of a strip the tab bar shares.

import { sameView } from "./views.ts";
import type { View } from "./types.ts";

/** The tab `step` places from `view` (ArrowRight: 1, ArrowLeft: -1), wrapping at either end. */
export function stepTab(tabs: readonly View[], view: View, step: number): View | undefined {
  if (tabs.length === 0) return undefined;
  const at = tabs.findIndex((tab) => sameView(tab, view));
  return tabs[(((at === -1 ? 0 : at + step) % tabs.length) + tabs.length) % tabs.length];
}
