// The turn grammar, taken from T3 Code (research/t3code/SYNTHESIS.md §2): a turn is the message that started it, one
// folded line for the work ("Worked for 2m 14s", "Working for 1m 0s" while it runs) and the final answer without a
// bubble. Tool calls fold to a count sentence ("Read 2 files and ran 1 command"), a thought to one "Thought" line, and
// output shows only when a line is opened. Main's conversation and an Executor's session use this one grammar.
//
// What a person must act on is never inside the fold, at any visibility level: an open question, review or failure, a
// tool error, what Main answered on the person's behalf (R10) and a decision the person settled.
//
// Visibility levels (T3's "Tool calls in chat"): all (the fold opens to every step), failed (only failed steps), none
// (no tool lines, thoughts only), zen (the person's message and the final answer; a running turn keeps its one line).

import * as G from "./engine.js";
import { buildRows } from "../../v8/renderer/model.js";
import { parseArgs, shortPath } from "../../v8/renderer/tools.js";
import { h, btn, md, rich, rowNode, verdictLine, keyBlock, kbd, U } from "./ui.js";
const { E, DIFFS, hhmm, clockOf } = G;

export const LEVELS = [["all", "Show all", "every step, folded"], ["failed", "Hide successful", "only failed steps"], ["none", "Hide all", "thoughts, no tool calls"], ["zen", "Zen", "your message and the answer"]];
const KEY = "pivot.v9.visibility";
export const VIS = { level: (() => { try { return localStorage.getItem(KEY) || "all"; } catch { return "all"; } })() };
export function setLevel(level) { VIS.level = level; try { localStorage.setItem(KEY, level); } catch {} }

// What a person opened by hand: a turn's fold, a group of steps, one step, a thought, Main's answer for them.
const OPEN = new Set();
export function toggle(key) { if (OPEN.has(key)) OPEN.delete(key); else OPEN.add(key); }

