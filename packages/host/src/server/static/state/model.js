// Turns the core's flat ConversationEntry list into the rows the transcript draws. Entries come in oldest first.
//
// A tool result pairs with its call by `callId`. A Pivot running an older core sends no `callId`, so a result then
// closes the oldest still-open call with the same tool name; that guess never decides the colour, only the pairing:
// a result marks a call failed only when the core said `isError`.

import { toolSummary } from "./tools.js";

const STEP_KINDS = new Set(["tool_call", "tool_result", "thinking"]);

/** The two levels a run can be drawn at, coarsest first. A thought row has its own shut/open pair; see `defaultLevel`. */
export const FOLD_LEVELS = ["folded", "lines"];

/** What each role's runs fold to: every role starts shut, and a run opens with a click. Not user-configurable. */
export const ROLE_DEFAULTS = { main: "folded", executor: "folded" };

const ERROR_LINE_MAX = 120;

export const isFoldLevel = (level) => FOLD_LEVELS.includes(level);

/** What a click on a run's own line does: shut opens to `lines`, anything else shuts. Only two states, as in Ultimate's
 * console; cards and thoughts inside open individually and are not part of this toggle. */
export function toggleFold(level) {
  return level === "folded" ? "lines" : "folded";
}

/** The level a row is drawn at before any click. A run (`steps`) follows its role's default; an unknown role starts
 * shut. A standalone thought row (`thought`, and the legacy `thinking` kind) always starts shut. */
export function defaultLevel(kind, role) {
  if (kind === "steps") return ROLE_DEFAULTS[role] ?? "folded";
  return "folded";
}


/** `ready` | `progress` | … from a report's `[report ticket …] state: ready; …` line; undefined for any other text. */
export function reportState(text) {
  const match = /^\[report ticket [^\]]*\]\s*state:\s*([A-Za-z-]+)/.exec(typeof text === "string" ? text : "");
  return match?.[1];
}

/** The same line without the machine header: what the person wrote, from the first newline on. */
export function reportBody(text) {
  const raw = typeof text === "string" ? text : "";
  const match = /^\[report ticket [^\]]*\][^\n]*\n?/.exec(raw);
  return match === null ? raw : raw.slice(match[0].length);
}

// One lookup from a Ticket's status to its sidebar section, so a status is read in exactly one place instead of a
// second boolean repeating the same split.
export const TICKET_SECTION = {
  working: "inFlight",
  attention: "inFlight",
  blocked: "inFlight",
  idle: "inFlight",
  faulted: "inFlight",
  completed: "finished",
  dropped: "finished",
  stopped: "finished",
};

/** The statuses of each section, for the list's reads: `status=` filters of `/api/tickets`. */
export const SECTION_STATUSES = {
  inFlight: Object.keys(TICKET_SECTION).filter((status) => TICKET_SECTION[status] === "inFlight"),
  finished: Object.keys(TICKET_SECTION).filter((status) => TICKET_SECTION[status] === "finished"),
};

// How each status reads in a list row: a glyph, a tone and a short word, so the state is never a glyph alone (#149).
// Blocked waits for a person's answer (GLOSSARY: Blocked); Attention has a question but carries on with its
// recommendation (GLOSSARY: Attention): they share neither glyph nor tone.
export const TICKET_LOOK = {
  working: { icon: "\u25cf", tone: "working", word: "진행 중" },
  idle: { icon: "\u25cb", tone: "muted", word: "대기 중" },
  attention: { icon: "?", tone: "attention", word: "질문 있음" },
  blocked: { icon: "!", tone: "blocked", word: "답 필요" },
  faulted: { icon: "\u2717", tone: "failed", word: "오류" },
  completed: { icon: "\u2713", tone: "completed", word: "완료" },
  dropped: { icon: "\u2013", tone: "muted", word: "중단" },
  stopped: { icon: "\u25a0", tone: "muted", word: "중지됨" },
};

/** A status the page does not know yet still reads as something: its own name, in a muted tone. */
export const lookOf = (status) => (Object.hasOwn(TICKET_LOOK, status) ? TICKET_LOOK[status] : { icon: "\u00b7", tone: "muted", word: status });

// The oldest open question's age decides among the Tickets that wait on a person; a Ticket with none sorts last.
const oldestQuestion = (ticket) => Math.min(...(ticket.questions ?? []).map((question) => question.askedAt), Number.POSITIVE_INFINITY);
const WAITS = { blocked: 0, attention: 1 };

