export type ReportState = "progress" | "idle" | "ready" | "blocked" | "failed" | "dropped";

export type AssignmentReason = "start" | "retry" | "resume";

export interface Assignment {
  readonly ticketId: string;
  readonly reason: AssignmentReason;
  // The request on start; the person's new message on resume.
  readonly brief: string;
}

export interface Report {
  readonly ticketId: string;
  readonly state: ReportState;
  // The summary a person reads.
  readonly text: string;
  // On `ready`: what the Executor Session checked (commands run, results). The core stores it and never judges it (ADR 0001).
  readonly evidence?: string;
}
