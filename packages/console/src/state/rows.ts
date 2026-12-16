// Turns the core's flat ConversationEntry list into the rows the transcript draws. Entries come in oldest first.
//
// A tool result pairs with its call by `callId`. A Pivot running an older core sends no `callId`, so a result then
// closes the oldest still-open call with the same tool name; that guess never decides the colour, only the pairing:
// a result marks a call failed only when the core said `isError`.

import { reportBody, reportState, shortModel, thinkingLabel } from "./model.ts";
import { isResult } from "./inbox.ts";
import { editedPath, toolSummary } from "./tools.ts";
import type { Entry, Picture, SurfaceMessages, SurfaceUnreadable, Usage } from "./types.ts";

const STEP_KINDS = new Set(["tool_call", "tool_result", "thinking"]);

// The tools whose call is a change to a file on disk, and the tools that are a shell command. A run's folded line counts
// them so a person reads what a turn did without opening it.
const EDITED = new Set(["edit", "write"]);
const COMMANDS = new Set(["bash"]);

// What `/clear`'s reset reads as in the transcript: the rows above it stay as history, and this line says the session no
// longer carries them.
const CLEARED_DIVIDER = "세션 초기화 \u00b7 위 기록은 이 세션의 컨텍스트에 없습니다";

const ERROR_LINE_MAX = 120;

interface ToolResult {
  readonly id: string;
  readonly at: number;
  readonly text: string;
  readonly isError: boolean;
}

export interface ToolItem {
  readonly kind: "tool";
  readonly id: string;
  /** Unique across the conversations the All view mixes (`keyOf`): what React keys the card by and the card's open state is kept under. */
  readonly key: string;
  readonly at: number;
  readonly tool: string;
  readonly args: string;
  readonly callId?: string | undefined;
  readonly summary: string;
  status: "running" | "done" | "error";
  result: ToolResult | undefined;
}

export interface ThoughtItem {
  readonly kind: "thinking";
  readonly id: string;
  readonly key: string;
  readonly at: number;
  readonly text: string;
}

type RunItem = ToolItem | ThoughtItem;

export interface RunSummary {
  readonly steps: number;
  readonly tools: number;
  readonly errors: number;
  readonly thoughts: number;
  readonly thoughtChars: number;
  readonly lastProgress: string;
  readonly error: { readonly tool: string; readonly line: string } | undefined;
  /** Files this run wrote or edited, counted once each however many times they were touched. */
  readonly edits: number;
  /** Shell commands it ran (`bash`), each of which is its own call. */
  readonly commands: number;
  /** From its first step to its last, in ms: the run's own span, never the time since. */
  readonly elapsed: number;
}

