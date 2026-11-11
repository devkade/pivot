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
    rows.push({ kind, id: entry.id, at: entry.at, text: entry.text ?? "", tag: entry.tag });
  }
  flushRun();

  const newest = [...rows].reverse().find((row) => row.kind === "steps");
  const lastTool = newest ? [...newest.items].reverse().find((item) => item.kind === "tool") : undefined;
  return { rows, working: lastTool?.status === "running" };
}