/**
 * The in-flight section's order: Blocked, then Attention, each longest-waiting question first; then every other
 * Ticket, newest activity first. A new array; `tickets` is left as it was.
 */
export function sortInFlight(tickets) {
  const rank = (ticket) => WAITS[ticket.status] ?? 2;
  return [...tickets].sort((a, b) => rank(a) - rank(b) || (rank(a) < 2 ? oldestQuestion(a) - oldestQuestion(b) : 0) || b.updatedAt - a.updatedAt);
}

/**
 * Reads pages of a list until `more(items)` says enough or the cursor runs out: `readPage(cursor)` answers one page,
 * `{ items, next, counts }`. A cursor that does not move ends the read as if exhausted, so a server that repeats one
 * never loops it. Answers every item read, the cursor after them (`undefined` when none remain), and the last page's
 * counts.
 * @param {(cursor: string | undefined) => Promise<{ items: any[], next?: string, counts?: object }>} readPage
 * @param {(items: any[]) => boolean} [more]
 */
export async function collectPages(readPage, more = () => true) {
  const items = [];
  let cursor;
  for (;;) {
    const page = await readPage(cursor);
    items.push(...page.items);
    const next = page.next === cursor ? undefined : page.next;
    if (next === undefined || !more(items)) return { items, next, counts: page.counts };
    cursor = next;
  }
}

/**
 * The list's reads joined into one, a Ticket once. The in-flight and finished reads run side by side (and a paged read
 * can meet a Ticket twice when its activity moves it). A Stopped Ticket cannot resume, and its summary can lose the
 * live progress timestamp, so Stopped wins over other states. Otherwise prefer the newest activity, breaking ties in
 * favor of the last copy. The Ticket keeps its first position in the list.
 * @template {{ ticketId: string, status: string, updatedAt: number }} Ticket
 * @param {...Ticket[]} reads
 * @returns {Ticket[]}
 */
export function joinReads(...reads) {
  /** @type {Map<string, Ticket>} */
  const byId = new Map();
  for (const ticket of reads.flat()) {
    const seen = byId.get(ticket.ticketId);
    if (seen === undefined) {
      byId.set(ticket.ticketId, ticket);
      continue;
    }
    const stopped = ticket.status === "stopped";
    const seenStopped = seen.status === "stopped";
    if (stopped !== seenStopped ? stopped : ticket.updatedAt >= seen.updatedAt) byId.set(ticket.ticketId, ticket);
  }
  return [...byId.values()];
}

/** `"<provider>/<model>"` to the model id alone, for the toolbar, the picker and the transcript. */
export function shortModel(model) {
  if (!model) return "";
  const at = model.indexOf("/");
  return at === -1 ? model : model.slice(at + 1);
}

/** `278000` as `278k`, `17000000` as `17M`, one decimal under ten (`1.0M`); below a thousand as it is. */
export function abbreviate(count) {
  if (!Number.isFinite(count)) return "0";
  const abs = Math.abs(count);
  // Rounded first, so 9.95M reads 10M rather than a decimal that the rounding then contradicts.
  const unit = (per, suffix) => {
    const rounded = Math.round((abs / per) * 10) / 10;
    return `${rounded >= 10 ? Math.round(rounded) : rounded.toFixed(1)}${suffix}`;
  };
  if (abs >= 1_000_000) return unit(1_000_000, "M");
  if (abs >= 1_000) return unit(1_000, "k");
  return String(Math.round(count));
}

export function formatUsage(usage) {
  return `\u2191${abbreviate(usage.input)} \u2193${abbreviate(usage.output)} R${abbreviate(usage.cacheRead)} W${abbreviate(usage.cacheWrite)}`;
}

/** `26.0%/1.0M`: the share and the window it is a share of, one decimal each. */
export function formatContext(percent, contextWindow) {
  return `${percent.toFixed(1)}%/${abbreviate(contextWindow)}`;
}

/** `$0.847`: three decimals, the granularity a footer can show. */
export function formatCost(cost) {
  return `$${cost.toFixed(3)}`;
}

/** `$3/$15`: a model's price per million tokens, in and out, rounded to at most two decimals. */
export function formatPrice(cost) {
  const round = (value) => Math.round(value * 100) / 100;
  return `$${round(cost.input)}/$${round(cost.output)}`;
}

