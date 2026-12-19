import type { CardReply } from "./trigger.ts";
import type { ExecutorImage } from "./executor.ts";

export type ReportState = "progress" | "idle" | "ready" | "blocked" | "failed" | "dropped";

export type AssignmentReason = "start" | "retry" | "resume";

export interface Assignment {
  readonly ticketId: string;
  readonly reason: AssignmentReason;
  // 1 for the first Assignment of the Ticket, then 1 more for each later Assignment; extensions key their submissions by it.
  readonly number: number;
  // The request on start; the person's new message on resume.
  readonly brief: string;
  // Materialized at handoff, never stored in the Ticket input. Append these parts when submitting the brief as a model
  // input. Restored opening images precede new images, and their trace is in firstBrief: include that brief too if the
  // current brief does not already contain it. A profile-less Executor gets the opening images again on retry/resume,
  // since the core cannot read its context. The brief may also carry image fitting/missing-document notes.
  // Absent leaves the text-only path unchanged.
  readonly images?: readonly ExecutorImage[];
  // The Ticket's first brief, present on a later Assignment (retry, resume). An Executor whose conversation no longer
  // reads it (`ExecutorConversation.reads`, after a compaction) sends it again: the brief above says only what is new.
  readonly firstBrief?: string;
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
  // Bar and line: one value per category. Scatter: x and y pairs. Always with a table view of the values.
  | (ReportChartLabels & {
      readonly type: "chart";
      readonly variant: "bar" | "line";
      readonly categories: readonly string[];
      readonly series: readonly ReportChartValues[];
    })
  | (ReportChartLabels & { readonly type: "chart"; readonly variant: "scatter"; readonly series: readonly ReportChartPoints[] })
  // Mermaid-syntax source rendered by Pele; the source is also the text and error fallback.
  | { readonly type: "pele"; readonly source: string }
  // A file inside the Ticket's working folder: the report shows a preview card and opens it by its kind.
  | { readonly type: "file"; readonly path: string; readonly kind: "html" | "image" | "markdown" | "video" };

/** One node of a structure graph. `id` is what its edges name; `label` is what a person reads. */
export interface ReportGraphNode {
  readonly id: string;
  readonly label: string;
  readonly group?: string;
}

/** One arrow of a structure graph: what it leaves, what it reaches, and what passes between them. */
export interface ReportGraphEdge {
  readonly from: string;
  readonly to: string;
  readonly label?: string;
}

/** A structure drawn before graphs existed: boxes in columns, with no edges between them. Read-only history. */
export interface StoredReportStructureColumns {
  readonly type: "structure";
  readonly columns: readonly (readonly string[])[];
}

/** Read-only history format. New Reports use ReportPicture; tables belong in Markdown prose, not a picture. */
export type StoredReportPicture =
  | ReportPicture
  | { readonly type: "table"; readonly columns: readonly string[]; readonly rows: readonly (readonly string[])[] }
  | StoredReportStructureColumns
  | { readonly type: "structure"; readonly nodes: readonly ReportGraphNode[]; readonly edges: readonly ReportGraphEdge[] }
  | { readonly type: "mermaid"; readonly source: string };

/** One verification command and the lines it printed. */
export interface ReportCommand {
  readonly command: string;
  readonly output: readonly string[];
}

/** One next choice as a new Report writes it: what it is, what it is expected to do, and whether it is recommended. */
export interface ReportChoice {
  readonly key: string;
  readonly label: string;
  readonly result: string;
  readonly recommended?: boolean;
}

// One next choice: what it is, what it is expected to do, and whether the Executor recommends it. Display only: a
// person answers through the Report's question, never by pressing this card.
export interface ReportOption extends ReportChoice {
  readonly preview?: ReportPicture;
}

/**
 * One block of a new Report's body. A body is blocks in the order they should be read, so prose and the picture that
 * explains it sit next to each other, and a Report may show as many pictures as its evidence needs.
 */
export type ReportBlock =
  // Prose, as Markdown: the explanation, an ordinary table, a link.
  | { readonly kind: "markdown"; readonly text: string }
  // One structured picture. Any number of blocks may be pictures.
  | { readonly kind: "picture"; readonly picture: ReportPicture }
  // The files a code Report changed, drawn with its paths and change lines.
  | { readonly kind: "changed"; readonly lines: readonly string[]; readonly files: readonly string[] }
  // Commands run and what they printed.
  | { readonly kind: "commands"; readonly items: readonly ReportCommand[] }
  // Display-only follow-up choices; a decision a person must make goes through `interview`.
  | { readonly kind: "next"; readonly question: string; readonly options: readonly ReportChoice[] };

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
  readonly commands?: readonly ReportCommand[];
  readonly next?: ReportNext;
  readonly differences?: string;
}

