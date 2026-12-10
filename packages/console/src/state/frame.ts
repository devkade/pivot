// What a fresh open shows, as a plain value: the view the URL names, or, when it names none, Main (v29p): in its own
// sidebar on the desktop beside a new tab, in its drawer on the phone.

import { MAIN } from "./store.ts";
import type { View } from "./types.ts";

/** `routed`: the view the URL names, already resolved, or `undefined` for an empty or malformed fragment. */
export function firstScreen(routed: View | undefined): View {
  return routed ?? MAIN;
}