/** The level after `current` in `levels`, wrapping to the first; `undefined` with nothing to cycle to (no levels, or
 * only one). A `current` the list does not hold (an older response's level, since clamped away) wraps to the first. */
export function nextLevel(levels, current) {
  if (!levels || levels.length < 2) return undefined;
  const at = levels.indexOf(current);
  return levels[(at + 1) % levels.length];
}

/** Every prompt token of one response: `input + cacheRead + cacheWrite`. The Anthropic API counts only the tokens after
 * the last cache breakpoint as `input` and reports the ones written to the cache this turn as `cacheWrite`, so leaving
 * `cacheWrite` out reads a cold prefix as a hit (#120). A provider that reports no cache write gives 0 there. */
function promptTokens(usage) {
  return usage.input + usage.cacheRead + usage.cacheWrite;
}

/** `cacheRead / (input + cacheRead + cacheWrite)` in percent; 0 with no prompt tokens at all, never NaN. */
export function cacheHitRate(usage) {
  const base = promptTokens(usage);
  return base === 0 ? 0 : (usage.cacheRead / base) * 100;
}

/** `(input + cacheRead + cacheWrite) / contextWindow` in percent; `undefined` with no known window, never a guess. */
export function contextUsePercent(usage, contextWindow) {
  if (!contextWindow) return undefined;
  return (promptTokens(usage) / contextWindow) * 100;
}

/** The status line's tone class past the warning and error thresholds; `undefined` below both. */
export function contextTone(percent) {
  if (percent === undefined) return undefined;
  if (percent > 90) return "err";
  if (percent > 70) return "warn";
  return undefined;
}

const THINKING_LABELS = { off: "끔", minimal: "최소", low: "낮음", medium: "중간", high: "높음", xhigh: "매우 높음" };

export const thinkingLabel = (level = "off") => (Object.hasOwn(THINKING_LABELS, level) ? THINKING_LABELS[level] : level);

function dividerText(prev, next) {
  const parts = [];
  if (prev.model !== next.model) parts.push(`모델 ${shortModel(prev.model)} \u2192 ${shortModel(next.model)}`);
  if (prev.thinkingLevel !== next.thinkingLevel) parts.push(`사고 수준 ${thinkingLabel(prev.thinkingLevel)} \u2192 ${thinkingLabel(next.thinkingLevel)}`);
  return parts.join(" \u00b7 ");
}

function toolItem(entry) {
  return {
    kind: "tool",
    id: entry.id,
    at: entry.at,
    tool: entry.tool ?? "tool",
    args: entry.args ?? "",
    callId: entry.callId,
    summary: toolSummary(entry.tool ?? "", entry.args ?? ""),
    status: "running",
    result: undefined,
  };
}

function firstLineOf(text) {
  const line = (typeof text === "string" ? text : "").split("\n").map((piece) => piece.trim()).find((piece) => piece !== "") ?? "";
  return line.length > ERROR_LINE_MAX ? `${line.slice(0, ERROR_LINE_MAX - 1)}\u2026` : line;
}

/** What a folded run line says: counts from every item in the run (never from a preview window), the first error by
 * name and its first output line, and the newest progress step. A thought's text is not on it: it shows only when opened. */
function summarize(items) {
  const tools = items.filter((item) => item.kind === "tool");
  const thoughts = items.filter((item) => item.kind === "thinking");
  const errors = tools.filter((item) => item.status === "error");
  const progress = tools.filter((item) => item.tool === "progress").at(-1);
  return {
    steps: items.length,
    tools: tools.length,
    errors: errors.length,
    thoughts: thoughts.length,
    thoughtChars: thoughts.reduce((total, item) => total + item.text.length, 0),
    lastProgress: progress?.summary ?? "",
    error: errors.length === 0 ? undefined : { tool: errors[0].tool, line: firstLineOf(errors[0].result?.text) },
  };
}

function closeCall(open, byCallId, entry) {
  const found = entry.callId === undefined ? undefined : byCallId.get(entry.callId);
  const item = found ?? open.find((candidate) => candidate.tool === (entry.tool ?? "tool"));
  if (!item) return false;
  open.splice(open.indexOf(item), 1);
  item.result = { id: entry.id, at: entry.at, text: entry.text ?? "", isError: entry.isError === true };
  item.status = entry.isError === true ? "error" : "done";
  return true;
}

