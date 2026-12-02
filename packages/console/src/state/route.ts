// The URL names what is open, never where a shell places it: `#/main`, `#/all`, `#/ticket/<id>`. Both shells map the
// same fragment to their own placement, so a link copied on the phone opens the same thing on the laptop. A fragment
// needs no server change: the server answers `/` with the page whatever follows the `#`.

import { ALL, MAIN } from "./store.ts";
import type { View } from "./types.ts";

/** The fragment for a view. */
export function formatRoute(view: View): string {
  if (view.kind === "ticket") return `#/ticket/${encodeURIComponent(view.id)}`;
  return view.kind === "all" ? "#/all" : "#/main";
}

/** The view a fragment names, or `undefined` when it names none (empty or malformed): the caller picks the default. */
export function parseRoute(hash: string | undefined): View | undefined {
  const path = (hash ?? "").replace(/^#/, "");
  if (path === "/main") return MAIN;
  if (path === "/all") return ALL;
  const ticket = /^\/ticket\/([^/]+)$/.exec(path);
  if (ticket === null) return undefined;
  try {
    const id = decodeURIComponent(ticket[1] ?? "");
    return id === "" ? undefined : { kind: "ticket", id };
  } catch {
    return undefined;
  }
}

// A tab or a history list shows only the start of a title; a long Ticket title is cut, whole characters only.
const TITLE_MAX = 60;

/**
 * The document title: the open view's name first, so tabs and the history list tell views apart (#146), then the
 * instance, so a dev page is never mistaken for prod. Before the instance is known, "Pivot" stands in.
 */
export function pageTitle(name: string, instance?: string): string {
  const chars = [...name];
  const shown = chars.length > TITLE_MAX ? `${chars.slice(0, TITLE_MAX - 1).join("")}\u2026` : name;
  return `${shown} \u00b7 ${instance ?? "Pivot"}`;
}
