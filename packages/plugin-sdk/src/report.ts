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
  readonly text: string;
}
