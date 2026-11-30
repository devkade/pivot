// What a fresh open shows, as a plain value: the view the URL names, or, when it names none, Main enlarged over the
// body (the owner's choice on 2026-12-01). Only the desktop shell draws an enlarged Main; the phone ignores it.

import { MAIN } from "./store.js";

/**
 * The phone's first screen when the URL names no view: "main" shows Main, "list" shows the list of conversations over
 * it (the place the Inbox takes once it exists). Decision D10 (#144) chooses between the Inbox and Main; until it does,
 * the phone keeps what it showed before: Main.
 */
export const PHONE_FIRST = "main";

/** `routed`: the view the URL names, already resolved, or `undefined` for an empty or malformed fragment. */
export function firstScreen(routed, phoneFirst = PHONE_FIRST) {
  if (routed !== undefined) return { view: routed, mainWide: false, phoneList: false };
  return { view: MAIN, mainWide: true, phoneList: phoneFirst === "list" };
}
