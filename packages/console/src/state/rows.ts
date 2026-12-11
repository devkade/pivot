// Turns the core's flat ConversationEntry list into the rows the transcript draws. Entries come in oldest first.
//
// A tool result pairs with its call by `callId`. A Pivot running an older core sends no `callId`, so a result then
// closes the oldest still-open call with the same tool name; that guess never decides the colour, only the pairing:
// a result marks a call failed only when the core said `isError`.

import { reportBody, reportState, shortModel, thinkingLabel } from "./model.ts";
import { isResult } from "./inbox.ts";
import { toolSummary } from "./tools.ts";
import type { Entry, Picture, SurfaceMessages, SurfaceUnreadable, Usage } from "./types.ts";

const STEP_KINDS = new Set(["tool_call", "tool_result", "thinking"]);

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
  /** The Report's own text, whatever draws its body: Main's arrival line names a Report by its first line. */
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
}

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
 * name and its first output line, and the newest progress step. A thought's text is not on it: it shows only when opened. */
function summarize(items: readonly RunItem[]): RunSummary {
  const tools = items.filter((item): item is ToolItem => item.kind === "tool");
  const thoughts = items.filter((item): item is ThoughtItem => item.kind === "thinking");
  const errors = tools.filter((item) => item.status === "error");
  const progress = tools.filter((item) => item.tool === "progress").at(-1);
  const first = errors[0];
  return {
    steps: items.length,
    tools: tools.length,
    errors: errors.length,
    thoughts: thoughts.length,
    thoughtChars: thoughts.reduce((total, item) => total + item.text.length, 0),
    lastProgress: progress?.summary ?? "",
    error: first === undefined ? undefined : { tool: first.tool, line: firstLineOf(first.result?.text) },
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
  if (items.some((item) => item.kind === "tool")) return { kind: "steps", id: first.id, key: first.id, at: first.at, items, summary: summarize(items), tag: first.tag, role };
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
  if (kind !== "report") return base;
  // An entry from a core before the Report's own fields were served: what follows Main's header line is all there is.
  if (entry.report === undefined) return { ...base, reportState: reportState(entry.text ?? ""), reportBody: reportBody(entry.text ?? "") };
  // Interim bodies stay in Main; a question keeps its Interview controls.
  if (!isResult(entry.report.state) && entry.report.interview === undefined) return { ...base, kind: "progress", text: entry.report.text, reportTicketId: entry.report.ticketId };
  const surface = entry.report.surface?.messages;
  return {
    ...base,
    reportState: entry.report.state,
    // The surface binds the Report's own lead, evidence and picture: copying them onto the row as well would carry the
    // Report twice. The plain fields stay for a row the surface cannot draw (a legacy Report, or a stored one that no
    // longer reads); the whole-surface fallback reads the bound lead and evidence for the rest.
    ...(surface === undefined
      ? { reportBody: entry.report.text, reportEvidence: entry.report.evidence, reportPicture: entry.report.picture, reportPictureUnreadable: entry.report.pictureUnreadable }
      : { reportSurface: surface }),
    reportSurfaceUnreadable: entry.report.surfaceUnreadable,
    reportText: entry.report.text,
    reportInterview: entry.report.interview?.messages,
    reportTicketId: entry.report.ticketId,
    reportSeq: entry.report.seq,
    reportReceivedAt: entry.report.receivedAt,
  };
}

const assistantRow = (entry: Entry, role: string): Row => ({
  kind: "assistant", id: entry.id, key: entry.id, at: entry.at, text: entry.text ?? "", tag: entry.tag, role,
  model: entry.model, thinkingLevel: entry.thinkingLevel, usage: entry.usage,
});

/** `{ rows, working, runningRowId }`: every row carries what a fold needs (`role`, and on a run its `summary`), so the
 * drawing side never recomputes a count. `working` is true only while the conversation's newest step is a tool call
 * with no result yet: a run that ended is never drawn as running. */
export function buildRows(entries: readonly Entry[], options: { readonly role?: string } = {}): Rows {
  const roleOf = (entry: Entry): string => entry.role ?? options.role ?? "main";
  const rows: Row[] = [];
  const pairing: Pairing = { open: [], byCallId: new Map() };
  let run: Entry[] = [];
  // Only assistant rows are compared, so a model or level change is marked once at the response that changed it,
  // not re-derived from every intervening tool step.
  let previous: Entry | undefined;
  const flush = (): void => {
    const row = run[0] === undefined ? undefined : rowOfRun(run, pairing, roleOf(run[0]));
    if (row) rows.push(row);
    run = [];
  };
  for (const entry of entries) {
    if (STEP_KINDS.has(entry.kind)) {
      run.push(entry);
      continue;
    }
    flush();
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
