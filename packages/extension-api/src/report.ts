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
  // The effective plan card at the moment this Assignment started: what it is judged by, criteria and their checks
  // included. Read-only; a revision approved later reaches the next Assignment, never this one.
  readonly plan?: AssignmentPlan;
}

/** The plan card as an Assignment reads it: the effective revision only, never a pending proposal. */
export interface AssignmentPlan {
  readonly rev: number;
  readonly state: string;
  readonly title: string;
  readonly goal: string;
  readonly deliverables: readonly { readonly path: string; readonly kind: string; readonly mustExist: boolean }[];
  readonly stop: string;
  readonly criteria: readonly {
    readonly id: string;
    readonly statement: string;
    readonly kind: string;
    readonly required: boolean;
    readonly check: Readonly<Record<string, unknown>>;
  }[];
  readonly nonGoals: readonly string[];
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

// One next choice: what it is, what it is expected to do, and whether the Executor recommends it. Display only: a
// person answers through the Report's question, never by pressing this card.
export interface ReportOption {
  readonly key: string;
  readonly label: string;
  readonly result: string;
  readonly recommended?: boolean;
  readonly preview?: ReportPicture;
}

export interface ReportNext {
  readonly question: string;
  readonly options: readonly ReportOption[];
}

/**
 * The show-me parts of a Report, in the order the console draws them after the summary: how, changed, picture, commands,
 * next, differences. `text` is the lead and `evidence` is the folded proof; neither is repeated here. A Report with no
 * parts is still valid and renders as its summary and evidence did before.
 */
export interface ReportParts {
  readonly how?: string;
  readonly changed?: { readonly lines: readonly string[]; readonly files: readonly string[] };
  readonly picture?: ReportPicture;
  readonly commands?: readonly { readonly command: string; readonly output: readonly string[] }[];
  readonly next?: ReportNext;
  readonly differences?: string;
}

/**
 * One question in an Interview: 2–5 display choices or free text, or free text alone. The core assigns each question
 * its id and opens it as an item of the Ticket's attention; answering is a later phase.
 */
export interface InterviewQuestion {
  readonly text: string;
  /** `choice` needs options; `text` refuses them. Omitted: decided by whether options were sent. */
  readonly kind?: "choice" | "text";
  readonly options?: readonly ReportOption[];
  /** The hint a text answer carries: `short` is one line, `long` a paragraph, `number`/`date` narrow the browser input. */
  readonly input?: "short" | "long" | "number" | "date";
  readonly blocking?: boolean;
  /** The form cannot be submitted while this question has no answer. */
  readonly required?: boolean;
}

/**
 * Questions for a person, lowered by the core into one Interview surface beside the Report. Send this instead of
 * `question` when the Report asks more than one line or offers choices. `parts.next` is display-only and is not an
 * Interview.
 */
export interface InterviewInput {
  readonly title?: string;
  readonly questions: readonly InterviewQuestion[];
}

export interface Report {
  readonly ticketId: string;
  readonly state: ReportState;
  // The summary a person reads.
  readonly text: string;
  // On `ready`: what the Executor Session checked (commands run, results). The core stores it, and judges the plan card's
  // criteria instead of this text.
  readonly evidence?: string;
  /**
   * The structured parts, lowered by the core into the Report's A2UI surface. Send this, not `picture`, when the
   * evidence has a shape. A Report may carry one picture, in `parts.picture` or `picture`.
   */
  readonly parts?: ReportParts;
  // Evidence the console draws beside the summary. The messenger relay carries `text` alone. Kept as an older
  // Executor's way to carry one picture; new Executors put it in `parts.picture`.
  readonly picture?: ReportPicture;
  // A question for a person. Work that does not need the answer continues. Non-blocking unless `blocking` or state "blocked".
  readonly question?: string;
  // One or more questions with choices, lowered into an Interview surface. Never together with `question`.
  readonly interview?: InterviewInput;
  // With `question`: nothing more can happen until it is answered. (With state "blocked" it is implied.)
  readonly blocking?: boolean;
  // Ids of this Ticket's open questions the Executor no longer needs answered (it found the answer, or the person's message made them moot).
  readonly withdraw?: readonly string[];
}