/** `{ rows, working, runningRowId }`: every row carries what a fold needs (`role`, and on a run its `summary`), so the
 * drawing side never recomputes a count. `working` is true only while the conversation's newest step is a tool call
 * with no result yet: a run that ended is never drawn as running. */
export function buildRows(entries, options = {}) {
  const roleOf = (entry) => (entry.role ?? options.role ?? "main");
  const rows = [];
  const open = [];
  const byCallId = new Map();
  let run = [];
  // Only assistant rows are compared, so a model or level change is marked once at the response that changed it,
  // not re-derived from every intervening tool step.
  let previousAssistant;

  const flushRun = () => {
    if (run.length === 0) return;
    const items = [];
    for (const entry of run) {
      if (entry.kind === "thinking") {
        // A whitespace-only part is not a thought: it would be a blank line and a false count. The core drops it too
        // (`entries.ts`), and this guards a page reading an older core.
        if ((entry.text ?? "").trim() === "") continue;
        items.push({ kind: "thinking", id: entry.id, at: entry.at, text: entry.text ?? "" });
        continue;
      }
      if (entry.kind === "tool_call") {
        const item = toolItem(entry);
        if (item.callId !== undefined) byCallId.set(item.callId, item);
        open.push(item);
        items.push(item);
        continue;
      }
      if (!closeCall(open, byCallId, entry)) {
        // A result whose call is not in this page (history starts mid-turn) still has to be readable.
        items.push({ kind: "tool", id: entry.id, at: entry.at, tool: entry.tool ?? "tool", args: "", summary: "", status: entry.isError === true ? "error" : "done", result: { id: entry.id, at: entry.at, text: entry.text ?? "", isError: entry.isError === true } });
      }
    }
    const role = roleOf(run[0]);
    const tools = items.filter((item) => item.kind === "tool");
    if (items.length === 0) {
      // every part was blank: nothing to draw and nothing to count
    } else if (tools.length === 0) {
      // A turn that only thought is one row carrying all of it: a fold then has one thing to count and open,
      // instead of one bare label per part.
      const text = items.map((item) => item.text.trim()).join("\n\n");
      rows.push({ kind: "thought", id: run[0].id, at: run[0].at, text, chars: text.length, tag: run[0].tag, role });
    } else {
      rows.push({ kind: "steps", id: run[0].id, at: run[0].at, items, summary: summarize(items), tag: run[0].tag, role });
    }
    run = [];
  };

  for (const entry of entries) {
    if (STEP_KINDS.has(entry.kind)) {
      run.push(entry);
      continue;
    }
    flushRun();
    const kind = entry.kind === "trigger" ? "user" : entry.kind;
    if (kind !== "assistant") {
      const isReport = kind === "report";
      rows.push({
        kind,
        id: entry.id,
        at: entry.at,
        text: entry.text ?? "",
        tag: entry.tag,
        role: roleOf(entry),
        ...(isReport ? { reportState: reportState(entry.text ?? ""), reportBody: reportBody(entry.text ?? "") } : {}),
      });
      continue;
    }
    if (previousAssistant && (entry.model !== previousAssistant.model || entry.thinkingLevel !== previousAssistant.thinkingLevel)) {
      rows.push({ kind: "divider", id: `${entry.id}.divider`, at: entry.at, text: dividerText(previousAssistant, entry) });
    }
    previousAssistant = { model: entry.model, thinkingLevel: entry.thinkingLevel };
    rows.push({ kind, id: entry.id, at: entry.at, text: entry.text ?? "", tag: entry.tag, role: roleOf(entry), model: entry.model, thinkingLevel: entry.thinkingLevel, usage: entry.usage });
  }
  flushRun();

  // One key per row that is unique across the conversations the All view mixes: the tag says which conversation an
  // entry came from, and an entry id is only unique inside one. A manual expansion and its scroll anchor are both
  // keyed by this.
  for (const row of rows) row.key = row.tag ? `${row.tag}:${row.id}` : row.id;

  // A tool call with no result is the only honest sign of work in progress, and it has to be the newest thing in the
  // conversation. A run that ended between two page loads keeps an open call, and drawing that as `working` would
  // claim work that is not happening.
  const last = rows.at(-1);
  const newest = last?.kind === "steps" ? last.items.at(-1) : undefined;
  const working = newest?.kind === "tool" && newest.status === "running";
  return { rows, working, runningRowId: working ? last.id : undefined };
}
