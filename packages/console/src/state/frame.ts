// What a fresh open shows, as a plain value: the view the URL names, or, when it names none, Main enlarged over the
// body (the owner's choice on 2026-12-01). Only the desktop shell draws an enlarged Main; the phone shows Main full
// screen, its first screen by decision D10 (#144).

import { MAIN } from "./store.ts";
import type { View } from "./types.ts";

/** `routed`: the view the URL names, already resolved, or `undefined` for an empty or malformed fragment. */
export function firstScreen(routed: View | undefined): { view: View; mainWide: boolean } {
  if (routed !== undefined) return { view: routed, mainWide: false };
  return { view: MAIN, mainWide: true };
}
