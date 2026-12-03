import type { EntryId } from "@pivot/extension-api";

export type Ended = "completed" | "dropped" | "stopped" | "faulted";

export type TicketInput = {
  ticketId: string;
  source: { entry: EntryId };
  triggerId: string;
  index: number;
  startThread: string;
  // The facts of the start, copied unchanged into every period's input.
  brief: string;
  // allow-comment: the start Trigger's text, copied by the core and never by Main; absent on older records
  request?: string;
  // allow-comment: the entry the request came from when that is not a person (a webhook, a Watchdog); absent for a person
  requestFrom?: string;
  // allow-comment: Main's own reading, kept apart from the person's words
  assumptions?: string;
  // The readable half of the Ticket's display id (`<slug>-<ticketId>`), fixed here once so a later title edit cannot
  // rename the Ticket. "" when the title had no ASCII letters: the Ticket is then shown by its id alone. Absent on
  // records written before slugs existed; readers derive one from `brief` (`slugOfTicket` in slug.ts).
  slug?: string;
  // The Executor this Ticket runs on: an entry id or BUILTIN_EXECUTOR_ID. Resume and retry periods copy it, so Recovery,
  // `deliver` and `stop` reach the same Executor after a restart. Absent in older records: read as the default.
  executor?: string;
  // Durable task id of the previous period's Ticket task; null in the first period.
  prev: number | null;
  // Executor conversation this period reuses; null in the first period (its start phase creates it).
  lane: number | null;
  // Assignments of earlier periods; 0 in the first period.
  base: number;
  resume: null | {
    source: { entry: EntryId };
    triggerId: string;
    threadKey: string;
    // resumeText(trigger, after, extra): the Assignment's brief.
    text: string;
    after: Exclude<Ended, "stopped">;
    // What Main added to the resuming delivery (its reading; the triggerRef it quoted). Absent when it added nothing.
    context?: string;
    pointsAt?: string;
  };
  // A period started by `retry` after the previous period faulted (S6). Absent in older records, read as null.
  retry?: null | { text: string; after: "faulted" | "failed" };
};

export type TicketCheckpoint = { phase: "start" } | { phase: "settle"; lane: number | null; latch: number };

export type TicketResult = {
  state: "ready" | "dropped";
  text: string;
  evidence: string | null;
  endedAt: number;
  // This period's Assignments; a Ticket's total is `input.base` plus this.
  assignments: number;
};
