// S7 additions to the child's records. `recovery/events.ts` stays as it is; what the Watchdog tests need on top of it goes to
// a second append-only log (watchdog-events.jsonl, written synchronously, so a line before a SIGKILL is never lost) and to
// result.json (the recovery `ChildResult` fields plus `watchdog`).
import { appendFileSync, readFileSync } from "node:fs";
import { entryId } from "@pivot/extension-api";

export const MARKER = "WD-MARKER";
export const PROGRESS_TEXT = "halfway there";
export const WATCHDOG_INSTANCE = "e2e";
export const WATCHDOG_SOURCE = { entry: entryId(WATCHDOG_INSTANCE) };

export type WatchdogEvent = { readonly pid: number; readonly tag: string } & (
  // Every event the Watchdog itself emits (type, finding id and phase only).
  | { readonly t: "watchdog.event"; readonly type: string; readonly id: string | null; readonly phase: string | null }
  // The core's answer to a Trigger the Watchdog raised (`accepted`, `duplicate`).
  | { readonly t: "receive"; readonly id: string; readonly result: string }
  // One explicit tick of the Watchdog: its summary.
  | { readonly t: "tick"; readonly n: number; readonly status: string; readonly raised: readonly string[] }
  // A Watchdog notice Main was shown, parsed from its `key: value` lines.
  | { readonly t: "notice"; readonly ref: string; readonly kind: string; readonly ticket: string | null }
);

export type WatchdogEventInput = WatchdogEvent extends infer E ? (E extends WatchdogEvent ? Omit<E, "pid" | "tag"> : never) : never;

export const watchdogEventsPath = (dir: string): string => `${dir}/watchdog-events.jsonl`;

export function appendWatchdogEvent(dir: string, tag: string, event: WatchdogEventInput): void {
  appendFileSync(watchdogEventsPath(dir), `${JSON.stringify({ pid: process.pid, tag, ...event })}\n`);
}

export function readWatchdogEvents(dir: string): WatchdogEvent[] {
  let text: string;
  try {
    text = readFileSync(watchdogEventsPath(dir), "utf8");
  } catch {
    return [];
  }
  return text
    .split("\n")
    .filter((line) => line.length > 0)
    .map((line) => JSON.parse(line) as WatchdogEvent);
}

// The `key: value` lines of a Watchdog notice: the machine-consumed part of its text.
export function noticeFields(body: string): Record<string, string> {
  const fields: Record<string, string> = {};
  for (const line of body.split("\n")) {
    const found = /^(\w+): (.*)$/.exec(line);
    if (found) fields[found[1]!] = found[2]!;
  }
  return fields;
}

export const markerFor = (fields: Readonly<Record<string, string>>): string => `${MARKER} ${fields.kind} ${fields.ticket ?? fields.message ?? ""}`.trimEnd();

// What the child reads from the core at quiescence, next to the recovery `ChildResult` (same file, extra field).
export interface WatchdogResult {
  readonly ticketId: string;
  readonly startThread: string;
  readonly stage: string;
  readonly ack: string | null;
  readonly latestReport: string | null;
  // The summary of the tick that raised the finding and of the tick after it, in this process.
  readonly raisedTick: { readonly status: string; readonly raised: readonly string[] };
  readonly lastTick: { readonly status: string; readonly raised: readonly string[] };
  // `read disposition` of every Watchdog Trigger id seen in any process, by id.
  readonly dispositions: Readonly<Record<string, string>>;
}