// ---------------------------------------------------------------------------------------------------------------------
// words
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
export function duration(ms) {
  const s = Math.max(0, Math.round(ms / 1000));
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`;
}
const base = (p) => (p ?? "").split("/").pop();
function argsOf(item) { return parseArgs(item.args).values ?? {}; }
// One tool call as a past-tense line: "Read follow.ts", "Ran npm test", "Failed: npm run index".
function toolText(item) {
  const a = argsOf(item);
  const run = item.status === "running";
  const failed = item.status === "error";
  switch (item.tool) {
    case "read": return `${run ? "Reading" : "Read"} ${base(a.path)}`;
    case "edit": return `${run ? "Editing" : "Edited"} ${base(a.path)}`;
    case "write": return `${run ? "Writing" : "Wrote"} ${base(a.path)}`;
    case "bash": return `${failed ? "Failed:" : run ? "Running" : "Ran"} ${a.command ?? ""}`;
    case "progress": return `Step: ${a.step ?? ""}`;
    case "create_ticket": return `Created a Ticket: ${a.title ?? ""}`;
    default: return `${item.tool} ${item.summary ?? ""}`;
  }
}
// "Read 2 files and ran 1 command": counts by kind, at most two kinds named, the rest as other actions. The progress
// heartbeat is not an action of its own; a thought is counted in its own line, not here.
const KINDS = [["read", (n) => `read ${plural(n, "file")}`], ["change", (n) => `changed ${plural(n, "file")}`], ["bash", (n) => `ran ${plural(n, "command")}`], ["create_ticket", (n) => `created ${plural(n, "Ticket")}`]];
function kindOf(tool) { return tool === "edit" || tool === "write" ? "change" : tool; }
export function countSentence(tools) {
  const counts = new Map();
  for (const t of tools) if (t.tool !== "progress") counts.set(kindOf(t.tool), (counts.get(kindOf(t.tool)) ?? 0) + 1);
  const named = KINDS.filter(([k]) => counts.has(k));
  const shown = named.slice(0, 2).map(([k, f]) => f(counts.get(k)));
  let rest = named.slice(2).reduce((a, [k]) => a + counts.get(k), 0);
  for (const [k, n] of counts) if (!KINDS.some(([kk]) => kk === k)) rest += n;
  const parts = [...shown, ...(rest ? [`performed ${plural(rest, "other action")}`] : [])];
  if (!parts.length) return tools.length ? "Noted progress" : "";
  const s = parts.length === 1 ? parts[0] : `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`;
  return s[0].toUpperCase() + s.slice(1);
}

// ---------------------------------------------------------------------------------------------------------------------
// items: one list for both conversations. kind: user, final (an assistant message), steps, thought, report, stop,
// divider, decision (a question, review or failure of a Ticket), self (Main answered for the person), notice.
function decisionAt(tid, row) {
  if (row.kind === "verdict") return E.blocks[row.text] ?? null;
  if (row.kind !== "report") return null;
  return G.allBlocks().find((b) => b.tid === tid && (b.type === "ask" || b.type === "fail") && b.entryId === row.id) ?? null;
}
export function execItems(t) {
  const { rows } = buildRows(t.entries, { role: "executor" });
  return rows.map((row) => {
    const b = decisionAt(t.id, row);
    if (b) return { kind: "decision", b, at: row.at, key: row.key };
    if (row.kind === "assistant") return { kind: "final", row, at: row.at, key: row.key };
    // A model change is one line; a change of thinking level alone is not worth a line (T3 marks model changes only).
    if (row.kind === "divider") return /model/.test(row.text) ? { kind: "divider", row, at: row.at, key: row.key } : null;
    return { kind: row.kind, row, at: row.at, key: row.key };
  }).filter(Boolean);
}
export function mainItems() {
  const out = [];
  let run = [];
  const flush = () => {
    if (!run.length) return;
    for (const row of buildRows(run, { role: "main" }).rows) {
      if (row.kind === "divider") continue;
      out.push({ kind: row.kind === "assistant" ? "final" : row.kind, row, at: row.at, key: row.key });
    }
    run = [];
  };
  for (const item of E.main) {
    if (item.type === "entry") { run.push(item.entry); continue; }
    flush();
    const b = E.blocks[item.id];
    // An open decision is not in the conversation: it waits above Main's composer (attention), its one place, until the
    // person answers it; then its line here records the answer, at the time it was raised.
    if (b.type !== "self" && b.state === "open") continue;
    out.push({ kind: b.type === "self" ? "self" : "notice", b, at: G.atOf(b.at), key: `b${b.id}` });
  }
  flush();
  return out;
}

// A turn starts at a message to the conversation (the person's, or Main's to an Executor) and ends at its final answer;
// what arrives after a final answer with no message before it is a turn of its own, without a bubble.
export function turnsOf(items) {
  const turns = [];
  let cur = null;
  let prevEnd = null;
  const open = (user) => { cur = { user, items: [], final: null, start: user?.at ?? prevEnd ?? null, key: user?.key ?? null }; turns.push(cur); };
  for (const it of items) {
    if (it.kind === "user") { open(it); continue; }
    if (!cur || cur.final) open(null);
    if (cur.start == null) cur.start = it.at;
    cur.key ??= it.key;
    if (it.kind === "final") cur.final = it; else cur.items.push(it);
    prevEnd = it.at;
  }
  for (const t of turns) t.end = t.final?.at ?? t.items.at(-1)?.at ?? t.start;
  return turns;
}

// ---------------------------------------------------------------------------------------------------------------------
// drawing
const WORK = new Set(["steps", "thought", "report"]);
const stepTools = (row) => row.items.filter((i) => i.kind === "tool");
const hasErrors = (row) => row.kind === "steps" && row.items.some((i) => i.kind === "tool" && i.status === "error");

function toolLine(item, conv) {
  const key = `tool:${item.id}`;
  // A failed step starts open, so its error output is never behind a click; a click shuts it.
  const open = item.status === "error" ? !OPEN.has(key) : OPEN.has(key);
  const box = h("div", `tl tl-${item.status}${open ? " open" : ""}`);
  const head = btn("tl-h", "", { fold: key });
  head.append(h("span", `tl-i k-${kindOf(item.tool)}`, item.status === "error" ? "✗" : ICON[kindOf(item.tool)] ?? "•"), h("span", "tl-t", toolText(item)), h("span", "chev", "›"));
  box.append(head);
  if (open) {
    const body = h("div", "tl-b");
    const changed = /\(\+(\d+) -(\d+)\)/.exec(item.result?.text ?? "");
    if (changed) {
      const row = h("div", "tl-diff");
      row.append(h("span", "add", `+${changed[1]}`), h("span", "del", `−${changed[2]}`), h("span", "mono muted", shortPath(argsOf(item).path)));
      if (DIFFS[conv]) row.append(btn("plink", "Open diff", { open: `diff/${conv}` }));
      body.append(row);
    } else if (item.result?.text) body.append(h("pre", "tl-out", item.result.text));
    if (item.status === "error") body.append(h("span", "exit", "exit 1"));
    box.append(body);
  }
  return box;
}
const ICON = { read: "◔", change: "✎", bash: ">_", progress: "·", create_ticket: "+" };

function thoughtLine(item, running) {
  const key = `th:${item.id}`;
  const open = OPEN.has(key);
  const box = h("div", `tl th${open ? " open" : ""}`);
  const head = btn("tl-h", "", { fold: key });
  head.append(h("span", "tl-i", "∴"), h("span", "tl-t", running ? "Thinking" : "Thought"), h("span", "chev", "›"));
  box.append(head);
  if (open) box.append(md(item.text, "prose tl-th"));
  return box;
}

// The open fold's lines at a visibility level. A group of two or more tool calls is one count sentence that opens to
// its lines (T3: one call shows as itself). A failed step is not here: it stands under the turn (errorLines).
function foldBody(turn, conv, level) {
  const body = h("div", "fold-b");
  for (const it of turn.items) {
    if (!WORK.has(it.kind)) continue;
    const row = it.row;
    if (it.kind === "thought") { body.append(thoughtLine(row, false)); continue; }
    if (it.kind === "report") { if (level === "all" || level === "failed") body.append(reportLine(row)); continue; }
    const thoughts = row.items.filter((i) => i.kind === "thinking");
    for (const th of thoughts) body.append(thoughtLine(th, false));
    if (level === "none") continue;
    // Hide successful keeps only a step still running; a finished successful one leaves.
    const tools = stepTools(row).filter((i) => i.status !== "error" && (level !== "failed" || i.status === "running"));
    if (!tools.length) continue;
    if (tools.length === 1) { body.append(toolLine(tools[0], conv)); continue; }
    const gkey = `grp:${row.key}`;
    const g = h("div", `tl grp${OPEN.has(gkey) ? " open" : ""}`);
    const gh = btn("tl-h", "", { fold: gkey });
    gh.append(h("span", "tl-i", "≡"), h("span", "tl-t", countSentence(tools)), h("span", "chev", "›"));
    g.append(gh);
    if (OPEN.has(gkey)) { const gb = h("div", "grp-b"); for (const i of tools) gb.append(toolLine(i, conv)); g.append(gb); }
    body.append(g);
  }
  if (!body.children.length) body.append(h("div", "fold-none muted", level === "none" ? "Tool calls are hidden (Hide all)." : "Successful steps are hidden (Hide successful)."));
  return body;
}
function reportLine(row) {
  const n = h("div", `rl rl-${row.reportState ?? "progress"}`);
  n.append(h("span", "chip", row.reportState ?? "report"), h("span", "rl-t", (row.reportBody || row.text).split("\n")[0]));
  return n;
}

// An error is never inside a fold: a failed tool call stays as its own line under the turn, opened.
function errorLines(turn, conv) {
  const out = [];
  for (const it of turn.items) if (hasErrors(it.row ?? {})) for (const i of stepTools(it.row)) if (i.status === "error") out.push(toolLine(i, conv));
  return out;
}

// A decision in a session, at its point in time. An open question waits in the drawer above the composer (T3's
// question drawer), so its place holds one line; an open review or failure is one line with its answers, under the
// step that raised it (T3's approval row); a settled one is one line with the answer and undo.
function decisionLine(b) {
  const open = b.state === "open";
  const n = h("div", `dln dl-${b.type}${open ? " open" : " settled"}`);
  n.dataset.block = b.id;
  const label = b.type === "review" ? "Review" : b.type === "fail" ? "Failed" : "Question";
  if (open) {
    n.append(h("span", `st-ic st-${b.type}`), h("span", "dl-k", b.type === "review" ? "Review waiting" : label));
    if (b.type === "review") n.append(h("span", "dl-t", verdictLine(b)));
    else n.append(h("span", "dl-t", G.topicOf(b)));
    n.append(h("span", "sp"));
    if (b.type === "ask") n.append(h("span", "muted", "answer below ↓"));
    else {
      const active = keyBlock() === b;
      G.optionsOf(b).forEach((o, i) => { const x = btn(`dlb${i === 0 ? " pri" : ""}`, o.replace(/…$/, ""), { act: "choose", block: b.id, i }); if (active) x.title = `Alt+${i + 1}`; n.append(x); });
      if (b.type === "review") n.append(btn("plink", "Open review", { open: `review/${b.tid}` }));
    }
    return n;
  }
  n.append(h("span", "check", "✓"), h("span", "dl-k", label), h("span", "dl-t", b.type === "review" ? verdictLine(b) : G.topicOf(b)), h("span", "dl-a", G.settledText(b)), h("span", "sp"), h("time", "ts", hhmm(b.answeredAt ?? b.at)));
  if (G.canUndo(b)) n.append(btn("btn quiet sm", "Undo", { act: "undo", block: b.id }));
  return n;
}
// Main's answer for the person (R10): one line; its question, answer and reason when opened.
function selfLine(b) {
  const key = `self:${b.id}`;
  const open = OPEN.has(key);
  const box = h("div", `selfl${open ? " open" : ""}`);
  box.dataset.block = b.id;
  const head = btn("tl-h", "", { fold: key });
  head.append(h("span", "tl-i self-i", "◆"), h("span", "tl-t", `Main answered ${b.tid}'s question`), b.state === "reconsidered" ? h("span", "muted", "· you reopened it") : h("span", "muted", `· ${G.plain(b.answer).slice(0, 60)}`), h("span", "chev", "›"));
  box.append(head);
  if (open) {
    const qa = h("div", "qa");
    qa.append(h("div", "qa-l", `${b.tid} asked`), md(b.question, "prose qa-v"), h("div", "qa-l", "Main answered"), md(b.answer, "prose qa-v strong"), h("div", "qa-l", "Because"), md(b.reason, "prose qa-v muted"));
    box.append(qa);
    if (b.state !== "reconsidered" && !G.ended(E.tickets[b.tid])) { const f = h("div", "self-f"); f.append(btn("btn quiet sm", "Reconsider", { act: "reconsider", block: b.id })); box.append(f); }
  }
  return box;
}
// A settled decision of a Ticket as Main records it: one line and a link to the Ticket, never the answers (R16).
function noticeLine(b) {
  const n = btn("nl", "", { tview: b.tid });
  n.dataset.block = b.id;
  n.append(h("span", "check", "✓"), h("b", "", b.tid), h("span", "nl-t", `${G.topicOf(b)} · ${G.settledText(b).replace(/^You /, "you ")}`), h("span", "go", "→"));
  return n;
}

