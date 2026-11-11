// S6 additions to the child's records. One append-only log (stop-events.jsonl, written synchronously, so a line before a
// SIGKILL is never lost) holds everything a stop assertion orders against the stop's own failpoints: because failpoints,
// model calls and extension calls share ONE file, "after stop.after-intent-commit" is a position in that file.
import { appendFileSync, readFileSync } from "node:fs";

export type StopEvent = { readonly pid: number; readonly tag: string } & (
  // Every failpoint the core passed.
  | { readonly t: "failpoint"; readonly name: string; readonly hit: number }
  // Every Executor model call: the file the Ticket's brief names, and how many user turns the model was shown.
  | { readonly t: "model-call"; readonly n: number; readonly file: string | null; readonly users: number }
  // Every extension.start and extension.deliver call.
  | { readonly t: "start"; readonly ticketId: string; readonly number: number; readonly reason: string }
  | { readonly t: "deliver"; readonly ticketId: string; readonly key: string }
  // The candidate cards a Trigger relay showed Main, by Trigger ref.
  | { readonly t: "cards"; readonly ref: string; readonly cards: readonly { readonly ticketId: string; readonly stage: string; readonly delivery: string }[] }
);

export type StopEventInput = StopEvent extends infer E ? (E extends StopEvent ? Omit<E, "pid" | "tag"> : never) : never;

export const stopEventsPath = (dir: string): string => `${dir}/stop-events.jsonl`;

export function appendStopEvent(dir: string, tag: string, event: StopEventInput): void {
  appendFileSync(stopEventsPath(dir), `${JSON.stringify({ pid: process.pid, tag, ...event })}\n`);
}

export function readStopEvents(dir: string): StopEvent[] {
  let text: string;
  try {
    text = readFileSync(stopEventsPath(dir), "utf8");
  } catch {
    return [];
  }
  return text
    .split("\n")
    .filter((line) => line.length > 0)
    .map((line) => JSON.parse(line) as StopEvent);
}

// What the child reads from the core at quiescence, next to S2's ChildResult (same file, extra field `stop`).
export interface StopResult {
  // `read ticket`.status per Ticket.
  readonly status: Readonly<Record<string, string>>;
  // Disposition of every `stop` or `retry` message the person posted, by trigger id.
  readonly messages: Readonly<Record<string, { readonly kind: string; readonly started: readonly string[]; readonly delivered: readonly string[] }>>;
}
