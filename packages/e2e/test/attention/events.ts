// S5 additions to the child's records. `recovery/events.ts` and `follow/events.ts` stay as they are, so what S5 needs on top
// of them goes to a third append-only log (attention-events.jsonl, written synchronously, so a line before a SIGKILL is never
// lost) and to an `attention` field of result.json.
import { appendFileSync, readFileSync } from "node:fs";
import type { PeriodRead } from "../follow/events.ts";

export interface QuestionRead {
  readonly id: string;
  readonly blocking: boolean;
}

export type AttentionEvent = { readonly pid: number; readonly tag: string } & (
  // The Ticket's status as the core reads it, at a program point (a model call or a failpoint after a commit).
  | { readonly t: "status"; readonly at: string; readonly status: string; readonly questions: readonly QuestionRead[] }
  // A Report relay Main was shown as its last message: the status line and the ids of the items it opened or escalated.
  | { readonly t: "relay"; readonly ticketId: string; readonly status: string; readonly opened: readonly string[] }
  // The Executor model ended its run after the Report, waiting for the person.
  | { readonly t: "exec.idle" }
);

export type AttentionEventInput = AttentionEvent extends infer E ? (E extends AttentionEvent ? Omit<E, "pid" | "tag"> : never) : never;

export const attentionEventsPath = (dir: string): string => `${dir}/attention-events.jsonl`;

export function appendAttentionEvent(dir: string, tag: string, event: AttentionEventInput): void {
  appendFileSync(attentionEventsPath(dir), `${JSON.stringify({ pid: process.pid, tag, ...event })}\n`);
}

export function readAttentionEvents(dir: string): AttentionEvent[] {
  let text: string;
  try {
    text = readFileSync(attentionEventsPath(dir), "utf8");
  } catch {
    return [];
  }
  return text
    .split("\n")
    .filter((line) => line.length > 0)
    .map((line) => JSON.parse(line) as AttentionEvent);
}

export interface DispositionRead {
  readonly kind: string;
  readonly started: readonly string[];
  readonly delivered: readonly string[];
}

// What the child reads from the core at quiescence, next to S2's ChildResult (same file, extra field).
export interface AttentionResult {
  // `read ticket` per Ticket.
  readonly views: Readonly<Record<string, { readonly stage: string; readonly status: string; readonly questions: readonly QuestionRead[] }>>;
  readonly sealed: Readonly<Record<string, boolean>>;
  readonly periods: Readonly<Record<string, readonly PeriodRead[]>>;
  // Disposition of every answer message the person posted, by trigger id.
  readonly answers: Readonly<Record<string, DispositionRead>>;
}
