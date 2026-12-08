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

// The labels and units a chart's axes carry; all are text the chart draws, never code.
export interface ReportChartLabels {
  readonly title?: string;
  readonly xLabel?: string;
  readonly yLabel?: string;
  readonly xUnit?: string;
  readonly yUnit?: string;
}

/** The values of a bar or line series, one per category, in category order. */
export interface ReportChartValues {
  readonly name: string;
  readonly values: readonly number[];
}

/** The points of a scatter series. */
export interface ReportChartPoints {
  readonly name: string;
  readonly points: readonly { readonly x: number; readonly y: number }[];
}

/**
 * A picture a Report carries, as data: the Console draws it, and nothing here is HTML or runs. Unknown types and
 * malformed values are refused by the core at `report` time.
 */
export type ReportPicture =
  // Monospace text: a file tree, a diff, or a command and its output.
  | { readonly type: "tree" | "diff" | "code"; readonly lines: readonly string[] }
  // Actors and the messages between them, drawn as a sequence diagram; the text form is the same data line by line.
  | {
      readonly type: "sequence";
      readonly actors: readonly string[];
      readonly messages: readonly { readonly from: string; readonly to: string; readonly label: string }[];
    }
  // Boxes in columns, drawn as a structure diagram.
  | { readonly type: "structure"; readonly columns: readonly (readonly string[])[] }
  // Columns and rows of text; a wide table keeps its rows and scrolls.
  | { readonly type: "table"; readonly columns: readonly string[]; readonly rows: readonly (readonly string[])[] }
  // Bar and line: one value per category. Scatter: x and y pairs. Always with a table view of the values.
  | (ReportChartLabels & {
      readonly type: "chart";
      readonly variant: "bar" | "line";
      readonly categories: readonly string[];
      readonly series: readonly ReportChartValues[];
    })
  | (ReportChartLabels & { readonly type: "chart"; readonly variant: "scatter"; readonly series: readonly ReportChartPoints[] })
  // Mermaid source, drawn by the console's bundled renderer in strict security mode; the source is the fallback.
  | { readonly type: "mermaid"; readonly source: string }
  // A file inside the Ticket's working folder: the report shows a preview card and opens it by its kind.
  | { readonly type: "file"; readonly path: string; readonly kind: "html" | "image" | "markdown" };

export interface Report {
  readonly ticketId: string;
  readonly state: ReportState;
  // The summary a person reads.
  readonly text: string;
  // On `ready`: what the Executor Session checked (commands run, results). The core stores it and never judges it.
  readonly evidence?: string;
  // Evidence the console draws beside the summary. The messenger relay carries `text` alone.
  readonly picture?: ReportPicture;
  // A question for a person. Work that does not need the answer continues. Non-blocking unless `blocking` or state "blocked".
  readonly question?: string;
  // With `question`: nothing more can happen until it is answered. (With state "blocked" it is implied.)
  readonly blocking?: boolean;
  // Ids of this Ticket's open questions the Executor no longer needs answered (it found the answer, or the person's message made them moot).
  readonly withdraw?: readonly string[];
}
