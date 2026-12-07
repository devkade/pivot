export type ReportState = "progress" | "idle" | "ready" | "blocked" | "failed" | "dropped";

export type AssignmentReason = "start" | "retry" | "resume";

export interface Assignment {
  readonly ticketId: string;
  readonly reason: AssignmentReason;
  // 1 for the first Assignment of the Ticket, then 1 more for each later Assignment; extensions key their submissions by it.
  readonly number: number;
  // The request on start; the person's new message on resume.
  readonly brief: string;
  // The Ticket's first brief, present on a later Assignment (retry, resume). An Executor whose conversation no longer
  // reads it (`ExecutorConversation.reads`, after a compaction) sends it again: the brief above says only what is new.
  readonly firstBrief?: string;
  // allow-comment: `start` only: the person's message verbatim, never rewritten by Main; an Executor shows it beside `brief`
  readonly request?: string;
  // allow-comment: `start` only: the entry `request` came from when it was not a person (a webhook); such text never outranks `brief`
  readonly requestFrom?: string;
  // allow-comment: `start` only: Main's own reading of the request, apart from the person's words
  readonly assumptions?: string;
}

export interface Report {
  readonly ticketId: string;
  readonly state: ReportState;
  // The summary a person reads.
  readonly text: string;
  // On `ready`: what the Executor Session checked (commands run, results). The core stores it and never judges it.
  readonly evidence?: string;
  // A question for a person. Work that does not need the answer continues. Non-blocking unless `blocking` or state "blocked".
  readonly question?: string;
  // With `question`: nothing more can happen until it is answered. (With state "blocked" it is implied.)
  readonly blocking?: boolean;
  // Ids of this Ticket's open questions the Executor no longer needs answered (it found the answer, or the person's message made them moot).
  readonly withdraw?: readonly string[];
}