function finalNode(it) {
  const box = h("div", "row assistant final");
  box.append(rich(h("div", "prose"), it.row.text));
  const f = h("div", "row-foot"); f.append(h("time", "ts", clockOf(it.at))); box.append(f);
  return box;
}

// One conversation, drawn turn by turn. conv: "main" or a Ticket id. live: the conversation's newest turn is running,
// and `now` says what it is doing.
export function conversation(conv, items, { live = false, now = "" } = {}) {
  const level = VIS.level;
  const col = h("div", `col conv lv-${level}`);
  const turns = turnsOf(items);
  turns.forEach((turn, n) => {
    const running = live && n === turns.length - 1 && !turn.final;
    if (turn.user) {
      const row = turn.user.row;
      if (conv !== "main" && !row.tag) row.tag = "from Main";
      col.append(rowNode(row, {}));
    }
    const work = turn.items.filter((it) => WORK.has(it.kind));
    const steps = work.some((it) => it.kind !== "report");
    const fkey = `fold:${conv}:${turn.key}`;
    if (running) {
      const w = h("div", `worked live${OPEN.has(fkey) && level !== "zen" ? " open" : ""}`);
      const head = btn("wk-h", "", { fold: fkey });
      head.append(h("span", "wdot"), h("span", "wk-t", `Working for ${duration(G.atOf(E.sim) - turn.start)}`), h("span", "chev", "›"));
      w.append(head);
      if (now) w.append(h("div", "wk-now", now));
      if (OPEN.has(fkey) && level !== "zen") w.append(foldBody(turn, conv, level));
      col.append(w);
    } else if (steps && level !== "zen") {
      const open = OPEN.has(fkey);
      const w = h("div", `worked${open ? " open" : ""}`);
      const head = btn("wk-h", "", { fold: fkey });
      head.append(h("span", "wk-t", `Worked for ${duration(turn.end - turn.start)}`), h("span", "chev", "›"));
      w.append(head);
      if (open) w.append(foldBody(turn, conv, level));
      col.append(w);
    } else if (!steps && level !== "zen" && level !== "none") {
      // A turn with no steps (a report, the end of a Ticket) shows its reports as quiet lines; there is nothing to fold.
      for (const it of work) col.append(reportLine(it.row));
    }
    // What the person must see, at every level: errors, decisions, Main's answers for them, the decisions they settled.
    col.append(...errorLines(turn, conv));
    for (const it of turn.items) {
      if (it.kind === "decision") col.append(decisionLine(it.b));
      else if (it.kind === "self") col.append(selfLine(it.b));
      else if (it.kind === "notice") col.append(noticeLine(it.b));
      else if (it.kind === "stop") col.append(stopLine(it.row));
      else if (it.kind === "divider") col.append(h("div", "divl", it.row.text));
    }
    if (turn.final) col.append(finalNode(turn.final));
  });
  if (!items.length) col.append(h("div", "empty-note", conv === "main" ? "Main is listening. Tell it what to work on." : "Nothing yet."));
  return col;
}
function stopLine(row) {
  const n = h("div", "stopl");
  n.append(h("span", "badge", /Dropped/.test(row.text) ? "DROPPED" : "DONE"), h("span", "muted", row.text), h("span", "sp"), h("time", "ts", clockOf(row.at)));
  return n;
}

