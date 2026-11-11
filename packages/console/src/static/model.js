// Turns the core's flat ConversationEntry list into the rows the transcript draws. Entries come in oldest first.
//
// A tool result pairs with its call by `callId`. A Pivot running an older core sends no `callId`, so a result then
// closes the oldest still-open call with the same tool name; that guess never decides the colour, only the pairing:
// a result marks a call failed only when the core said `isError`.

import { toolSummary } from "./tools.js";

const STEP_KINDS = new Set(["tool_call", "tool_result", "thinking"]);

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

function closeCall(open, byCallId, entry) {
  const found = entry.callId === undefined ? undefined : byCallId.get(entry.callId);
  const item = found ?? open.find((candidate) => candidate.tool === (entry.tool ?? "tool"));
  if (!item) return false;
  open.splice(open.indexOf(item), 1);
  item.result = { id: entry.id, at: entry.at, text: entry.text ?? "", isError: entry.isError === true };
  item.status = entry.isError === true ? "error" : "done";
  return true;
}

/** `{ rows, working }`: working is true while the newest tool call has no result yet. */
export function buildRows(entries) {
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
    const tools = items.filter((item) => item.kind === "tool");
    if (tools.length === 0) {
      for (const item of items) rows.push({ kind: "thinking", id: item.id, at: item.at, text: item.text, tag: run[0].tag });
    } else {
      rows.push({ kind: "steps", id: run[0].id, at: run[0].at, items, tag: run[0].tag });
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
      rows.push({ kind, id: entry.id, at: entry.at, text: entry.text ?? "", tag: entry.tag });
      continue;
    }
    if (previousAssistant && (entry.model !== previousAssistant.model || entry.thinkingLevel !== previousAssistant.thinkingLevel)) {
      rows.push({ kind: "divider", id: `${entry.id}.divider`, at: entry.at, text: dividerText(previousAssistant, entry) });
    }
    previousAssistant = { model: entry.model, thinkingLevel: entry.thinkingLevel };
    rows.push({ kind, id: entry.id, at: entry.at, text: entry.text ?? "", tag: entry.tag, model: entry.model, thinkingLevel: entry.thinkingLevel, usage: entry.usage });
  }
  flushRun();

  const newest = [...rows].reverse().find((row) => row.kind === "steps");
  const lastTool = newest ? [...newest.items].reverse().find((item) => item.kind === "tool") : undefined;
  return { rows, working: lastTool?.status === "running" };
}