/** One row of the transcript. `kind` says which of the optional fields it carries. */
export interface Row {
  readonly kind: string;
  readonly id: string;
  /** Unique across the conversations the All view mixes: `<tag>:<id>`, or the id alone in a single conversation. */
  key: string;
  readonly at: number;
  readonly role?: string;
  readonly tag?: string | undefined;
  readonly text?: string;
  readonly chars?: number;
  readonly items?: readonly RunItem[];
  readonly summary?: RunSummary;
  readonly reportState?: string | undefined;
  readonly reportBody?: string;
  /** The Report's own text, whatever draws its body: a card's head names a Report by its first line. */
  readonly reportText?: string | undefined;
  readonly reportEvidence?: string | undefined;
  /** A Report's picture, as the core stored it; the transcript draws it beside the summary. */
  readonly reportPicture?: Picture | undefined;
  /** The kind of a stored picture the core refused; the transcript names it instead of drawing nothing. */
  readonly reportPictureUnreadable?: string | undefined;
  /** A Report's A2UI surface, when the core sent one; the transcript draws it instead of the plain summary. */
  readonly reportSurface?: SurfaceMessages | undefined;
  /** The stored surface no longer reads; the transcript draws the whole-surface fallback with its note and trace. */
  readonly reportSurfaceUnreadable?: SurfaceUnreadable | undefined;
  /** A Report's Interview surface, when it asked questions; the decision UI reads it in the answer phase. */
  readonly reportInterview?: SurfaceMessages | undefined;
  /** The Ticket the Report belongs to, for a file the picture names. */
  readonly reportTicketId?: string | undefined;
  /** The accepted Report's place in the Ticket's count, and when it was accepted: the arrival's identity. */
  readonly reportSeq?: number | undefined;
  readonly reportReceivedAt?: number | undefined;
  readonly model?: string | undefined;
  readonly thinkingLevel?: string | undefined;
  readonly usage?: Usage | undefined;
  /**
   * A group of consecutive Reports from one Ticket, oldest first: `kind: "report-group"`. Each item is a whole Report
   * row, so a group's body draws the same Report its document does. A Ticket's report followed by anything else, or by
   * another Ticket's report, is a new group (`rows.ts` builds them; the transcript draws them).
   */
  readonly reports?: readonly Row[];
  /** On a group: this Ticket already reported earlier in the transcript, so this run is a resumption ("계속"). */
  readonly reportContinued?: boolean | undefined;
  /** A progress Report's own mark, kept with the row the group draws it in. */
  readonly reportHeartbeat?: boolean | undefined;
  readonly reportNote?: boolean | undefined;
  /**
   * One of Main's question records (#306), drawn as a first-class Question Report card rather than as raw prose.
   * Asked opens it, closed updates its state in place; multiple questions keep their own id and card.
   */
  readonly mainQuestion?: MainQuestion;
  /**
   * Main's decision ledger (#693), folded from the display-only snapshots it appends: pending requests and explicit
   * approvals, each at its latest state, with its source, scope and resulting action. A record linked to a question
   * rides that question's card and its expandable history; one with no question card sits in the folded ledger row.
   */
  readonly decisions?: readonly MainDecision[];
}

/** One option of a Main question, with the canonical number the chat card shows. */
export interface MainQuestionOption {
  readonly key: string;
  readonly number?: number;
  readonly label: string;
  readonly result: string;
  readonly recommended?: boolean;
  readonly pros?: string;
  readonly cons?: string;
}

/** One of Main's questions as its Question Report card draws it. */
export interface MainQuestion {
  readonly id: string;
  readonly text: string;
  readonly kind?: "choice" | "text";
  readonly options?: readonly MainQuestionOption[];
  readonly input?: "short" | "long" | "number" | "date";
  readonly blocking: boolean;
  readonly askedAt: number;
  readonly state: "open" | "answered" | "withdrawn";
  readonly closedAt?: number;
  readonly closedBy?: "answer" | "withdrawn";
}

/** One pending decision or explicit approval in Main's ledger, at its latest state (#693). */
export interface MainDecision {
  readonly record: "pending" | "approval";
  readonly id: string;
  readonly state: string;
  readonly source: string;
  readonly scope: string;
  readonly resultingAction: string;
  readonly questionId?: string;
  readonly decisionId?: string;
  readonly quote?: string;
  readonly standing?: boolean;
  readonly at: number;
}

type MutableQuestion = { -readonly [K in keyof MainQuestion]: MainQuestion[K] };

const decisionScopeText = (scope: { readonly kind: string; readonly target: string; readonly into?: string }): string =>
  `${scope.kind} ${scope.target}${scope.into === undefined ? "" : ` into ${scope.into}`}`;

const decisionSourceText = (source: NonNullable<Entry["decision"]>["source"]): string => {
  if (source.kind === "question") return `question ${source.questionId}`;
  if (source.kind === "message") return `message ${source.triggerRef}${source.threadKey === undefined ? "" : ` (${source.threadKey})`}`;
  if (source.kind === "ticket") return `ticket ${source.ticketId}${source.reportSeq === undefined ? "" : ` report ${source.reportSeq}`}`;
  return "Main";
};

export interface Rows {
  readonly rows: Row[];
  readonly working: boolean;
  readonly runningRowId: string | undefined;
}

