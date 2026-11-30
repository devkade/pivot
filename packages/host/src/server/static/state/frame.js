// What a fresh open shows, as a plain value: the view the URL names, or, when it names none, Main enlarged over the
// body (the owner's choice on 2026-12-01). Only the desktop shell draws an enlarged Main; the phone ignores it.

import { MAIN } from "./store.js";

/** `routed`: the view the URL names, already resolved, or `undefined` for an empty or malformed fragment. */
export function firstScreen(routed) {
  return routed === undefined ? { view: MAIN, mainWide: true } : { view: routed, mainWide: false };
}
