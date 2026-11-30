// The URL names what is open, never where a shell places it: `#/main`, `#/all`, `#/ticket/<id>`. Both shells map the
// same fragment to their own placement, so a link copied on the phone opens the same thing on the laptop. A fragment
// needs no server change: the server answers `/` with the page whatever follows the `#`.

import { ALL, MAIN } from "./store.js";

/** The fragment for a view. */
export function formatRoute(view) {
  if (view.kind === "ticket") return `#/ticket/${encodeURIComponent(view.id)}`;
  return view.kind === "all" ? "#/all" : "#/main";
}

/** The view a fragment names, or `undefined` when it names none (empty or malformed): the caller picks the default. */
export function parseRoute(hash) {
  const path = (hash ?? "").replace(/^#/, "");
  if (path === "/main") return MAIN;
  if (path === "/all") return ALL;
  const ticket = /^\/ticket\/([^/]+)$/.exec(path);
  if (ticket === null) return undefined;
  try {
    const id = decodeURIComponent(ticket[1]);
    return id === "" ? undefined : { kind: "ticket", id };
  } catch {
    return undefined;
  }
}
