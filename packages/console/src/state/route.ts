// The URL names what is open, never where a shell places it: `#/main`, `#/all`, `#/jobs`, `#/new`, `#/ticket/<id>`,
// `#/report/<ticket id>/<seq>`, `#/document/<ticket id>/<encoded path>`. Both shells map the same fragment to their own placement, so a link copied on the phone
// opens the same thing on the laptop. A fragment needs no server change: the server answers `/` with the page whatever
// follows the `#`.
import { ALL, JOBS, MAIN, NEW, sameView } from "./store.ts";
import type { View } from "./types.ts";

/** The fragment for a view. */
export function formatRoute(view: View): string {
  if (view.kind === "document") return `#/document/${encodeURIComponent(view.ticketId)}/${encodeURIComponent(view.path)}`;
  if (view.kind === "ticket") return `#/ticket/${encodeURIComponent(view.id)}`;
  if (view.kind === "report") return `#/report/${encodeURIComponent(view.ticketId)}/${view.seq}`;
  return view.kind === "all" ? "#/all" : view.kind === "jobs" ? "#/jobs" : view.kind === "new" ? "#/new" : "#/main";
}

/** The view a fragment names, or `undefined` when it names none (empty or malformed): the caller picks the default. */
export function parseRoute(hash: string | undefined): View | undefined {
  const path = (hash ?? "").replace(/^#/, "");
  if (path === "/main") return MAIN;
  if (path === "/all") return ALL;
  if (path === "/jobs") return JOBS;
  if (path === "/new") return NEW;
  const document = /^\/document\/([^/]+)\/([^/]+)$/.exec(path);
  if (document !== null) {
    try {
      return { kind: "document", ticketId: decodeURIComponent(document[1] ?? ""), path: decodeURIComponent(document[2] ?? "") };
    } catch {
      return undefined;
    }
  }
  const report = /^\/report\/([^/]+)\/(\d+)$/.exec(path);
  const ticket = /^\/ticket\/([^/]+)$/.exec(path);
  const encoded = report?.[1] ?? ticket?.[1];
  if (encoded === undefined) return undefined;
  try {
    const id = decodeURIComponent(encoded);
    if (id === "") return undefined;
    return report === null ? { kind: "ticket", id } : { kind: "report", ticketId: id, seq: Number(report[2]) };
  } catch {
    return undefined;
  }
}

/** What `hashFollower` reads and writes: the page's URL, the open view, and the two actions that resolve and open one. */
interface HashFollower {
  readonly hash: () => string;
  readonly resolve: (view: View) => Promise<View>;
  readonly shown: () => View | undefined;
  readonly open: (view: View) => void;
  readonly write: () => void;
}

/**
 * The handler of a hash change: opens the view the URL now names. Resolving a Ticket outside the list asks the host and
 * can end after the person has moved on, so a late answer is dropped when a newer change began since, or when the URL
 * is no longer the fragment it asked about (the person opened something in the page). Comparing the fragment alone
 * is not enough: going to All and back to the same Ticket leaves the URL as it was, and the first answer would still pass.
 */
export function hashFollower(follower: HashFollower): () => Promise<void> {
  let latest = 0;
  return async () => {
    const mine = ++latest;
    const hash = follower.hash();
    const view = await follower.resolve(parseRoute(hash) ?? MAIN);
    if (mine !== latest || follower.hash() !== hash) return;
    if (!sameView(view, follower.shown())) follower.open(view);
    follower.write();
  };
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