/** One actionable choice, including the trade-offs a person needs to compare. */
export interface InterviewOption extends ReportOption {
  /** Canonical chat-card number the core assigned to this option; ignored on input and rewritten by `report`. */
  readonly number?: number;
  readonly pros?: string;
  readonly cons?: string;
}

/**
 * One question in an Interview: 2–5 display choices or free text, or free text alone. The core assigns each question
 * its id and opens it as an item of the Ticket's attention; answering is a later phase.
 */
export interface InterviewQuestion {
  readonly text: string;
  /** Canonical chat-card number the core assigned to a text question; ignored on input and rewritten by `report`. */
  readonly number?: number;
  /** `choice` needs options; `text` refuses them. Omitted: decided by whether options were sent. */
  readonly kind?: "choice" | "text";
  readonly options?: readonly InterviewOption[];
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

/** Shared by the questions of one Report. Each short question names the decision itself. */
export type QuestionContext = {
  readonly version: "question/1";
  readonly goal: string;
  readonly progress: string;
  readonly issue: string;
  readonly evidence: string;
  readonly recommendation: string;
};

/** Each observation links a conclusion to its original input and literal result. */
export interface ReportObservation {
  readonly claim: string;
  readonly source: string;
  readonly output: string;
}

/** A plan names earlier steps by their one-based row numbers or external prerequisites. */
export interface ReportStep {
  readonly step: string;
  readonly branch: string;
  readonly scope: string;
  readonly dependsOn: string;
  readonly doneWhen: string;
}

/** Inline findings shared by the tool and extension writers. Core checks state-specific requirements. */
export interface ReportCompletion {
  readonly version: "completion/1";
  readonly kind: "implementation" | "design" | "research" | "investigation" | "operations" | "failed" | "dropped";
  readonly issue: string;
  readonly cause: string;
  readonly observations: readonly ReportObservation[];
  readonly decision: string;
  readonly limits: string;
  readonly preview?: { readonly before: string; readonly after: string; readonly mode: "observed" | "proposed" };
  readonly options?: readonly (ReportChoice & { readonly pros: string; readonly cons: string })[];
  readonly recommendation?: string;
  readonly steps?: readonly ReportStep[];
}

/** Work facts reported by the writer, kept apart from independently measured checks. */
export type ReportWork = {
  readonly branch: string;
  readonly pullRequest: string;
  readonly ci: string;
  readonly merge: string;
};

export interface Report {
  readonly completion?: ReportCompletion;
  readonly work?: ReportWork;
  /** Optional during migration. With context, each choice needs pros and cons. */
  readonly context?: QuestionContext;
  readonly ticketId: string;
  readonly state: ReportState;
  // The summary a person reads.
  readonly text: string;
  // On `ready`: what the Executor Session checked (commands run, results). The core stores it and never judges it.
  readonly evidence?: string;
  /**
   * The structured parts: the older form, which fixes the section order and allows one picture. A Report sends `body`
   * or `parts`, never both.
   */
  readonly parts?: ReportParts;
  /**
   * The Report's body, in the order a person reads it: prose and pictures interleaved, and as many pictures as the
   * evidence needs. This is the form new Reports use.
   */
  readonly body?: readonly ReportBlock[];
  // Evidence the console draws beside the summary. Kept as an older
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


/** The machine marker a numbered question card carries for the messenger; it is stripped before a person sees it. */
export function cardMarker(owner: string | { readonly scope: "main" }, pv: number): string {
  const ticketId = typeof owner === "string" ? owner : "main";
  if (!/^[^\s[\]:]+$/.test(ticketId) || !Number.isSafeInteger(pv) || pv < 1) {
    throw new RangeError("cardMarker: a ticket id and a positive safe integer pv are required");
  }
  return `[[pivot-card ${typeof owner === "string" ? ticketId : "main:ask"}:${pv}]]`;
}

/** Reads and removes the card marker a relayed numbered card ends with. Absent: `undefined`. */
export function parseCardMarker(text: string): (CardReply & { readonly text: string }) | undefined {
  const lines = text.split("\n");
  for (let index = lines.length - 1; index >= 0; index--) {
    const line = lines[index];
    if (line === undefined) continue;
    const match = /^\[\[pivot-card (main:ask|[^\s[\]:]+):(\d+)\]\]$/.exec(line.trim());
    if (!match) continue;
    const ticketId = match[1];
    const pv = Number(match[2]);
    if (ticketId === undefined || ticketId === "" || !Number.isSafeInteger(pv) || pv < 1) continue;
    const visible = [...lines.slice(0, index), ...lines.slice(index + 1)].join("\n").replace(/\n+$/, "");
    return ticketId === "main:ask" ? { scope: "main", pv, text: visible } : { ticketId, pv, text: visible };
  }
  return undefined;
}