// ---------------------------------------------------------------------------------------------------------------------
// an Executor's session: its turns, and at its foot the question drawer and the composer, as Main's
export function sessionParts(t) {
  const body = conversation(t.id, execItems(t), { live: G.live(t), now: G.nowLine(t) });
  const b = G.openOf(t.id);
  if (G.ended(t)) return { body, composer: null, composerKey: `${t.id}|ended` };
  const box = h("div", "composer");
  if (b?.type === "ask") box.append(questionDrawer(b));
  const key = `direct:${t.id}`;
  const cin = h("div", "cin");
  const ta = h("textarea"); ta.rows = 1; ta.dataset.draft = key; ta.value = U.drafts[key] ?? "";
  // T3: with an approval or question waiting, typing answers it ("Send a message to decline and redirect").
  ta.placeholder = !b ? "Message Executor…" : b.type === "ask" ? "Or answer in your own words…" : b.type === "review" ? "Or send it back with a note…" : "Or retry with instructions…";
  cin.append(ta, btn("send", "Send", b ? { act: "send-decision", block: b.id, tid: t.id } : { act: "send-direct", tid: t.id }));
  box.append(cin);
  return { body, composer: box, composerKey: `${t.id}|${b?.id}|${b?.rev}|${keyBlock()?.id}` };
}
// T3's question drawer: the question above the composer, its answers numbered, Alt+1…n.
function questionDrawer(b) {
  const d = h("div", "qdrawer");
  d.dataset.block = b.id;
  const hd = h("div", "qd-h");
  hd.append(h("span", "st-ic st-ask"), h("span", "qd-k", b.reopened ? "Reconsidering" : "Question"), h("span", "sp"), h("time", "ts", hhmm(b.at)));
  d.append(hd);
  if (b.context || b.why) {
    const key = `ctx:${b.id}`;
    const more = btn("qd-more", OPEN.has(key) ? "less context" : "context", { fold: key });
    if (OPEN.has(key)) { if (b.context) d.append(md(b.context, "prose qd-ctx")); if (b.why) d.append(md(b.why, "prose qd-ctx muted")); }
    hd.insertBefore(more, hd.children[2]);
  }
  d.append(md(b.question, "prose qd-q"));
  const opts = h("div", "qd-opts");
  b.options.forEach((o, i) => { const x = btn("qd-o", "", { act: "choose", block: b.id, i }); x.append(h("span", "n", String(i + 1)), h("span", "", o)); if (keyBlock() === b) x.append(kbd("Alt", String(i + 1))); opts.append(x); });
  d.append(opts);
  return d;
}

// Main's conversation, and the line above its composer: what waits for the person, as links (T3's attention group).
export function mainParts() { return conversation("main", mainItems()); }
export function attention(open) {
  if (!open.length) return [];
  return open.slice(0, 3).map((b) => {
    const x = btn("attn-l", "", { tview: b.tid });
    x.append(h("span", `st-ic st-${b.type}`), h("b", "", b.tid), h("span", "attn-t", b.type === "review" ? `review: ${verdictLine(b)}` : b.type === "fail" ? `failed: ${G.topicOf(b)}` : G.topicOf(b)), h("span", "go", "open →"));
    return x;
  }).concat(open.length > 3 ? [h("div", "attn-more muted", `and ${open.length - 3} more in Needs you`)] : []);
}