function dividerText(prev: Entry, next: Entry): string {
  const parts: string[] = [];
  if (prev.model !== next.model) parts.push(`모델 ${shortModel(prev.model)} \u2192 ${shortModel(next.model)}`);
  if (prev.thinkingLevel !== next.thinkingLevel) parts.push(`사고 수준 ${thinkingLabel(prev.thinkingLevel)} \u2192 ${thinkingLabel(next.thinkingLevel)}`);
  return parts.join(" \u00b7 ");
}

/** An entry id is only unique inside one conversation; the tag says which conversation the All view took the entry from. */
const keyOf = (entry: Entry): string => (entry.tag ? `${entry.tag}:${entry.id}` : entry.id);

function toolItem(entry: Entry): ToolItem {
  return {
    kind: "tool",
    id: entry.id,
    key: keyOf(entry),
    at: entry.at,
    tool: entry.tool ?? "tool",
    args: entry.args ?? "",
    callId: entry.callId,
    summary: toolSummary(entry.tool ?? "", entry.args ?? ""),
    status: "running",
    result: undefined,
  };
}

function firstLineOf(text: unknown): string {
  const line = (typeof text === "string" ? text : "").split("\n").map((piece) => piece.trim()).find((piece) => piece !== "") ?? "";
  return line.length > ERROR_LINE_MAX ? `${line.slice(0, ERROR_LINE_MAX - 1)}\u2026` : line;
}

/** What a folded run line says: counts from every item in the run (never from a preview window), the first error by
 * name and its first output line, and the newest progress step. A thought's text is not on it: it shows only when opened.
 * `elapsed` comes from the run's entries, not its items: a result's own stamp is when the work finished. */
function summarize(items: readonly RunItem[], elapsed: number): RunSummary {
  const tools = items.filter((item): item is ToolItem => item.kind === "tool");
  const thoughts = items.filter((item): item is ThoughtItem => item.kind === "thinking");
  const errors = tools.filter((item) => item.status === "error");
  const progress = tools.filter((item) => item.tool === "progress").at(-1);
  const first = errors[0];
  const paths = new Set<string>();
  let unknownPaths = 0;
  for (const item of tools) {
    if (item.status !== "done" || !EDITED.has(item.tool)) continue;
    const path = editedPath(item.args);
    if (path === undefined) unknownPaths++;
    else paths.add(path);
  }
  return {
    steps: items.length,
    tools: tools.length,
    errors: errors.length,
    thoughts: thoughts.length,
    thoughtChars: thoughts.reduce((total, item) => total + item.text.length, 0),
    lastProgress: progress?.summary ?? "",
    error: first === undefined ? undefined : { tool: first.tool, line: firstLineOf(first.result?.text) },
    edits: paths.size + unknownPaths,
    commands: tools.filter((item) => COMMANDS.has(item.tool)).length,
    elapsed,
  };
}

const resultOf = (entry: Entry): ToolResult => ({ id: entry.id, at: entry.at, text: entry.text ?? "", isError: entry.isError === true });

// A call id is unique inside one conversation, and the All view mixes several (#396): the tag an entry carries names the
// conversation it came from, so it is part of what a result matches.
interface Waiting {
  readonly tag: string | undefined;
  readonly item: ToolItem;
}

interface Pairing {
  readonly open: Waiting[];
  readonly byCallId: Map<string, ToolItem>;
}

const pairingKey = (tag: string | undefined, callId: string): string => `${tag ?? ""}\u0000${callId}`;

function closeCall({ open, byCallId }: Pairing, entry: Entry): boolean {
  const found = entry.callId === undefined ? undefined : byCallId.get(pairingKey(entry.tag, entry.callId));
  const at = found === undefined
    // A result that names no call this page knows still closes the one waiting for that tool in its own conversation.
    ? open.findIndex((candidate) => candidate.tag === entry.tag && candidate.item.tool === (entry.tool ?? "tool"))
    : open.findIndex((candidate) => candidate.item === found);
  // A call this page already closed draws no row of its own: its result belongs to the card that call is in.
  if (found !== undefined && at === -1) return true;
  const waiting = open[at];
  if (waiting === undefined) return false;
  open.splice(at, 1);
  waiting.item.result = resultOf(entry);
  waiting.item.status = entry.isError === true ? "error" : "done";
  return true;
}

