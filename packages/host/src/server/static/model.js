// Turns the core's flat ConversationEntry list into the rows the transcript draws. Entries come in oldest first.
//
// A tool result pairs with its call by `callId`. A Pivot running an older core sends no `callId`, so a result then
// closes the oldest still-open call with the same tool name; that guess never decides the colour, only the pairing:
// a result marks a call failed only when the core said `isError`.

import { toolSummary } from "./tools.js";

const STEP_KINDS = new Set(["tool_call", "tool_result", "thinking"]);

/** The three levels a run or a thought can be drawn at, coarsest first. Nothing else is a level. */
export const FOLD_LEVELS = ["folded", "lines", "open"];

/** What each role folds to until a person says otherwise: Main summarises, an Executor's work is shown line by line. */
export const ROLE_DEFAULTS = { main: "folded", executor: "lines" };

/** One character budget for every excerpt the fold shows, so a summary line cannot grow into the thing it replaced. */
const EXCERPT_MAX = 100;
const ERROR_LINE_MAX = 120;

export const isFoldLevel = (level) => FOLD_LEVELS.includes(level);

/** The next level in the cycle, and the first for a level the list does not hold. */
export function nextFold(level) {
  const at = FOLD_LEVELS.indexOf(level);
  return FOLD_LEVELS[(at + 1) % FOLD_LEVELS.length];
}

/** What a click on one row's own line does: it opens a shut row and shuts an open one, never stepping to a level that
 * draws the row the same or opens what the person did not click. A run opens to `lines` (one row per step, each thought
 * still shut) and shuts to `folded`. A thought row draws shut at `folded` and `lines` alike, so it opens to `open` and
 * shuts to `folded`. `open` for a run (every body drawn) is the whole conversation's choice: the topbar or `f`. */
export function toggleFold(kind, level) {
  if (kind === "steps") return level === "folded" ? "lines" : "folded";
  return level === "open" ? "folded" : "open";
}

/** The level a row of `role` is drawn at: a stored choice, else the role's default, else the coarsest level. */
export function levelForRole(role, levels) {
  const chosen = levels?.[role];
  return isFoldLevel(chosen) ? chosen : (ROLE_DEFAULTS[role] ?? FOLD_LEVELS[0]);
}

/** `"main:folded,executor:lines"` as the two role defaults. A malformed or partial value falls back per role, so a
 * hand-edited key can never leave a role without a level. */
export function parseFoldDefaults(text) {
  const levels = { ...ROLE_DEFAULTS };
  for (const part of (typeof text === "string" ? text : "").split(",")) {
    const [role, level] = part.split(":").map((piece) => piece.trim());
    if (role && isFoldLevel(level) && Object.hasOwn(levels, role)) levels[role] = level;
  }
  return levels;
}

export const formatFoldDefaults = (levels) => Object.keys(ROLE_DEFAULTS).map((role) => `${role}:${levelForRole(role, levels)}`).join(",");

/** The first non-empty line, cut at `max` with an ellipsis: an excerpt is never a blank line and never a bare label. */
export function excerpt(text, max = EXCERPT_MAX) {
  const line = (typeof text === "string" ? text : "").split("\n").map((piece) => piece.trim()).find((piece) => piece !== "") ?? "";
  return line.length > max ? `${line.slice(0, max - 1)}\u2026` : line;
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

/** `cacheRead / (input + cacheRead)` in percent; 0 with no tokens at all, never NaN. */
export function cacheHitRate(usage) {
  const base = usage.input + usage.cacheRead;
  return base === 0 ? 0 : (usage.cacheRead / base) * 100;
}

/** `(input + cacheRead) / contextWindow` in percent; `undefined` with no known window, never a guess. */
export function contextUsePercent(usage, contextWindow) {
  if (!contextWindow) return undefined;
  return ((usage.input + usage.cacheRead) / contextWindow) * 100;
}

/** The status line's tone class past the warning and error thresholds; `undefined` below both. */
export function contextTone(percent) {
  if (percent === undefined) return undefined;
  if (percent > 90) return "err";
  if (percent > 70) return "warn";
  return undefined;
}

function dividerText(prev, next) {
  const parts = [];
  if (prev.model !== next.model) parts.push(`model ${shortModel(prev.model)} \u2192 ${shortModel(next.model)}`);
  if (prev.thinkingLevel !== next.thinkingLevel) parts.push(`thinking ${prev.thinkingLevel ?? "off"} \u2192 ${next.thinkingLevel ?? "off"}`);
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
 * name and its first output line, the newest thought's excerpt and the newest progress step. */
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
    lastThought: thoughts.length === 0 ? "" : excerpt(thoughts.at(-1).text),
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
      // A turn that only thought is one row carrying all of it: a fold then has one thing to count and excerpt,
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
