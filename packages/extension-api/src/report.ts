export type ReportState = "progress" | "idle" | "ready" | "blocked" | "failed" | "dropped";

export type AssignmentReason = "start" | "retry" | "resume";

export interface Assignment {
  readonly ticketId: string;
  readonly reason: AssignmentReason;
  // 1 for the first Assignment of the Ticket, then 1 more for each later Assignment; extensions key their submissions by it.
  readonly number: number;
  // The request on start; the person's new message on resume.
  readonly brief: string;
}

export type ReportPicture =
  | { readonly type: "tree" | "diff" | "code"; readonly lines: readonly string[] }
  | { readonly type: "sequence"; readonly actors: readonly string[]; readonly messages: readonly { readonly from: string; readonly to: string; readonly label: string }[] }
  | { readonly type: "structure"; readonly columns: readonly (readonly string[])[] };

export interface ReportFields {
  readonly lead?: string;
  readonly how?: string;
  readonly changed?: { readonly lines: readonly string[]; readonly files: readonly string[] };
  readonly picture?: ReportPicture;
  readonly verified?: readonly { readonly command: string; readonly output: readonly string[] }[];
  // Display only. This does not open a Ticket question.
  readonly next?: {
    readonly question: string;
    readonly options: readonly { readonly label: string; readonly result: string; readonly recommended?: boolean; readonly preview?: ReportPicture }[];
  };
  readonly divergence?: string;
}

export interface Report extends ReportFields {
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