/** A result whose call is not in this page (history starts mid-turn) still has to be readable. */
const orphanResult = (entry: Entry): ToolItem => ({
  kind: "tool", id: entry.id, key: keyOf(entry), at: entry.at, tool: entry.tool ?? "tool", args: "", summary: "", callId: undefined,
  status: entry.isError === true ? "error" : "done", result: resultOf(entry),
});

function itemsOfRun(run: readonly Entry[], pairing: Pairing): RunItem[] {
  const items: RunItem[] = [];
  for (const entry of run) {
    if (entry.kind === "thinking") {
      // A whitespace-only part is not a thought: it would be a blank line and a false count. The core drops it too
      // (`entries.ts`), and this guards a page reading an older core.
      if ((entry.text ?? "").trim() !== "") items.push({ kind: "thinking", id: entry.id, key: keyOf(entry), at: entry.at, text: entry.text ?? "" });
    } else if (entry.kind === "tool_call") {
      const item = toolItem(entry);
      if (item.callId !== undefined) pairing.byCallId.set(pairingKey(entry.tag, item.callId), item);
      pairing.open.push({ tag: entry.tag, item });
      items.push(item);
    } else if (!closeCall(pairing, entry)) items.push(orphanResult(entry));
  }
  return items;
}

/** The row a run of step entries draws as, or `undefined` when every part was blank: nothing to draw and nothing to count. */
function rowOfRun(run: readonly Entry[], pairing: Pairing, role: string): Row | undefined {
  const items = itemsOfRun(run, pairing);
  const [first] = run;
  if (items.length === 0 || first === undefined) return undefined;
  if (items.some((item) => item.kind === "tool")) {
    // The run's span is its stamps' widest pair, not first-to-last: a page reading a core that stamps out of order would
    // otherwise lose the middle, or show a span shorter than the work it holds.
    const stamps = run.map((entry) => entry.at);
    const elapsed = stamps.length === 0 ? 0 : Math.max(...stamps) - Math.min(...stamps);
    return { kind: "steps", id: first.id, key: first.id, at: first.at, items, summary: summarize(items, elapsed), tag: first.tag, role };
  }
  // A turn that only thought is one row carrying all of it: a fold then has one thing to count and open, instead of
  // one bare label per part.
  const text = items.map((item) => (item.kind === "thinking" ? item.text.trim() : "")).join("\n\n");
  return { kind: "thought", id: first.id, key: first.id, at: first.at, text, chars: text.length, tag: first.tag, role };
}

function plainRow(entry: Entry, role: string): Row {
  const kind = entry.kind === "trigger" ? "user" : entry.kind;
  const base = { kind, id: entry.id, key: entry.id, at: entry.at, text: entry.text ?? "", tag: entry.tag, role };
  // `/clear`'s reset draws as a divider, like a model change does: what a person looks for where the context started over.
  if (kind === "reset") return { ...base, kind: "divider", text: CLEARED_DIVIDER };
  if (kind === "report") {
    if (entry.report !== undefined) return reportRow(entry, role);
    // An entry from a core before the Report's own fields were served: what follows Main's header line is all there is.
    return { ...base, reportState: reportState(entry.text ?? ""), reportBody: reportBody(entry.text ?? "") };
  }
  return base;
}

/**
 * One structured Report as its own row, drawn inside its Ticket's group. Every field a Report carries is kept here: a
 * group's body reuses the same card a Report's document does, so folding a report into a group can never lose one.
 */
