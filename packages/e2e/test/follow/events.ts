// S4 additions to the child's records. `recovery/events.ts` is S2's and stays as it is, so everything S4 needs on top of it
// goes to a second append-only log (follow-events.jsonl, written synchronously, so a line before a SIGKILL is never lost)
// and to a `follow` field of result.json.
import { appendFileSync, readFileSync } from "node:fs";

export type FollowEvent = { readonly pid: number; readonly tag: string } & (
  // Every extension.start call, with the Assignment's reason and number and whether the conversation was sealed at that moment.
  | { readonly t: "start"; readonly ticketId: string; readonly reason: string; readonly number: number; readonly sealed: boolean }
  // Every extension.deliver call (the core's delivery key).
  | { readonly t: "deliver"; readonly ticketId: string; readonly key: string }
  // Every Executor model call: the texts of all user turns the model was shown.
  | { readonly t: "exec.users"; readonly n: number; readonly users: readonly string[] }
);

export type FollowEventInput = FollowEvent extends infer E ? (E extends FollowEvent ? Omit<E, "pid" | "tag"> : never) : never;

export const followEventsPath = (dir: string): string => `${dir}/follow-events.jsonl`;

export function appendFollowEvent(dir: string, tag: string, event: FollowEventInput): void {
  appendFileSync(followEventsPath(dir), `${JSON.stringify({ pid: process.pid, tag, ...event })}\n`);
}

export function readFollowEvents(dir: string): FollowEvent[] {
  let text: string;
  try {
    text = readFileSync(followEventsPath(dir), "utf8");
  } catch {
    return [];
  }
  return text
    .split("\n")
    .filter((line) => line.length > 0)
    .map((line) => JSON.parse(line) as FollowEvent);
}

export interface PeriodRead {
  readonly reason: "start" | "resume";
  readonly hasPrev: boolean;
  readonly status: "open" | "completed" | "dropped" | "stopped" | "faulted";
}

export interface DispositionRead {
  readonly kind: string;
  readonly started: readonly string[];
  readonly delivered: readonly string[];
}

// What the child reads from the core at quiescence, next to S2's ChildResult (same file, extra field).
export interface FollowResult {
  readonly periods: Readonly<Record<string, readonly PeriodRead[]>>;
  readonly sealed: Readonly<Record<string, boolean>>;
  // `read thread`: the Tickets subscribed to each Discord thread that exists, by thread key.
  readonly threads: Readonly<Record<string, readonly string[]>>;
  // `read ticket`.threads per Ticket.
  readonly ticketThreads: Readonly<Record<string, readonly string[]>>;
  // Disposition of every follow-up or link message the person posted, by trigger id.
  readonly dispositions: Readonly<Record<string, DispositionRead>>;
}
