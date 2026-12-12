// What a view is called: the four standalone views and the key every view is stored and compared under. It sits apart
// from the store so the tab-area model can name views without loading the page's state (and without a cycle).

import type { View } from "./types.ts";

/** The views a person can open, and the one key each is stored under. */
export const MAIN: View = Object.freeze({ kind: "main" });
export const ALL: View = Object.freeze({ kind: "all" });
export const JOBS: View = Object.freeze({ kind: "jobs" });
export const NEW: View = Object.freeze({ kind: "new" });
export const viewKey = (view: View): string =>
  view.kind === "document" ? `document:${encodeURIComponent(view.ticketId)}:${encodeURIComponent(view.path)}` : view.kind === "ticket" ? `ticket:${view.id}` : view.kind === "report" ? `report:${view.ticketId}:${view.seq}` : view.kind;
/** The view a key names (the inverse of `viewKey`), or `undefined` for anything else. */
export function viewOfKey(key: string | undefined): View | undefined {
  if (key === "main") return MAIN;
  if (key === "all") return ALL;
  if (key === "jobs") return JOBS;
  if (key === "new") return NEW;
  if (typeof key !== "string") return undefined;
  if (key.startsWith("ticket:") && key.length > "ticket:".length) return { kind: "ticket", id: key.slice("ticket:".length) };
  const document = /^document:([^:]+):([^:]+)$/.exec(key);
  if (document !== null) {
    try {
      return { kind: "document", ticketId: decodeURIComponent(document[1] ?? ""), path: decodeURIComponent(document[2] ?? "") };
    } catch {
      return undefined;
    }
  }
  const report = /^report:(.+):(\d+)$/.exec(key);
  return report === null ? undefined : { kind: "report", ticketId: report[1] ?? "", seq: Number(report[2]) };
}
export const sameView = (a: View | undefined, b: View | undefined): boolean => a !== undefined && b !== undefined && viewKey(a) === viewKey(b);