function reportRow(entry: Entry, role: string): Row {
  const report = entry.report as NonNullable<Entry["report"]>;
  const surface = report.surface?.messages;
  return {
    kind: "report",
    id: entry.id,
    key: entry.id,
    at: entry.at,
    text: report.text,
    tag: entry.tag,
    role,
    reportState: report.state,
    ...(report.heartbeat === true ? { reportHeartbeat: true } : {}),
    ...(report.note === true ? { reportNote: true } : {}),
    // The surface binds the Report's own lead, evidence and picture: copying them onto the row as well would carry the
    // Report twice. The plain fields stay for a row the surface cannot draw (a legacy Report, or a stored one that no
    // longer reads); the whole-surface fallback reads the bound lead and evidence for the rest.
    ...(surface === undefined
      ? { reportBody: report.text, reportEvidence: report.evidence, reportPicture: report.picture, reportPictureUnreadable: report.pictureUnreadable }
      : { reportSurface: surface }),
    reportSurfaceUnreadable: report.surfaceUnreadable,
    reportText: report.text,
    reportInterview: report.interview?.messages,
    reportTicketId: report.ticketId,
    reportSeq: report.seq,
    reportReceivedAt: report.receivedAt,
  };
}

/** A group of one Ticket's consecutive Reports. Its state is its last Report's, kept as it was: a later Report never
 * rewrites what an earlier run ended as. Its key is its first Report's, so an expansion and a scroll anchor name the run
 * by where it started: reading older history back into Main can move that start, and the run is then a new row. */
function groupRow(reports: readonly Row[], continued: boolean): Row {
  const first = reports[0] as Row;
  const last = reports.at(-1) as Row;
  return {
    kind: "report-group",
    id: first.id,
    key: first.key,
    at: last.at,
    role: first.role,
    tag: first.tag,
    reportTicketId: first.reportTicketId,
    reportState: last.reportState,
    reportSeq: last.reportSeq,
    reportReceivedAt: last.reportReceivedAt,
    reports,
    ...(continued ? { reportContinued: true } : {}),
  };
}

/** The row whose subtree holds the entry `id`: the group a Report was folded into, or the row itself. A Report reached
 * from the Inbox or a link is inside a shut group, so the card it names does not exist until that group is opened. */
export function rowHolding(rows: readonly Row[], id: string): Row | undefined {
  return rows.find((row) => row.id === id || row.reports?.some((report) => report.id === id) === true);
}

const assistantRow = (entry: Entry, role: string): Row => ({
  kind: "assistant", id: entry.id, key: entry.id, at: entry.at, text: entry.text ?? "", tag: entry.tag, role,
  model: entry.model, thinkingLevel: entry.thinkingLevel, usage: entry.usage,
});

/** `{ rows, working, runningRowId }`: every row carries what a fold needs (`role`, and on a run its `summary`), so the
 * drawing side never recomputes a count. `working` is true only while the conversation's newest step is a tool call
 * with no result yet: a run that ended is never drawn as running. `groups` says whether one Ticket's consecutive Reports
 * are folded into a run of their own: Main asks for it, and every other caller gets one row per Report, which is what a
 * Report's own document draws. */
export function buildRows(entries: readonly Entry[], options: { readonly role?: string; readonly groups?: boolean } = {}): Rows {
  const roleOf = (entry: Entry): string => entry.role ?? options.role ?? "main";
  const fold = options.groups === true;
  const rows: Row[] = [];
  const pairing: Pairing = { open: [], byCallId: new Map() };
  let run: Entry[] = [];
  // The group being collected, and every Ticket that has already reported once in this transcript (its next group is a
  // resumption). Only consecutive Reports of one Ticket meet here: any other entry ends the group, so transcript order
  // alone decides, with no time window to explain a boundary.
  let reports: Row[] = [];
  const reported = new Set<string>();
  // Every accepted Report already drawn, by its Ticket and its place in that Ticket's count. A Report read again under a
  // second entry is drawn once wherever the two reads fall, so no card's count names a Report the page drew in another.
  const drawn = new Set<string>();
  // Main's question records (#306): an `asked` entry opens a Question Report card in place and a `closed` entry updates
  // that same card's state, so multiple questions keep their own id, order and card.
  const questions = new Map<string, { readonly mapKey: string; readonly question: MutableQuestion; readonly row: Row }>();
  // Main's decision ledger snapshots (#693), latest per record: each update replaces the same record's state. They are
  // attached to the question card that links them (or drawn in one expandable ledger row when none does).
  const ledger = new Map<string, { readonly tag: string | undefined; readonly decision: MainDecision }>();
  let previous: Entry | undefined;
  const flush = (): void => {
    const row = run[0] === undefined ? undefined : rowOfRun(run, pairing, roleOf(run[0]));
    if (row) rows.push(row);
    run = [];
  };
  const flushReports = (): void => {
    const first = reports[0];
    if (first !== undefined) {
      const ticketId = first.reportTicketId;
      rows.push(groupRow(reports, ticketId !== undefined && reported.has(ticketId)));
      if (ticketId !== undefined) reported.add(ticketId);
    }
    reports = [];
  };
  for (const entry of entries) {
    // Main's ledger snapshots update the record they name; they never draw a prose row of their own.
    if (entry.kind === "decision") {
      flush();
      flushReports();
      const record = entry.decision;
      if (record !== undefined) {
        const linked = record.questionId ?? (record.source.kind === "question" ? record.source.questionId : undefined);
        const tag = entry.tag;
        const decision: MainDecision = {
          record: record.record,
          id: record.id,
          state: record.state,
          source: decisionSourceText(record.source),
          scope: decisionScopeText(record.scope),
          resultingAction: record.resultingAction,
          ...(linked === undefined ? {} : { questionId: linked }),
          ...(record.decisionId === undefined ? {} : { decisionId: record.decisionId }),
          ...(record.quote === undefined ? {} : { quote: record.quote }),
          ...(record.standing === true ? { standing: true } : {}),
          at: record.at,
        };
        ledger.set(`${tag ?? ""}\0${record.record}:${record.id}`, { tag, decision });
      }
      continue;
    }
    if (entry.kind === "question") {
      flush();
      flushReports();
      const record = entry.question;
      if (record !== undefined) {
        const mapKey = `${entry.tag ?? ""}\0${record.id}`;
        if (record.event === "asked") {
          if (!questions.has(mapKey)) {
            const askedAt = record.askedAt ?? entry.at;
            const question: MutableQuestion = {
              id: record.id,
              text: record.text ?? "",
              ...(record.kind === undefined ? {} : { kind: record.kind }),
              ...(record.options === undefined ? {} : {
                options: record.options.map((option) => ({
                  key: option.key,
                  label: option.label,
                  result: option.result,
                  ...(option.number === undefined ? {} : { number: option.number }),
                  ...(option.recommended === true ? { recommended: true } : {}),
                  ...(option.pros === undefined ? {} : { pros: option.pros }),
                  ...(option.cons === undefined ? {} : { cons: option.cons }),
                })),
              }),
              ...(record.input === undefined ? {} : { input: record.input }),
              blocking: record.blocking === true,
              askedAt,
              state: "open",
            };
            const row: Row = { kind: "question", id: entry.id, key: keyOf(entry), at: askedAt, role: roleOf(entry), tag: entry.tag, mainQuestion: question };
            rows.push(row);
            questions.set(mapKey, { mapKey, question, row });
          }
        } else {
          const existing = questions.get(mapKey);
          if (existing !== undefined) {
            existing.question.state = record.by === "withdrawn" ? "withdrawn" : "answered";
            existing.question.closedAt = record.at ?? entry.at;
            existing.question.closedBy = record.by === "withdrawn" ? "withdrawn" : "answer";
          }
        }
      }
      continue;
    }
    if (STEP_KINDS.has(entry.kind)) {
      // Main's own tools and thoughts end a Ticket's group: they are not part of that run.
      flushReports();
      run.push(entry);
      continue;
    }
    flush();
    const report = entry.kind === "report" ? entry.report : undefined;
    if (report !== undefined && report.ticketId !== undefined && fold) {
      const item = reportRow(entry, roleOf(entry));
      // A Report delivered twice (the same accepted Report, read again) is drawn once. Its place in its Ticket's count is
      // the whole of its identity, and that place outlives the group. It is settled before the group is read any further:
      // a read that is dropped is not an entry that happened, so it can neither end the run it interrupts nor split it.
      const identity = item.reportSeq === undefined ? undefined : `${report.ticketId}#${item.reportSeq}`;
      if (identity !== undefined) {
        if (drawn.has(identity)) continue;
        drawn.add(identity);
      }
      // A finished run closes its group: a Report after a ready, failed or dropped one is a new run of the same Ticket,
      // never a continuation of the run that ended.
      const ended = reports.at(-1)?.reportState;
      if (reports.some((each) => each.reportTicketId !== report.ticketId) || (ended !== undefined && isResult(ended))) flushReports();
      reports.push(item);
      continue;
    }
    flushReports();
    if (entry.kind !== "assistant") {
      rows.push(plainRow(entry, roleOf(entry)));
      continue;
    }
    if (previous && (entry.model !== previous.model || entry.thinkingLevel !== previous.thinkingLevel)) {
      rows.push({ kind: "divider", id: `${entry.id}.divider`, key: `${entry.id}.divider`, at: entry.at, tag: entry.tag, text: dividerText(previous, entry) });
    }
    previous = entry;
    rows.push(assistantRow(entry, roleOf(entry)));
  }
  flush();
  flushReports();
  // Attach each ledger record to its question card when one is in the transcript (an approval follows its decision to a
  // linked question), and keep records that name no question in one folded ledger row.
  const attached = new Map<string, MainDecision[]>();
  const orphan: MainDecision[] = [];
  const order = (a: MainDecision, b: MainDecision): number =>
    a.record === b.record ? (a.id < b.id ? -1 : a.id > b.id ? 1 : 0) : a.record === "pending" ? -1 : 1;
  for (const { tag, decision } of ledger.values()) {
    let questionId = decision.questionId;
    if (questionId === undefined && decision.record === "approval" && decision.decisionId !== undefined) {
      questionId = ledger.get(`${tag ?? ""}\0pending:${decision.decisionId}`)?.decision.questionId;
    }
    const question = questionId === undefined ? undefined : questions.get(`${tag ?? ""}\0${questionId}`);
    if (question === undefined) {
      orphan.push(decision);
      continue;
    }
    const list = attached.get(question.mapKey) ?? [];
    list.push(questionId === decision.questionId ? decision : { ...decision, questionId });
    attached.set(question.mapKey, list);
  }
  for (const question of questions.values()) {
    const list = attached.get(question.mapKey);
    if (list === undefined) continue;
    (question.row as { decisions?: readonly MainDecision[] }).decisions = [...list].sort(order);
  }
  if (orphan.length > 0) {
    const decisions = [...orphan].sort(order);
    rows.push({
      kind: "decisions",
      id: "decisions",
      key: "decisions",
      at: decisions.reduce((latest, item) => Math.max(latest, item.at), 0),
      decisions,
    });
  }
  return finish(rows);
}

/** Gives every row a key that is unique across the conversations the All view mixes (the tag says which conversation
 * an entry came from, and an entry id is only unique inside one; a manual expansion and its scroll anchor are both
 * keyed by it), and says whether work is in progress. A tool call with no result is the only honest sign of it, and it
 * has to be the newest thing in the conversation: a run that ended between two page loads keeps an open call, and
 * drawing that as `working` would claim work that is not happening. */
function finish(rows: Row[]): Rows {
  for (const row of rows) row.key = row.tag ? `${row.tag}:${row.id}` : row.id;
  const last = rows.at(-1);
  const newest = last?.kind === "steps" ? last.items?.at(-1) : undefined;
  const working = newest?.kind === "tool" && newest.status === "running";
  return { rows, working, runningRowId: working ? last?.id : undefined };
}
