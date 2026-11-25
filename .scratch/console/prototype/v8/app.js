// Pivot console prototype v8: a header with boards, a tiled board, the global Main chat as a right sidebar, and one
// global footer line. v7 drew a Ticket's question or review inline in its session transcript, at its place in time,
// with the answers inside the block; the Dashboard and the Needs you board keep it as a card, and the Ticket view
// (only one Ticket's panes) shows it in its session. v8 adds maximize and minimize to every pane and to Main.
// Chat and Executor sessions are drawn by Pivot's own renderer (renderer/*.js copied from packages/host); rich.js adds
// tables, Mermaid through Pele, Ticket chips and pane links. Everything else here is the prototype: fake data, a
// simulated clock, tiling, floating windows and keys.

import { buildRows, toggleFold, defaultLevel, abbreviate } from "./renderer/model.js";
import { renderRows } from "./renderer/transcript.js";
import { renderRichInto, drawDiagram, linkify } from "./renderer/rich.js";
import { BASE, MAIN_MODEL, HOSTS, TICKETS, MAIN_SCRIPT, FILES, IMAGES, DIFFS, DIAGRAMS, MODELS, SKILLS, NEW_TICKET_STEPS } from "./data.js";

const $ = (sel, root = document) => root.querySelector(sel);
const h = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text !== undefined) n.textContent = text; return n; };
const GAP = 6;
const MIN = 60000;
const atOf = (sim) => BASE + Math.round(sim * MIN);
const clockOf = (ms) => { const d = new Date(ms); return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`; };
const hhmm = (sim) => clockOf(atOf(sim));
const params = new URLSearchParams(location.search);

// ---------------------------------------------------------------------------------------------------------------------
// state
const S = {
  sim: 0, speed: Number(params.get("speed") || 1), playing: params.get("pause") !== "1",
  tickets: {}, main: [], mainRev: 0, blocks: {}, nextId: 1, mainScript: 0, created: 0,
  boards: [
    { id: "dash", label: "Dashboard", kind: "dash" },
    { id: "central", label: "central", host: "central" },
    { id: "node", label: "node", host: "node" },
    { id: "needs", label: "Needs you", kind: "needs" },
  ],
  ws: { central: { order: [], focus: null }, node: { order: [], focus: null }, needs: { order: [], focus: null }, ticket: { order: [], focus: null } },
  // Ticket view: a mode over one Ticket's panes, drawn as one temporary tab. `prev` is the board Back returns to.
  tv: null, prev: null, pprev: null, tvClosed: new Set(),
  // `full`: the maximized pane of the board in view. `sideMax`: Main fills the window. A board's minimized panes are
  // in its `ws.min`, in the order they left; they keep their place in `ws.order`, so restoring puts them back there.
  cur: params.get("board") || "central", ratio: {}, full: null, sideMax: false, leader: false, float: {},
  panes: {}, phone: false, framed: params.get("view") === "phone", pview: params.get("pview") || "main", phoneFront: {},
  side: params.get("side") !== "0", sideW: Number(params.get("sidew") || 420), sideFocus: false,
  cardReply: null, direct: {}, folds: new Map(), cards: new Map(), diagrams: { ...DIAGRAMS },
  filter: params.get("filter") || "all", help: false, toc: null, tocAt: {}, menu: null, win: null,
  // The open decisions, flippable from Settings: see the README.
  set: { footer: "global", tabs: "auto", cmdKey: "both", send: "enter" },
};
const nid = () => `e${S.nextId++}`;
const boardOf = (id) => id === "ticket" ? (S.tv ? { id: "ticket", label: S.tv, kind: "ticket" } : null) : S.boards.find((b) => b.id === id);

// ---------------------------------------------------------------------------------------------------------------------
// simulation
function pushMain(entry, at) { S.main.push({ type: "entry", entry: { id: nid(), at: atOf(at), role: "main", ...entry } }); S.mainRev++; }
function mainSays(text, at) { pushMain({ kind: "assistant", text, ...MAIN_MODEL }, at); }
function mainCalls(calls, at) {
  for (const [tool, args, result] of calls) {
    const callId = nid();
    pushMain({ kind: "tool_call", tool, args: JSON.stringify(args), callId }, at);
    pushMain({ kind: "tool_result", tool, text: result, callId }, at);
  }
}
function pushBlock(block, at) {
  const b = { id: nid(), at, rev: 0, state: "open", ...block };
  S.blocks[b.id] = b;
  S.main.push({ type: "block", id: b.id });
  S.mainRev++;
  return b;
}
function bump(b) { b.rev++; S.mainRev++; S.tickets[b.tid] && S.tickets[b.tid].rev++; }

function startTicket(id, def, at) {
  S.tickets[id] = { id, def, state: "running", entries: [], term: [], rev: 0, steps: def.steps, ptr: 0, nextAt: at + def.steps[0][0], blocked: null, block: null, doneAt: null };
  // Host boards are automatic: a Ticket's session joins its host's board when it starts.
  const ws = S.ws[def.host];
  if (ws && !ws.order.includes(`session/${id}`)) { ws.order.push(`session/${id}`); ws.focus ??= `session/${id}`; }
}
function exec(t, entry, at) {
  const e = { id: nid(), at: atOf(at), role: "executor", ...entry };
  if (e.kind === "report") e.text = e.text.replace("[report ticket]", `[report ticket ${t.id}]`);
  t.entries.push(e); t.rev++;
}
function setState(t, state) { t.state = state; if (state === "done") t.doneAt = S.sim; t.rev++; S.mainRev++; }

function apply(t, act, at) {
  if (act.e) {
    let callId;
    for (const entry of act.e) {
      if (entry.kind === "tool_call") callId = nid();
      exec(t, entry.kind.startsWith("tool_") ? { ...entry, callId } : entry, at);
    }
  }
  if (act.term) { for (const text of act.term) t.term.push({ at, text }); t.rev++; }
  const asked = (q) => { exec(t, { kind: "report", text: `[report ticket] state: attention; reply in thread\nQuestion: ${q}` }, at); return t.entries.at(-1).id; };
  // The question's report entry is where its decision block is drawn in the session transcript.
  if (act.ask) { const entryId = asked(act.ask.question); t.block = pushBlock({ type: "ask", tid: t.id, entryId, ...act.ask }, at); t.blocked = "ask"; setState(t, "question"); toastNeeds(t); }
  if (act.review) {
    t.block = pushBlock({ type: "review", tid: t.id, ...act.review }, at);
    exec(t, { kind: "verdict", text: t.block.id }, at);
    t.blocked = "review"; setState(t, "review"); toastNeeds(t);
  }
  if (act.self) {
    asked(act.self.question);
    pushBlock({ type: "self", tid: t.id, ...act.self }, at);
    exec(t, { kind: "user", tag: "from Main", text: `Main answered: ${act.self.answer.replace(/\*/g, "")}` }, at);
    toast(`Main answered ${t.id}'s question for you`, "self");
  }
  if (act.done) { exec(t, { kind: "stop", text: "Done · reported ready, nothing left to judge" }, at); setState(t, "done"); t.steps = []; mainSays(act.done, at); }
}

function tickTicket(t) {
  while (!t.blocked && t.ptr < t.steps.length && S.sim >= t.nextAt) {
    const at = t.nextAt;
    apply(t, t.steps[t.ptr][1], at);
    t.ptr++;
    if (!t.blocked && t.ptr < t.steps.length) t.nextAt = at + t.steps[t.ptr][0];
  }
}
function resumeTicket(t, steps) {
  if (steps) { t.steps = steps; t.ptr = 0; }
  t.blocked = null; t.block = null;
  if (t.ptr < t.steps.length) t.nextAt = S.sim + t.steps[t.ptr][0];
  setState(t, "running");
}

function tick() {
  while (S.mainScript < MAIN_SCRIPT.length && S.sim >= MAIN_SCRIPT[S.mainScript][0]) {
    const [at, act] = MAIN_SCRIPT[S.mainScript++];
    if (act.user) pushMain({ kind: "user", text: act.user }, at);
    if (act.mainCalls) mainCalls(act.mainCalls, at);
    if (act.main) mainSays(act.main, at);
  }
  for (const [id, def] of Object.entries(TICKETS)) if (!S.tickets[id] && S.sim >= def.start) startTicket(id, def, def.start);
  for (const t of Object.values(S.tickets)) tickTicket(t);
}

// ---------------------------------------------------------------------------------------------------------------------
// a person's actions. A decision answered anywhere (a Ticket's pane, the Ticket view, the dashboard, the Needs you
// board) is the same block, so it closes everywhere at once.
const allBlocks = () => S.main.filter((i) => i.type === "block").map((i) => S.blocks[i.id]);
const openBlocks = () => allBlocks().filter((b) => b.state === "open" && b.type !== "self");
const activeBlock = () => openBlocks()[0] ?? null;
const reviewsOf = (tid) => allBlocks().filter((b) => b.type === "review" && b.tid === tid);
// A Ticket's decision: its newest question or review, open or settled.
const decisionOf = (tid) => allBlocks().filter((b) => b.tid === tid && b.type !== "self").at(-1) ?? null;
const openOf = (tid) => { const b = decisionOf(tid); return b?.state === "open" ? b : null; };
// The decision Alt+1…9 answers: the one of the Ticket in view (Ticket view or focused pane), else the oldest open.
function keyBlock() {
  const tid = S.cur === "ticket" ? S.tv : S.cur === "dash" ? null : focusedTicket();
  return (tid && openOf(tid)) || activeBlock();
}
const topicOf = (b) => b.topic ?? (b.reopened ? `reconsider: ${b.question}` : b.question);

function answerAsk(b, choice) {
  const t = S.tickets[b.tid];
  b.state = "answered"; b.choice = choice; b.answeredAt = S.sim; bump(b);
  if (b.reopened) {
    const same = choice === b.mainAnswer;
    mainSays(same ? `Kept my answer for ${b.tid}.` : `Told ${b.tid}'s Executor to switch to your answer: *${choice}*. Work done on my answer may be redone.`, S.sim);
    exec(t, { kind: "user", tag: "from Main", text: same ? "The person kept Main's answer." : `The person reconsidered: ${choice}. Switch to it.` }, S.sim);
    if (t.blocked === "ask" && t.block === b) resumeTicket(t);
    return;
  }
  mainSays(`Passed your answer to ${b.tid}'s Executor: *${choice}*.`, S.sim);
  exec(t, { kind: "user", tag: "from Main", text: `The person answered: ${choice}.` }, S.sim);
  resumeTicket(t);
}
function closeReview(b) {
  const t = S.tickets[b.tid];
  b.state = "closed"; b.answeredAt = S.sim; bump(b);
  exec(t, { kind: "stop", text: "Closed as done by you" }, S.sim);
  b.stopEntry = t.entries.at(-1);
  setState(t, "done"); t.blocked = null; t.steps = [];
  mainSays(t.def.done, S.sim);
}
function sendBack(b, reason) {
  const t = S.tickets[b.tid];
  b.state = "sent back"; b.reason = reason; b.answeredAt = S.sim; bump(b);
  mainSays(`Sent ${b.tid} back to its Executor: ${reason}`, S.sim);
  exec(t, { kind: "user", tag: "from Main", text: `Sent back by the person: ${reason}` }, S.sim);
  resumeTicket(t, t.def.sendBack);
}
function reconsider(b) {
  const t = S.tickets[b.tid];
  b.state = "reconsidered"; bump(b);
  exec(t, { kind: "report", text: `[report ticket ${b.tid}] state: attention; reply in thread\nQuestion (reopened by you): ${b.question}` }, S.sim);
  const entryId = t.entries.at(-1).id;
  const ask = pushBlock({ type: "ask", tid: b.tid, reopened: true, entryId, mainAnswer: plain(b.answer), topic: `reconsider Main's answer`, question: b.question, context: `You reopened the answer Main gave for you at ${hhmm(b.at)}.`, why: `Main's answer was: ${b.answer} Its reason: ${b.reason}`, options: [plain(b.answer), ...b.alternatives] }, S.sim);
  if (t.state !== "done") { t.blocked = "ask"; t.block = ask; setState(t, "question"); }
  openTicketView(b.tid);
}
// Undo puts an answered decision back to open: the Executor is told to hold, and the card opens again everywhere.
// Only the Ticket's newest decision can be undone, and not once a question's Ticket has finished.
function canUndo(b) {
  if (b.type === "self" || b.state === "open" || decisionOf(b.tid) !== b) return false;
  return b.type === "review" || S.tickets[b.tid].state !== "done";
}
function undo(b) {
  if (!canUndo(b)) return;
  const t = S.tickets[b.tid];
  const was = settledText(b).replace(/^You /, "your ");
  if (b.stopEntry) { t.entries = t.entries.filter((e) => e !== b.stopEntry); b.stopEntry = null; t.doneAt = null; }
  else exec(t, { kind: "user", tag: "from Main", text: "The person took their answer back. Hold until they answer again." }, S.sim);
  b.state = "open"; b.dismissed = false; delete b.choice; delete b.reason; delete b.answeredAt; bump(b);
  t.blocked = b.type; t.block = b;
  if (b.type === "review") { t.steps = []; t.ptr = 0; }
  setState(t, b.type === "ask" ? "question" : "review");
  mainSays(`You took back ${was} on ${b.tid}. I told its Executor to hold.`, S.sim);
}
const plain = (md) => md.replace(/\*\*?/g, "").replace(/:\s*$/, "").trim();

function act(b, i, scope) {
  if (!b || b.state !== "open") return;
  if (b.type === "ask") answerAsk(b, b.options[i]);
  else if (b.type === "review") {
    if (i === 0) closeReview(b);
    else if (i === 1) return startCardReply(b, "sendback", scope);
  }
  if (S.cardReply?.id === b.id) S.cardReply = null;
  render();
}
// "Answer in words" and "Send back…" open a box inside the card itself, where the person already is.
function startCardReply(b, mode, scope) {
  S.cardReply = { id: b.id, mode, text: mode === "sendback" ? b.sendBack || "" : "" };
  render();
  const box = replyBox(b.id, scope);
  if (box) { box.focus(); box.setSelectionRange(box.value.length, box.value.length); }
}
// The same card can be drawn on a board that is not in view; pick the box the person can see, in `scope` first.
function replyBox(id, scope) {
  const seen = [...document.querySelectorAll(`[data-creply="${id}"]`)].filter((el) => !el.closest(".hidden, [hidden]"));
  return seen.find((el) => scope?.contains(el)) ?? seen[0] ?? null;
}
function nextNeeds() {
  const open = openBlocks();
  if (!open.length) { toast("Nothing needs you"); return; }
  const i = open.findIndex((b) => b.tid === S.tv);
  openTicketView(open[(i + 1) % open.length].tid);
}
function submitCardReply(id, text) {
  text = text.trim();
  const b = S.blocks[id];
  if (!text || b?.state !== "open") return;
  S.cardReply = null;
  if (b.type === "review") sendBack(b, text); else answerAsk(b, text);
}
function sendMain(text) {
  text = text.trim();
  if (!text) return;
  pushMain({ kind: "user", text }, S.sim);
  const tid = text.match(/\bT-\d{3}\b/)?.[0];
  if (tid && S.tickets[tid]) {
    exec(S.tickets[tid], { kind: "user", tag: "from Main", text: `From the person, through Main: ${text}` }, S.sim);
    mainSays(`Passed to ${tid}'s Executor with the Ticket attached.`, S.sim);
  } else mainSays("Noted. I'll apply it to the open Tickets where it fits.", S.sim);
}
function sendDirect(tid, text) {
  text = text.trim();
  if (!text) return;
  const t = S.tickets[tid];
  exec(t, { kind: "user", tag: "you · direct", text }, S.sim);
  exec(t, { kind: "assistant", text: "Understood. I'll take that into account for the rest of this Ticket.", model: "anthropic/claude-sonnet-5-5" }, S.sim);
  mainSays(`You wrote to ${tid}'s Executor directly. I was not in the loop, so I won't weigh or remember it.`, S.sim);
}
function createTicket({ title, brief, host }) {
  const id = `T-${110 + S.created++}`;
  const def = { title, host, start: S.sim, cwd: `~/.pivot/agent/tickets/${id}/work`, files: [], steps: NEW_TICKET_STEPS(brief || title), done: `${id} is done.` };
  pushMain({ kind: "user", text: `New Ticket: ${title}` }, S.sim);
  mainCalls([["create_ticket", { title, host }, `${id} created`]], S.sim);
  mainSays(`${id} is on it, on ${host} · ${HOSTS[host]}.`, S.sim);
  startTicket(id, def, S.sim);
  tick();
  return id;
}

// ---------------------------------------------------------------------------------------------------------------------
// panes
const KIND = {
  session: "session", diff: "diff", term: "terminal", file: "file", image: "image", mermaid: "diagram", review: "review", card: "needs you",
};
function paneExists(kind, arg) {
  if (kind === "session" || kind === "term") return !!S.tickets[arg];
  if (kind === "review") return reviewsOf(arg).length > 0;
  if (kind === "diff") return !!DIFFS[arg];
  if (kind === "file") return !!FILES[arg];
  if (kind === "image") return !!IMAGES[arg];
  if (kind === "mermaid") return !!S.diagrams[arg];
  if (kind === "card") return !!S.blocks[arg];
  return false;
}
function ticketOf(p) {
  if (["session", "term", "diff", "review"].includes(p.kind)) return p.arg;
  if (p.kind === "file") return FILES[p.arg]?.tid;
  if (p.kind === "image") return IMAGES[p.arg]?.tid;
  if (p.kind === "card") return S.blocks[p.arg]?.tid;
  return null;
}
const curWs = () => S.ws[S.cur] ?? null;

function getPane(id) {
  if (S.panes[id]) return S.panes[id];
  const [kind, ...rest] = id.split("/");
  const node = h("section", `pane pane-${kind} enter`);
  node.dataset.pane = id;
  node.innerHTML = `<header class="ph"></header><div class="pbar"></div><div class="pdec" hidden></div><div class="pb"></div><footer class="pf"></footer>`;
  const p = { id, kind, arg: rest.join("/"), node, key: "", scroll: true };
  S.panes[id] = p;
  $("#ws").append(node);
  requestAnimationFrame(() => requestAnimationFrame(() => node.classList.remove("enter")));
  const body = $(".pb", node);
  body.addEventListener("scroll", () => { p.scroll = body.scrollHeight - body.scrollTop - body.clientHeight < 40; if (kind === "session") updateJump(p); });
  return p;
}
// A pane opens on the board in view; from the dashboard it opens on its Ticket's host board.
function targetBoard(spec) {
  if (S.ws[S.cur]) return S.cur;
  const [kind, ...rest] = spec.split("/");
  const tid = ticketOf({ kind, arg: rest.join("/") });
  return S.tickets[tid]?.def.host ?? "central";
}
function openPane(spec, board) {
  const [kind, ...rest] = spec.split("/");
  if (!paneExists(kind, rest.join("/"))) { toast(`${spec}: nothing there yet`); return; }
  board ??= targetBoard(spec);
  if (S.cur !== board) goBoard(board, false);
  const ws = S.ws[board];
  if (!ws.order.includes(spec)) ws.order.push(spec);
  S.full = null; S.sideFocus = false; S.sideMax = false;
  const m = minOf(ws).indexOf(spec);
  if (m >= 0) ws.min.splice(m, 1);
  ws.focus = spec;
  if (S.phone) { S.pview = board; S.phoneFront[board] = spec; }
  const p = getPane(spec);
  p.node.classList.remove("flash"); void p.node.offsetWidth; p.node.classList.add("flash");
  render();
}
// ---------------------------------------------------------------------------------------------------------------------
// Ticket view: only one Ticket's panes, auto-tiled, its decision card on top. A mode, not a saved board: it is built
// from what the Ticket has each time it opens, shows as one temporary tab, and Back (Esc) returns to `prev`.
// A Ticket Main has announced but whose Executor has not started yet has no panes: its view shows only the header
// until it starts, then syncTv adds its session.
function ticketPanes(tid) {
  const t = S.tickets[tid];
  if (!t) return [];
  const text = t.entries.map((e) => `${e.text ?? ""} ${e.args ?? ""}`).join(" ") + (t.state === "done" ? t.def.done ?? "" : "");
  const refs = new Set([...text.matchAll(/pane:([a-z]+\/[\w.-]+)/g)].map((m) => m[1]));
  const edited = t.entries.some((e) => e.kind === "tool_call" && /edit|write/.test(e.tool));
  const out = [`session/${tid}`];
  if (reviewsOf(tid).length) out.push(`review/${tid}`);
  if (DIFFS[tid] && (edited || reviewsOf(tid).length || refs.has(`diff/${tid}`))) out.push(`diff/${tid}`);
  if (t.term.length) out.push(`term/${tid}`);
  for (const [, id] of t.def.files) out.push(`file/${id}`);
  for (const [id, f] of Object.entries(FILES)) if (f.tid === tid && refs.has(`file/${id}`) && !out.includes(`file/${id}`)) out.push(`file/${id}`);
  for (const [id, im] of Object.entries(IMAGES)) if (im.tid === tid && refs.has(`image/${id}`)) out.push(`image/${id}`);
  return out.filter((id) => !S.tvClosed.has(id));
}
// New panes the Ticket gains while its view is open (a diff, a terminal, an image) join it; closed ones stay closed.
function syncTv() {
  if (!S.tv) return;
  const ws = S.ws.ticket;
  for (const id of ticketPanes(S.tv)) if (!ws.order.includes(id)) ws.order.push(id);
}
function openTicketView(tid) {
  if (!S.tickets[tid] && !TICKETS[tid]) return;
  if (S.cur !== "ticket") S.prev = S.cur;
  if (S.phone && S.pview !== "ticket") S.pprev = S.pview;
  if (S.tv !== tid) { leaveTv(); S.tv = tid; S.tvClosed = new Set(); S.ws.ticket.order = ticketPanes(tid); }
  S.ws.ticket.focus = `session/${tid}`;
  S.cur = "ticket"; S.full = null; S.sideMax = false; S.menu = null; S.sideFocus = false; S.toc = null;
  if (S.phone) { S.pview = "ticket"; S.phoneFront.ticket = `session/${tid}`; }
  render();
  const p = S.panes[`session/${tid}`];
  if (p && $(".inline-dec.open", p.node)) revealDecision(p);
  else { const strip = $("#tvbar .blk"); strip?.classList.remove("flash"); void strip?.offsetWidth; strip?.classList.add("flash"); }
}
function leaveTv() {
  const ws = S.ws.ticket;
  for (const id of [...ws.order]) dropPane(ws, id);
  S.tv = null;
}
function closeTicketView() {
  if (!S.tv) return;
  leaveTv();
  S.cur = S.prev && boardOf(S.prev) ? S.prev : "dash";
  if (S.phone) S.pview = S.pprev && S.pprev !== "ticket" ? S.pprev : "main";
  S.cardReply = null; S.full = null;
  render();
}
function dropPane(ws, id) {
  const i = ws.order.indexOf(id);
  if (i < 0) return;
  ws.order.splice(i, 1);
  if (S.full === id) S.full = null;
  const m = minOf(ws).indexOf(id);
  if (m >= 0) ws.min.splice(m, 1);
  if (ws.focus === id) ws.focus = shown(ws).at(Math.max(0, Math.min(i, shown(ws).length) - 1)) ?? null;
  delete S.float[id];
  if (S.toc === id) S.toc = null;
  const p = S.panes[id];
  if (p && !Object.values(S.ws).some((w) => w.order.includes(id))) {
    p.node.classList.add("leaving");
    setTimeout(() => { p.node.remove(); delete S.panes[id]; }, 180);
  }
}
function closePane(id) { const ws = curWs(); if (ws && id) { if (S.cur === "ticket") S.tvClosed.add(id); dropPane(ws, id); render(); } }
function toggleFloat(id) {
  if (!id) return;
  if (S.float[id]) delete S.float[id];
  else {
    const area = $("#ws").getBoundingClientRect();
    const n = Object.keys(S.float).length;
    S.float[id] = { x: Math.round(area.width * 0.22) + n * 24, y: Math.round(area.height * 0.12) + n * 24, w: Math.round(area.width * 0.56), h: Math.round(area.height * 0.66) };
  }
  render();
}
// Maximize: the pane fills the board area (Main stays); again, Esc or ` f restores the tiling as it was.
function toggleMax(id) {
  if (!id) return;
  const ws = curWs();
  if (ws) { const m = minOf(ws).indexOf(id); if (m >= 0) ws.min.splice(m, 1); ws.focus = id; }
  S.full = S.full === id ? null : id;
  S.sideMax = false; S.sideFocus = false; S.menu = null;
  render();
}
// Minimize: the pane leaves the tiling for a chip in the strip under the board; the rest re-tile around the gap.
function minimize(id) {
  const ws = curWs();
  if (!ws || !id || !ws.order.includes(id) || minOf(ws).includes(id)) return;
  ws.min.push(id);
  if (S.full === id) S.full = null;
  if (S.toc === id) S.toc = null;
  if (ws.focus === id) { const rest = shown(ws); const i = ws.order.indexOf(id); ws.focus = rest.filter((x) => ws.order.indexOf(x) < i).at(-1) ?? rest[0] ?? null; }
  S.menu = null;
  render();
}
function restore(id) {
  const ws = curWs();
  const m = ws ? minOf(ws).indexOf(id) : -1;
  if (m < 0) return;
  ws.min.splice(m, 1);
  ws.focus = id; S.full = null; S.sideFocus = false;
  render();
  const p = S.panes[id];
  if (!p) return;
  p.node.classList.remove("flash"); void p.node.offsetWidth; p.node.classList.add("flash");
  if (p.kind === "session" && $(".inline-dec.open", p.node)) revealDecision(p);
}
function toggleSideMax() {
  S.sideMax = !S.sideMax;
  if (S.sideMax) { S.side = true; S.sideFocus = true; }
  side.key = ""; S.menu = null;
  render();
}
// The Needs you board holds one card pane per open card; a card closed anywhere leaves it.
function syncNeeds() {
  const ws = S.ws.needs;
  for (const id of [...ws.order]) if (id.startsWith("card/") && S.blocks[id.slice(5)]?.state !== "open") dropPane(ws, id);
  for (const b of openBlocks()) { const id = `card/${b.id}`; if (!ws.order.includes(id)) { ws.order.push(id); ws.focus ??= id; } }
}

// ---------------------------------------------------------------------------------------------------------------------
// layout: dwindle. Each pane takes its share of what is left, so the newest pane lands bottom-right.
function rects(order, W, H, gap = GAP) {
  const out = {};
  let free = { x: 0, y: 0, w: W, h: H };
  order.forEach((id, i) => {
    if (i === order.length - 1) { out[id] = free; return; }
    const r = S.ratio[id] ?? 0.5;
    if (free.w >= free.h * 1.1) {
      const w1 = Math.round((free.w - gap) * r);
      out[id] = { x: free.x, y: free.y, w: w1, h: free.h };
      free = { x: free.x + w1 + gap, y: free.y, w: free.w - w1 - gap, h: free.h };
    } else {
      const h1 = Math.round((free.h - gap) * r);
      out[id] = { x: free.x, y: free.y, w: free.w, h: h1 };
      free = { x: free.x, y: free.y + h1 + gap, w: free.w, h: free.h - h1 - gap };
    }
  });
  return out;
}
const minOf = (ws) => (ws.min ??= []);
const shown = (ws) => ws.order.filter((id) => !minOf(ws).includes(id));
const tiled = (ws) => shown(ws).filter((id) => !S.float[id]);

function layout() {
  const area = $("#ws").getBoundingClientRect();
  const ws = curWs();
  const W = area.width, H = area.height;
  let rs = {};
  if (ws) {
    if (S.phone) { const f = S.phoneFront[S.cur]; if (f && ws.order.includes(f)) rs = { [f]: { x: 0, y: 0, w: W, h: H } }; }
    else if (S.full && ws.order.includes(S.full)) rs = { [S.full]: { x: 0, y: 0, w: W, h: H } };
    else {
      rs = rects(tiled(ws), W, H);
      for (const id of shown(ws)) if (S.float[id]) rs[id] = S.float[id];
    }
  }
  for (const p of Object.values(S.panes)) {
    const r = rs[p.id];
    const floating = !!(r && S.float[p.id] && !S.phone && S.full !== p.id);
    p.node.classList.toggle("hidden", !r);
    p.node.classList.toggle("floating", floating);
    p.node.classList.toggle("focus", !S.phone && !S.sideFocus && ws?.focus === p.id && shown(ws).length > 1);
    p.node.classList.toggle("max", !S.phone && S.full === p.id);
    if (r) Object.assign(p.node.style, { left: `${r.x}px`, top: `${r.y}px`, width: `${r.w}px`, height: `${r.h}px` });
  }
  const empty = $("#ws > .ws-empty");
  const none = !!ws && shown(ws).length === 0;
  const queued = S.cur === "ticket" && S.tv && !S.tickets[S.tv] ? TICKETS[S.tv] : null;
  const msg = ws?.order.length ? "Every pane on this board is minimized. Click a chip below to bring one back." : queued ? `${S.tv} is queued on ${queued.host}: its Executor starts at ${hhmm(Math.ceil(queued.start))}, and its session opens here then.` : S.cur === "needs" ? "Nothing needs you right now." : "No panes on this board. Panes open from what is said in Main, or from the command entry (⌘K).";
  if (none && !empty) $("#ws").append(h("div", "ws-empty", msg));
  else if (none && empty.textContent !== msg) empty.textContent = msg;
  if (!none && empty) empty.remove();
}

// ---------------------------------------------------------------------------------------------------------------------
// rendering helpers
const chipState = (tid) => `st-${S.tickets[tid]?.state ?? "queued"}`;
const richOpts = { chip: chipState, diagramId: (src) => { const id = `d${hash(src)}`; if (!S.diagrams[id]) S.diagrams[id] = { title: "Diagram from the Main chat", source: src }; return id; } };
function hash(text) { let x = 5381; for (let i = 0; i < text.length; i++) x = (x * 33 + text.charCodeAt(i)) >>> 0; return x.toString(36); }
function rich(node, text) { renderRichInto(node, text, richOpts); return node; }
function md(text, cls = "prose") { return rich(h("div", cls), text); }
// A Ticket chip opens the Ticket view, wherever it is drawn.
function chip(tid) { const c = h("button", `tchip ${chipState(tid)}`); c.dataset.tview = tid; c.title = `Open ${tid}'s view`; c.append(h("span", "dot"), tid); return c; }
function link(label, open) { const b = h("button", "plink", label); b.dataset.open = open; return b; }
function btn(cls, label, data) { const b = h("button", cls, label); Object.assign(b.dataset, data); return b; }
function kbd(...keys) { const k = h("span", "keys"); for (const key of keys) k.append(h("kbd", "", key)); return k; }
function seg(name, value, options) {
  const box = h("div", "seg");
  for (const [v, label] of options) box.append(btn(v === value ? "on" : "", label, { seg: name, v }));
  return box;
}
function stateLabel(t) { return { running: "running", question: "needs you", review: "needs you · review", done: "done", queued: "queued" }[t?.state] ?? ""; }
// Simulated token use: what the entries would have cost, so the footers have a number that grows.
const W_TOK = { assistant: 38000, thinking: 14000, tool_call: 6000, tool_result: 22000, user: 4000, report: 3000 };
function tokens(t) { let n = 0; for (const e of t.entries) n += W_TOK[e.kind] ?? 0; return n + t.term.length * 900; }
const elapsed = (t) => Math.max(0, Math.round((t.doneAt ?? S.sim) - t.def.start));
const cost = (t) => tokens(t) / 1e6 * 3.4;

// Pane header, DreamCoder anatomy: close / minimize / maximize / float / menu on the left, a breadcrumb title on the
// right, a colour band per pane type. syncHead keeps the maximize button and the maximized tag current.
function head(p, crumbs, extra = []) {
  const ph = $(".ph", p.node);
  ph.replaceChildren();
  const ctl = h("div", "ph-c");
  if (S.phone) ctl.append(S.cur === "ticket" ? btn("back", "‹ Back", { act: "tv-back" }) : btn("back", "‹ Main", { act: "phone-back" }));
  else {
    ctl.append(btn("wc close", "", { act: "close", tip: "Close (` q)" }), btn("wc min", "", { act: "min", tip: "Minimize (` z)" }), btn("wc max", "", { act: "max", tip: "Maximize (` f)" }), btn("wc float", "", { act: "float", tip: S.float[p.id] ? "Return to tiles (` w)" : "Float (` w)" }), btn("wc menu", "⋯", { act: "menu", tip: "Pane menu" }));
    for (const b of ctl.children) b.title = b.dataset.tip;
  }
  const mid = h("div", "ph-x");
  mid.append(...extra);
  const crumb = h("div", "crumb");
  crumbs.forEach((c, i) => {
    if (i) crumb.append(h("span", "sl", "/"));
    crumb.append(typeof c === "string" ? h("span", i === crumbs.length - 1 ? "ttl" : "cr", c) : c);
  });
  ph.append(ctl, mid, crumb);
}
function syncHead(p) {
  const ctl = $(".ph-c", p.node);
  if (!ctl || S.phone) return;
  const max = S.full === p.id;
  if (ctl.dataset.max === String(max)) return;
  ctl.dataset.max = String(max);
  const b = $(".wc.max", ctl);
  if (b) { b.classList.toggle("on", max); b.title = max ? "Restore (` f or Esc)" : "Maximize (` f)"; }
  $(".maxtag", p.node)?.remove();
  if (max) { const tag = btn("maxtag", "", { act: "max" }); tag.title = "Restore the tiling (Esc)"; tag.append(h("span", "", "maximized"), h("kbd", "", "Esc")); ctl.after(tag); }
}
function bar(p, ...nodes) { const b = $(".pbar", p.node); b.replaceChildren(...nodes); b.hidden = nodes.length === 0; }
function foot(p, ...nodes) { const f = $(".pf", p.node); f.replaceChildren(...nodes); f.hidden = nodes.length === 0; }
function stick(p, fn) {
  const body = $(".pb", p.node);
  const keep = p.scroll;
  const top = body.scrollTop;
  fn(body);
  if (keep) body.scrollTop = body.scrollHeight; else body.scrollTop = top;
}
const lastRows = new Map();
function convOptions(conv) {
  if (!S.folds.has(conv)) S.folds.set(conv, new Map());
  if (!S.cards.has(conv)) S.cards.set(conv, new Map());
  const overrides = S.folds.get(conv);
  return {
    overrides, cards: S.cards.get(conv),
    onCard: (id, open) => S.cards.get(conv).set(id, open),
    onToggle: (key, role, kind) => { const row = lastRows.get(conv)?.find((r) => r.key === key); overrides.set(key, toggleFold(overrides.get(key) ?? defaultLevel(row?.kind ?? kind, role))); if (conv === "main") S.mainRev++; else S.tickets[conv].rev++; render(); },
  };
}
function rowNode(row, opts) {
  const node = renderRows([row], opts).firstElementChild;
  if (row.kind === "assistant") rich($(".prose", node), row.text);
  else if (row.kind === "user") linkify($(".bubble", node) ?? node, chipState);
  else if (row.kind === "report") linkify(node, chipState);
  return node;
}

// ---------------------------------------------------------------------------------------------------------------------
// Main sidebar: the one global conversation, on every board
const mainNodes = new Map();
const side = { id: "main", kind: "main", node: $("#side"), key: "", scroll: true };
$(".pb", side.node).addEventListener("scroll", (e) => { const b = e.currentTarget; side.scroll = b.scrollHeight - b.scrollTop - b.clientHeight < 40; });

function mainRows(entries) {
  const { rows, runningRowId } = buildRows(entries, { role: "main" });
  lastRows.set("main", [...(lastRows.get("main") ?? []).filter((r) => !rows.includes(r)), ...rows]);
  const opts = { ...convOptions("main"), runningRowId };
  return rows.map((row) => {
    const level = opts.overrides.get(row.key) ?? defaultLevel(row.kind, row.role);
    const key = `main|${row.key}|${level}|${row.items?.length ?? 0}|${row.items?.map((i) => i.status).join("") ?? ""}|${row.id === runningRowId}|${(row.text ?? "").length}`;
    if (mainNodes.has(key)) return mainNodes.get(key);
    const node = rowNode(row, opts);
    mainNodes.set(key, node);
    return node;
  });
}

function critTable(b) {
  const tbl = h("div", "table-wrap crit");
  const table = h("table");
  table.innerHTML = "<thead><tr><th>Criterion</th><th>Verdict</th><th>Evidence</th></tr></thead>";
  const tb = h("tbody");
  for (const [c, v, ev, flag] of b.criteria) {
    const tr = h("tr", flag ? "flag" : "");
    const tdE = h("td"); rich(tdE, ev);
    if (flag) tdE.append(h("div", "flag-note", `⚠ Marked ${v}, but the evidence says otherwise.`));
    tr.append(h("td", "", c), h("td", `verdict v-${v}`, v), tdE);
    tb.append(tr);
  }
  table.append(tb); tbl.append(table);
  return tbl;
}
const settledText = (b) => b.state === "answered" ? `You chose: ${b.choice}` : b.state === "closed" ? "You closed it as done" : b.state === "sent back" ? `You sent it back: ${b.reason}` : "You reopened Main's answer";

// The decision card, inform first, then judge. It is drawn where the person is: pinned in the Ticket's own pane
// ("pane"), on top of the Ticket view ("view"), as a Needs you pane ("card"). Main answered-for-you cards ("self") stay
// in the Main chat. Only the card Alt+1…9 answers (keyBlock) shows the keys, so a key never means two things.
function buildBlock(b, where = "side") {
  const active = where !== "side" && keyBlock() === b;
  const t = S.tickets[b.tid];
  const status = b.type === "self" ? "" : b.state === "open" ? " open" : " settled";
  const node = h("div", `blk blk-${b.type}${status}${active ? " active" : ""} at-${where}`);
  node.dataset.block = b.id;
  const hd = h("div", "blk-h");
  const kindText = b.type === "self" ? "Main answered for you" : b.type === "review" ? "Needs you · review" : b.reopened ? "Needs you · reconsidering" : "Needs you · question";
  hd.append(h("span", "blk-k", kindText), chip(b.tid), h("span", "blk-title", where === "pane" || where === "view" || where === "inline" ? topicOf(b) : t?.def.title ?? ""), h("span", "sp"));
  if (where === "pane") hd.append(h("span", "pinned", "pinned"));
  hd.append(h("time", "ts", hhmm(b.at)));
  node.append(hd);

  if (b.type === "self") {
    const qa = h("div", "qa");
    qa.append(h("div", "qa-l", `${b.tid} asked`), md(b.question, "prose qa-v"), h("div", "qa-l", "Main answered"), md(b.answer, "prose qa-v strong"), h("div", "qa-l", "Because"), md(b.reason, "prose qa-v muted"));
    node.append(qa);
    const f = h("div", "blk-f");
    if (b.state === "reconsidered") f.append(h("span", "muted", "You reopened this answer: it is in "), chip(b.tid));
    else {
      f.append(h("span", "muted", "Not sent to you."));
      if (t?.state !== "done") f.append(btn("btn quiet", "Reconsider", { act: "reconsider", block: b.id }));
    }
    node.append(f);
    return node;
  }
  if (b.type === "ask") {
    if (b.context) node.append(md(b.context, "prose inform"));
    if (b.why) node.append(md(b.why, "prose why"));
    node.append(md(`**${b.question}**`, "prose ask-q"));
  } else {
    node.append(md(b.summary, "prose inform"));
    node.append(critTable(b));
  }
  const opts = h("div", "opts");
  const labels = b.type === "ask" ? b.options : ["Close as done", "Send back…"];
  labels.forEach((label, i) => {
    const o = btn("opt", "", { act: "choose", block: b.id, i });
    o.append(h("span", "n", String(i + 1)), h("span", "ol", label));
    if (active) o.append(kbd("Alt", String(i + 1)));
    opts.append(o);
  });
  node.append(opts);
  if (S.cardReply?.id === b.id) node.append(cardReplyBox(b));
  const f = h("div", "blk-f");
  if (b.type === "ask") f.append(btn("btn quiet", "Answer in words", { act: "words", block: b.id }));
  else { f.append(link("Open diff", `diff/${b.tid}`), link("review", `review/${b.tid}`)); if (active) f.append(kbd("Alt", "D")); }
  if (where === "card") f.append(btn("plink", `Open ${b.tid}`, { tview: b.tid }));
  if (active) f.append(h("span", "hint", b.type === "ask" ? `Alt+1…${b.options.length} to choose` : "Alt+1 close · Alt+2 send back"));
  node.append(f);
  return node;
}
function cardReplyBox(b) {
  const box = h("div", "creply");
  box.append(h("div", "cr-l", S.cardReply.mode === "sendback" ? `Send ${b.tid} back · what is missing?` : `Answer ${b.tid} in your words`));
  const cin = h("div", "cin");
  const ta = h("textarea"); ta.rows = 2; ta.dataset.creply = b.id; ta.value = S.cardReply.text ?? "";
  cin.append(ta, btn("send", "Send", { act: "creply-send", block: b.id }), btn("ib", "×", { act: "creply-cancel" }));
  box.append(cin);
  return box;
}
// After it is answered the card collapses to one line, with undo, until it is dismissed.
function decisionBar(b) {
  const n = h("div", "dbar settled");
  n.dataset.block = b.id;
  n.append(h("span", "check", "✓"), chip(b.tid), h("span", "db-t", topicOf(b)), h("span", "db-a", settledText(b)), h("span", "sp"), h("time", "ts", hhmm(b.answeredAt ?? b.at)));
  if (canUndo(b)) n.append(btn("btn quiet sm", "Undo", { act: "undo", block: b.id }));
  const x = btn("ib", "×", { act: "dismiss", block: b.id }); x.title = "Hide this line";
  n.append(x);
  return n;
}
// A second pane of the same Ticket on the same board gets the open card as one line, the answers still in reach.
function compactBar(b, fullIn) {
  const n = h("div", "dbar open");
  n.dataset.block = b.id;
  n.append(h("span", "dot"), h("span", "db-k", b.type === "review" ? "review" : "needs you"), h("span", "db-t", topicOf(b)));
  (b.type === "ask" ? b.options : ["Close as done", "Send back…"]).forEach((label, i) => { const o = btn("dopt", "", { act: "choose", block: b.id, i }); o.append(h("span", "n", String(i + 1)), label); n.append(o); });
  n.append(h("span", "sp"), btn("plink", fullIn.startsWith("session/") ? "answer in the session ↖" : `full card in ${KIND[fullIn.split("/")[0]]} ↖`, { focuspane: fullIn }));
  return n;
}
// In the Main chat a decision is one line: who needs you and about what, and a link to the Ticket view.
function noticeNode(b) {
  const open = b.state === "open";
  const n = btn(`notice${open ? " open" : ""}`, "", { tview: b.tid });
  n.dataset.block = b.id;
  const text = open ? `needs you: ${topicOf(b)}` : `${topicOf(b)} · ${settledText(b).replace(/^You /, "you ")}`;
  n.title = `${b.tid} ${text}`;
  n.append(open ? h("span", "dot") : h("span", "check", "✓"), h("b", "", b.tid), h("span", "nt", text), h("span", "sp"), h("time", "ts", hhmm(open ? b.at : b.answeredAt ?? b.at)), h("span", "go", "open →"));
  return n;
}
function blockNode(b) {
  const self = b.type === "self";
  const key = `blk|${b.id}|${b.rev}|${self ? S.tickets[b.tid]?.state : "notice"}`;
  if (!mainNodes.has(key)) mainNodes.set(key, self ? buildBlock(b, "side") : noticeNode(b));
  return mainNodes.get(key);
}

function renderSide() {
  const p = side;
  const open = openBlocks();
  document.body.classList.toggle("side-closed", !S.side);
  document.body.classList.toggle("side-max", S.side && S.sideMax && !S.phone);
  if (!S.side && !S.phone) return;
  if (S.phone && S.pview !== "main") return;
  const key = `${S.mainRev}|${S.filter}|${S.phone}|${S.sideFocus}|${S.sideMax}`;
  if (p.key === key) return;
  p.key = key;
  const ph = $(".ph", p.node);
  // Main's window buttons: minimize is the sidebar's collapse, maximize fills the window with Main.
  const ctl = h("div", "ph-c");
  if (!S.phone) {
    const mn = btn("wc min", "", { act: "side" }); mn.title = "Minimize: hide the Main sidebar (` z or ` s)";
    const mx = btn(`wc max${S.sideMax ? " on" : ""}`, "", { act: "side-max" }); mx.title = S.sideMax ? "Restore (` f or Esc)" : "Maximize: Main fills the window (` f)";
    ctl.append(mn, mx);
  }
  const t = h("div", "crumb side-t");
  t.append(h("span", "logo", "◆"), h("span", "ttl", "Main"), h("span", "cr", "one conversation, every board"));
  const right = h("div", "ph-x");
  right.append(seg("filter", S.filter, [["all", "All"], ["needs", open.length ? `Needs you · ${open.length}` : "Needs you"]]));
  const tag = [];
  if (S.sideMax && !S.phone) { const x = btn("maxtag", "", { act: "side-max" }); x.title = "Restore the boards (Esc)"; x.append(h("span", "", "maximized"), h("kbd", "", "Esc")); tag.push(x); }
  ph.replaceChildren(ctl, ...tag, t, right);
  // pinned: the open decisions as links to their Ticket views, never as cards
  if (open.length && S.filter === "all") {
    const pins = open.map((b) => { const x = btn("pin", "", { tview: b.tid }); x.title = topicOf(b); x.append(h("span", "dot"), `${b.tid} ${b.type === "review" ? "review" : "question"}`); return x; });
    bar(p, h("span", "pin-l", `Needs you (${open.length})`), ...pins);
  } else bar(p);
  stick(p, (body) => {
    let col = $(".col", body);
    if (!col) { col = h("div", "col"); body.append(col); }
    const nodes = [];
    if (S.filter === "needs") {
      if (!open.length) nodes.push(h("div", "empty-note", "Nothing needs you right now."));
      for (const b of open) nodes.push(blockNode(b));
      const selfs = allBlocks().filter((b) => b.type === "self");
      if (selfs.length) { nodes.push(h("div", "divider-l", "Main answered for you")); for (const b of selfs) nodes.push(blockNode(b)); }
    } else {
      let run = [];
      const flush = () => { if (run.length) nodes.push(...mainRows(run)); run = []; };
      for (const item of S.main) {
        if (item.type === "entry") { run.push(item.entry); continue; }
        flush();
        nodes.push(blockNode(S.blocks[item.id]));
      }
      flush();
      if (!S.main.length) nodes.push(h("div", "empty-note", "Main is listening. Tell it what to work on."));
    }
    col.replaceChildren(...nodes);
  });
  const f = $(".pf", p.node);
  if (!$("#main-input", f)) f.innerHTML = `<div class="composer"><div class="cin"><textarea id="main-input" rows="1" placeholder="Message Main…"></textarea><button class="send" data-act="send-main">Send</button></div></div>`;
}
function showSide() { S.side = true; S.sideFocus = true; if (S.phone) S.pview = "main"; side.key = ""; }

// ---------------------------------------------------------------------------------------------------------------------
// where a decision shows on a board: inline in the Ticket's session transcript when its session is open, else the
// full card pinned in its next pane (review, diff, the rest); a one-line bar in that Ticket's other panes. In the
// Ticket view it is in the session too, and on top of the view only when the session pane is closed.
const PRI = { session: 0, review: 1, diff: 2, term: 3, file: 4, image: 5 };
function slotRoles(ws) {
  const roles = {};
  if (!ws || S.cur === "ticket") return roles;
  const ids = S.phone ? [S.phoneFront[S.cur]].filter(Boolean) : ws.order;
  const best = {};
  for (const id of ids) {
    const p = S.panes[id]; const tid = p && p.kind !== "card" ? ticketOf(p) : null;
    if (!tid) continue;
    if (!best[tid] || PRI[p.kind] < PRI[S.panes[best[tid]].kind]) best[tid] = id;
  }
  for (const id of ids) { const p = S.panes[id]; const tid = p && p.kind !== "card" ? ticketOf(p) : null; if (tid) roles[id] = best[tid] === id ? (p.kind === "session" ? "inline" : "full") : `compact:${best[tid]}`; }
  return roles;
}
function renderSlot(p, role) {
  const b = role && role !== "inline" ? decisionOf(ticketOf(p)) : null;
  const show = b && (b.state === "open" || (role === "full" && !b.dismissed));
  const key = show ? `${b.id}|${b.rev}|${role}|${keyBlock() === b}|${S.cardReply?.id === b.id ? S.cardReply.mode : ""}|${S.phone}|${canUndo(b)}` : "";
  if (p.dkey === key) return;
  p.dkey = key;
  const slot = $(".pdec", p.node);
  slot.hidden = !show;
  slot.classList.toggle("settled", !!show && b.state !== "open");
  if (!show) { slot.replaceChildren(); return; }
  slot.replaceChildren(b.state !== "open" ? decisionBar(b) : role === "full" ? buildBlock(b, "pane") : compactBar(b, role.slice(8)));
}
// The Ticket view's own header: back, what the Ticket is doing, and its decision card on top of the panes only when
// the session (where the decision is inline) is not shown.
function renderTv() {
  const bar0 = $("#tvbar");
  bar0.hidden = S.cur !== "ticket" || !S.tv;
  if (bar0.hidden) { renderTv.key = ""; return; }
  const t = S.tickets[S.tv] ?? { id: S.tv, def: TICKETS[S.tv], rev: -1, state: "queued", entries: [], term: [] };
  const b = decisionOf(t.id);
  const sess = `session/${t.id}`;
  const inSession = S.phone ? S.phoneFront.ticket === sess : S.ws.ticket.order.includes(sess);
  const key = `${t.id}|${t.rev}|${b?.id}|${b?.rev}|${keyBlock() === b}|${b && S.cardReply?.id === b.id ? S.cardReply.mode : ""}|${S.phone}|${Math.floor(S.sim)}|${S.prev}|${inSession}`;
  if (renderTv.key === key) return;
  renderTv.key = key;
  const top = h("div", "tv-h");
  const back = btn("tv-back", "", { act: "tv-back" });
  back.append(h("span", "", `‹ ${boardOf(S.prev)?.label ?? "Back"}`));
  if (!S.phone) back.append(kbd("Esc"));
  const st = h("span", `pst ${chipState(t.id)}`); st.append(h("span", "dot"), stateLabel(t));
  top.append(back, chip(t.id), h("span", "tv-t", t.def.title), st, h("span", "fm", `${t.def.host} · ${HOSTS[t.def.host]}`), h("span", "fm", `${elapsed(t)} min`), h("span", "fm", `${abbreviate(tokens(t))} tok`), h("span", "sp"), h("span", "muted tv-only", "only this Ticket"));
  const nodes = [top];
  if (b && !inSession && (b.state === "open" || !b.dismissed)) {
    const dec = h("div", `tv-dec${b.state === "open" ? "" : " settled"}`);
    dec.append(b.state === "open" ? buildBlock(b, "view") : decisionBar(b));
    nodes.push(dec);
  }
  bar0.replaceChildren(...nodes);
}

// ---------------------------------------------------------------------------------------------------------------------
// Executor session: Pivot's rows, each in a block with a kind band and its time; an event timeline in the footer
function band(row) {
  if (row.kind === "user") return row.tag === "you · direct" ? ["direct", "You · direct"] : ["inst", "Main instruction"];
  if (row.kind === "assistant") return ["exec", "Executor"];
  if (row.kind === "steps") return ["tool", "Tools"];
  if (row.kind === "thought") return ["thought", "Thought"];
  if (row.kind === "report") return row.reportState === "attention" ? ["ask", "Question"] : ["report", "Report"];
  if (row.kind === "verdict") return ["verdict", "Review verdict"];
  if (row.kind === "stop") return ["stop", "Stop"];
  return null;
}
const HIGHLIGHT = new Set(["inst", "direct", "ask", "report", "verdict", "stop"]);
function verdictBody(b, withState = true) {
  const box = h("div", "kb-body verdict-b");
  const met = b.criteria.filter((c) => c[1] === "met").length;
  const flagged = b.criteria.filter((c) => c[3]).length;
  const line = h("div", "vline");
  line.append(h("span", "v-met", `${met}/${b.criteria.length} met`));
  if (flagged) line.append(h("span", "v-flag", `⚠ ${flagged} flagged`));
  if (withState) line.append(h("span", "muted", b.state === "open" ? "· waiting for you" : `· ${settledText(b).replace(/^You /, "you ")}`));
  box.append(line);
  for (const [c, v, , flag] of b.criteria) { const r = h("div", `vrow${flag ? " flag" : ""}`); r.append(h("span", `verdict v-${v}`, flag ? "met ⚠" : v), h("span", "", c)); box.append(r); }
  return box;
}
function verdictSummary(t) {
  const b = reviewsOf(t.id).at(-1);
  if (!b) return null;
  const met = b.criteria.filter((c) => c[1] === "met").length;
  const flagged = b.criteria.filter((c) => c[3]).length;
  return `review ${met}/${b.criteria.length} met${flagged ? ` ⚠${flagged}` : ""} · ${b.state === "open" ? "waiting" : b.state}`;
}
// A Ticket's question or review sits in its transcript at its place in time: a question at its report row, a review
// at its verdict row. Open, it is the full decision with its answers; answered, it shows the answer, with undo.
function inlineDecision(b, row) {
  if (b.state === "open") {
    const node = buildBlock(b, "inline");
    node.classList.add("inline-dec");
    node.dataset.key = row.key;
    return node;
  }
  const box = h("div", `kb ${b.type === "review" ? "kb-verdict" : "kb-ask"} inline-dec settled`);
  box.dataset.key = row.key; box.dataset.block = b.id;
  const bh = h("div", "kb-h");
  bh.append(h("span", "kb-k", b.type === "review" ? "Review verdict" : b.reopened ? "Question · reconsidered" : "Question"), h("span", "sp"));
  if (b.type === "review") bh.append(link("review", `review/${b.tid}`));
  bh.append(h("time", "kb-t", clockOf(row.at)));
  box.append(bh, b.type === "review" ? verdictBody(b, false) : md(`**${b.question}**`, "prose kb-body"));
  const ans = h("div", "dec-ans");
  ans.append(h("span", "check", "✓"), h("span", "db-a", settledText(b)), h("time", "ts", hhmm(b.answeredAt ?? b.at)), h("span", "sp"));
  if (canUndo(b)) ans.append(btn("btn quiet sm", "Undo", { act: "undo", block: b.id }));
  box.append(ans);
  return box;
}
function sessionRows(t) {
  const { rows, runningRowId } = buildRows(t.entries, { role: "executor" });
  lastRows.set(t.id, rows);
  const opts = { ...convOptions(t.id), runningRowId };
  const asks = new Map(allBlocks().filter((b) => b.tid === t.id && b.type === "ask" && b.entryId).map((b) => [b.entryId, b]));
  const out = [];
  for (const row of rows) {
    const dec = row.kind === "verdict" ? S.blocks[row.text] : asks.get(row.id);
    if (dec) { out.push(inlineDecision(dec, row)); continue; }
    const bd = band(row);
    if (!bd) { out.push(rowNode(row, opts)); continue; }
    const box = h("div", `kb kb-${bd[0]}`);
    box.dataset.key = row.key;
    const bh = h("div", "kb-h");
    bh.append(h("span", "kb-k", bd[1]), h("span", "sp"));
    if (row.kind === "verdict" || (row.kind === "report" && row.reportState === "ready" && reviewsOf(t.id).length)) bh.append(link("review", `review/${t.id}`));
    if (row.kind === "steps" || row.kind === "assistant") bh.append(btn("kb-a", "view", { act: "fold", key: row.key, kind: row.kind }));
    bh.append(h("time", "kb-t", clockOf(row.at)));
    let inner;
    if (row.kind === "verdict") inner = verdictBody(S.blocks[row.text]);
    else if (row.kind === "stop") { inner = h("div", "kb-body stop-b"); inner.append(h("span", "badge", t.state === "done" ? "DONE" : "STOPPED"), h("span", "", row.text)); }
    else inner = rowNode(row, opts);
    box.append(bh, inner);
    out.push(box);
  }
  return { rows, out };
}
function timeline(p, t, rows) {
  const marks = rows.map((r) => ({ r, b: band(r) })).filter((x) => x.b);
  const hi = marks.filter((x) => HIGHLIGHT.has(x.b[0]));
  // A Ticket that waits or is done is drawn to its last event, so the strip is not mostly empty waiting time.
  const end = t.state === "running" ? S.sim : (rows.at(-1) ? (rows.at(-1).at - BASE) / MIN : S.sim);
  const t0 = atOf(t.def.start), t1 = Math.max(atOf(end), t0 + MIN);
  const box = h("div", "toc");
  const hd = h("div", "toc-h");
  const idx = Math.min(S.tocAt[p.id] ?? hi.length - 1, hi.length - 1);
  hd.append(h("span", "toc-k", "Timeline"), h("span", "sp"), btn("ib", "▲", { act: "toc-prev" }), btn("ib", "▼", { act: "toc-next" }), h("span", "muted", `${idx + 1}/${hi.length} highlights`), btn("ib", "×", { act: "toc" }));
  const strip = h("div", "toc-strip");
  for (const { r, b } of marks) {
    const s = h("button", `tick k-${b[0]}`);
    s.style.left = `${((r.at - t0) / (t1 - t0)) * 100}%`;
    s.dataset.toc = r.key; s.title = `${b[1]} · ${clockOf(r.at)}`;
    strip.append(s);
  }
  const scale = h("div", "toc-scale");
  scale.append(h("span", "", "0m"), h("span", "", `${Math.round((t1 - t0) / MIN / 2)}m`), h("span", "", `${Math.round((t1 - t0) / MIN)}m`));
  const list = h("div", "toc-list");
  hi.forEach(({ r, b }, i) => {
    const it = btn(`toc-i${i === idx ? " on" : ""}`, "", { toc: r.key, tocI: i });
    const title = r.kind === "verdict" ? verdictSummary(t) : r.kind === "report" ? (r.reportBody || r.text).split("\n")[0] : r.text;
    it.append(h("span", `dot k-${b[0]}`), h("span", "toc-tt", (title ?? "").replace(/^Brief: /, "").slice(0, 64)), h("span", "toc-kk", b[1]), h("time", "ts", clockOf(r.at)));
    list.append(it);
  });
  box.append(hd, strip, scale, list);
  return { box, hi };
}
function renderSession(p) {
  const t = S.tickets[p.arg];
  const d = S.direct[t.id] ?? "off";
  const toc = S.toc === p.id;
  const key = `${t.rev}|${d}|${S.phone}|${toc}|${S.tocAt[p.id]}|${S.float[p.id] ? 1 : 0}|${keyBlock()?.id}|${S.cardReply ? `${S.cardReply.id}:${S.cardReply.mode}` : ""}`;
  if (p.key === key) return;
  p.key = key;
  head(p, [chip(t.id), "session"], [h("span", "ph-sub", t.def.title)]);
  const links = [];
  if (DIFFS[t.id]) links.push(link("diff", `diff/${t.id}`));
  links.push(link("terminal", `term/${t.id}`));
  if (reviewsOf(t.id).length) links.push(link("review", `review/${t.id}`));
  for (const [label, id] of t.def.files) links.push(link(label, `file/${id}`));
  bar(p, h("span", "bar-l", `${t.def.host} · ${HOSTS[t.def.host]}`), ...links, h("span", "sp"), h("span", "mono muted", t.def.cwd));
  let rows;
  stick(p, (body) => {
    let box = $(".rows", body);
    if (!box) { box = h("div", "rows"); body.append(box); }
    const r = sessionRows(t);
    rows = r.rows;
    box.replaceChildren(...r.out);
    if (t.state === "running" && t.steps.length && t.ptr < t.steps.length) { const w = h("div", "working"); w.append(h("span", "wdot"), "working"); box.append(w); }
  });
  $(".toc", p.node)?.remove();
  if (toc) p.node.append(timeline(p, t, rows).box);
  // pane footer: status, elapsed, tokens, review verdict summary
  const st = h("span", `pst ${chipState(t.id)}`); st.append(h("span", "dot"), t.state === "review" ? "needs you" : stateLabel(t));
  const v = verdictSummary(t);
  const tl = btn(`fbtn${toc ? " on" : ""}`, "▤ timeline", { act: "toc" }); tl.title = "Event timeline (` o)";
  const line = h("div", "pline");
  line.append(st, h("span", "fm", `${elapsed(t)} min`), h("span", "fm", `${abbreviate(tokens(t))} tok`));
  if (v) line.append(h("span", `fm vs${/⚠/.test(v) ? " warnc" : ""}`, v));
  // The decision is inline, so a pane scrolled up gets a footer chip that jumps to the open one (updateJump shows it).
  const jump = btn("fbtn needs-jump", "needs you ↓", { act: "jump-need" }); jump.hidden = true; jump.title = "Jump to the question that needs you";
  line.append(h("span", "sp"), jump, tl);
  const parts = [line];
  if (d === "off") foot(p, ...parts);
  else {
    const row = h("div", "direct");
    if (d === "warn") row.append(h("span", "warn-t", "Last resort: this skips Main, so Main neither weighs nor remembers it."), h("span", "sp"), btn("btn warn", "Open anyway", { act: "direct-open", tid: t.id }), btn("btn quiet", "Cancel", { act: "direct-off", tid: t.id }));
    else {
      const cin = h("div", "cin");
      const ta = h("textarea"); ta.rows = 1; ta.placeholder = `Direct to ${t.id}'s Executor (Main bypassed)…`; ta.dataset.direct = t.id;
      cin.append(ta, btn("send", "Send", { act: "send-direct", tid: t.id }), btn("ib", "×", { act: "direct-off", tid: t.id }));
      row.append(cin);
    }
    foot(p, row, ...parts);
  }
  updateJump(p);
}
function updateJump(p) {
  const j = $(".needs-jump", p.node);
  if (!j) return;
  const n = $(".inline-dec.open", p.node);
  const body = $(".pb", p.node);
  let dir = "";
  // the answers are what the person needs to reach: the chip shows while they are out of view
  if (n && body.clientHeight) {
    const a = ($(".opts", n) ?? n).getBoundingClientRect(), r = n.getBoundingClientRect(), v = body.getBoundingClientRect();
    if (a.top > v.bottom - 20) dir = "↓"; else if (r.bottom < v.top + 20) dir = "↑";
  }
  j.hidden = !dir;
  if (dir && j.textContent !== `needs you ${dir}`) j.textContent = `needs you ${dir}`;
}
// Scroll the pane so the open decision is in view (its bottom at the pane's bottom), and flash it.
function revealDecision(p) {
  const n = $(".inline-dec.open", p.node);
  if (!n) return;
  const body = $(".pb", p.node);
  const r = n.getBoundingClientRect(), v = body.getBoundingClientRect();
  const delta = r.height > v.height ? r.top - v.top - 8 : r.bottom - v.bottom + 8;
  body.scrollTo({ top: body.scrollTop + delta, behavior: S.ff ? "auto" : "smooth" });
  n.classList.remove("flash"); void n.offsetWidth; n.classList.add("flash");
}
// Scroll only the pane's own body to a node: scrollIntoView would also scroll the overflow-hidden pane and board
// around it, which shifts their contents out of place.
function scrollBodyTo(body, node, where) {
  const r = node.getBoundingClientRect(), v = body.getBoundingClientRect();
  const delta = where === "center" ? r.top + r.height / 2 - (v.top + v.height / 2) : r.top - v.top;
  body.scrollTo({ top: body.scrollTop + delta, behavior: "smooth" });
}
function scrollToKey(p, key) {
  const node = p.node.querySelector(`.rows > [data-key="${key}"]`);
  if (!node) return;
  p.scroll = false;
  scrollBodyTo($(".pb", p.node), node, "center");
  node.classList.remove("flash"); void node.offsetWidth; node.classList.add("flash");
}

// ---------------------------------------------------------------------------------------------------------------------
// review: Pivot's criteria and verdicts for one Ticket, every round
function renderReview(p) {
  const t = S.tickets[p.arg];
  const rounds = reviewsOf(t.id);
  const key = `${t.rev}|${rounds.map((b) => b.rev).join()}|${S.phone}`;
  if (p.key === key) return;
  p.key = key;
  head(p, [chip(t.id), "review"], [h("span", "ph-sub", t.def.title)]);
  bar(p, h("span", "bar-l", "Criteria and verdicts"), h("span", "muted", `${rounds.length} round${rounds.length > 1 ? "s" : ""}`), h("span", "sp"), ...(DIFFS[t.id] ? [link("diff", `diff/${t.id}`)] : []), link("session", `session/${t.id}`));
  const body = $(".pb", p.node);
  const col = h("div", "col");
  [...rounds].reverse().forEach((b, i) => {
    const sec = h("div", `round${b.state === "open" ? " open" : ""}`);
    const rh = h("div", "round-h");
    rh.append(h("span", "blk-k", `Round ${rounds.length - i}`), h("time", "ts", hhmm(b.at)), h("span", "sp"), h("span", b.state === "open" ? "warnc" : "muted", b.state === "open" ? "waiting for you" : settledText(b)));
    sec.append(rh, md(b.summary, "prose inform"), critTable(b));
    col.append(sec);
  });
  body.replaceChildren(col);
  const b = rounds.at(-1);
  foot(p, h("span", "muted", b?.state === "open" ? "Waiting for you: answer in the session, the Dashboard or Needs you." : t.state === "done" ? "Closed as done." : "No review waiting."));
}
function renderCard(p) {
  const b = S.blocks[p.arg];
  const key = `${b.rev}|${S.phone}|${keyBlock() === b}|${S.cardReply?.id === b.id ? S.cardReply.mode : ""}`;
  if (p.key === key) return;
  p.key = key;
  head(p, [chip(b.tid), "needs you"], [h("span", "ph-sub", S.tickets[b.tid]?.def.title ?? "")]);
  bar(p);
  const col = h("div", "col");
  col.append(buildBlock(b, "card"));
  $(".pb", p.node).replaceChildren(col);
  foot(p, h("span", "muted", `The same question sits in ${b.tid}'s session and on the dashboard.`));
}

// ---------------------------------------------------------------------------------------------------------------------
// diff, terminal, file, image, mermaid (v4, with the v5 header)
const viewed = new Set();
function renderDiff(p) {
  const files = DIFFS[p.arg];
  const t = S.tickets[p.arg];
  const b = t?.block?.type === "review" && t.block.state === "open" ? t.block : null;
  const key = `${t?.rev}|${[...viewed].join()}|${S.phone}|${b?.id}`;
  if (p.key === key) return;
  p.key = key;
  let add = 0, del = 0;
  for (const f of files) for (const hk of f.hunks) for (const l of hk.lines) { if (l[0] === "+") add++; if (l[0] === "-") del++; }
  head(p, [chip(p.arg), "diff"], [h("span", "ph-sub", `${files.length} file${files.length > 1 ? "s" : ""}`)]);
  const stats = h("span", "dstat"); stats.append(h("span", "add", `+${add}`), " ", h("span", "del", `−${del}`));
  const seen = files.filter((f) => viewed.has(`${p.arg}:${f.path}`)).length;
  bar(p, stats, h("span", "muted", `${seen}/${files.length} viewed`), h("span", "sp"), ...files.map((f) => btn("plink mono", f.path.split("/").pop(), { jump: f.path })));
  const body = $(".pb", p.node);
  body.replaceChildren();
  for (const f of files) {
    const sec = h("div", "dfile"); sec.dataset.path = f.path;
    const fh = h("div", "dfh");
    let a = 0, d = 0; for (const hk of f.hunks) for (const l of hk.lines) { if (l[0] === "+") a++; if (l[0] === "-") d++; }
    const cb = h("label", "viewed"); const input = h("input"); input.type = "checkbox"; input.checked = viewed.has(`${p.arg}:${f.path}`); input.dataset.viewed = `${p.arg}:${f.path}`; cb.append(input, " viewed");
    const name = h("span", "mono", f.path); name.title = f.path;
    fh.append(name, h("span", "sp"), h("span", "add", `+${a}`), h("span", "del", `−${d}`), cb);
    sec.append(fh);
    if (!input.checked) {
      const tbl = h("div", "dcode");
      for (const hk of f.hunks) {
        tbl.append(h("div", "dl hunk", `@@ -${hk.old} +${hk.new} @@`));
        let o = hk.old, n = hk.new;
        for (const l of hk.lines) {
          const sign = l[0], code = l.slice(1);
          const row = h("div", `dl ${sign === "+" ? "a" : sign === "-" ? "d" : ""}`);
          row.append(h("span", "ln", sign === "+" ? "" : String(o)), h("span", "ln", sign === "-" ? "" : String(n)), h("span", "sg", sign === " " ? "" : sign === "-" ? "−" : "+"), h("span", "cd", code));
          if (sign !== "+") o++; if (sign !== "-") n++;
          tbl.append(row);
        }
      }
      sec.append(tbl);
    }
    body.append(sec);
  }
  foot(p, h("span", "muted", b ? "Waiting for your review: answer it in this Ticket's session." : t?.state === "done" ? "Closed as done." : "No review pending."));
}
function renderTerm(p) {
  const t = S.tickets[p.arg];
  const key = `${t.term.length}|${t.state}|${S.phone}`;
  if (p.key === key) return;
  p.key = key;
  const live = t.state === "running" && t.steps.length > 0 && t.ptr < t.steps.length;
  head(p, [chip(t.id), "terminal"], [h("span", "ph-sub", "read-only")]);
  bar(p, h("span", "mono muted", t.def.cwd), h("span", "sp"), h("span", `tstate ${live ? "on" : ""}`, live ? "running" : "idle"));
  stick(p, (body) => {
    let pre = $(".term", body);
    if (!pre) { pre = h("pre", "term"); body.append(pre); }
    pre.replaceChildren();
    if (!t.term.length) pre.append(h("span", "muted", "No commands yet."));
    for (const line of t.term) pre.append(h("span", line.text.startsWith("$ ") ? "cmd" : /passed|✔|done|ok\b/.test(line.text) ? "okl" : "", `${line.text}\n`));
    if (live) pre.append(h("span", "cursor", "▍"));
  });
  foot(p);
}
const mode = {};
function renderFile(p) {
  const f = FILES[p.arg];
  const m = mode[p.id] ?? "rendered";
  const key = `${m}|${S.phone}`;
  if (p.key === key) return;
  p.key = key;
  head(p, [f.tid ? chip(f.tid) : "file", f.name], [seg(`mode:${p.id}`, m, [["rendered", "Markdown"], ["source", "Source"]])]);
  bar(p, h("span", "mono muted path", f.path));
  const col = h("div", "col doc");
  col.append(m === "source" ? h("pre", "code src", f.text) : rich(h("div", "prose"), f.text));
  $(".pb", p.node).replaceChildren(col);
  foot(p);
}
function renderImage(p) {
  const img = IMAGES[p.arg];
  const m = mode[p.id] ?? "fit";
  const key = `${m}|${S.phone}`;
  if (p.key === key) return;
  p.key = key;
  head(p, [chip(img.tid), img.name], [seg(`mode:${p.id}`, m, [["fit", "Fit"], ["actual", "1:1"]])]);
  bar(p, h("span", "mono muted path", img.path), h("span", "sp"), h("span", "mono muted", `png · ${img.size}`));
  const box = h("div", `imgbox ${m}`);
  const el = h("img"); el.src = img.src; el.alt = img.name;
  box.append(el);
  $(".pb", p.node).replaceChildren(box);
  foot(p, h("span", "muted", `from ${img.tid} · ${img.by}`));
}
function renderMermaid(p) {
  const d = S.diagrams[p.arg];
  const m = mode[p.id] ?? "diagram";
  const key = `${m}|${S.phone}`;
  if (p.key === key) return;
  p.key = key;
  head(p, ["Main", d.title], [seg(`mode:${p.id}`, m, [["diagram", "Diagram"], ["source", "Source"]])]);
  bar(p, h("span", "muted", "Mermaid, drawn by Pele"));
  const body = $(".pb", p.node);
  body.replaceChildren();
  if (m === "source") body.append(h("pre", "code src", d.source));
  else { const c = h("div", "diagram-canvas big"); body.append(c); requestAnimationFrame(() => drawDiagram(c, d.source)); }
  foot(p);
}
const RENDER = { session: renderSession, review: renderReview, card: renderCard, diff: renderDiff, term: renderTerm, file: renderFile, image: renderImage, mermaid: renderMermaid };

// ---------------------------------------------------------------------------------------------------------------------
// Dashboard: needs you, running, hosts, done today and cost
function hostStats(host) {
  const ts = Object.values(S.tickets).filter((t) => t.def.host === host);
  const running = ts.filter((t) => t.state !== "done").length;
  const queued = Object.values(TICKETS).filter((d) => d.host === host && d.start > S.sim).length;
  const wob = Math.round(Math.sin(S.sim * 1.7 + (host === "node" ? 2 : 0)) * 4);
  const load = Math.min(96, (host === "node" ? 14 : 18) + running * (host === "node" ? 52 : 17) + wob);
  const mem = host === "node" ? [9.1 + running * 4.2, 24] : [8.4 + running * 1.5, 16];
  return { running, queued, load, mem, done: ts.length - running };
}
function nowLine(t) {
  for (let i = t.entries.length - 1; i >= 0; i--) {
    const e = t.entries[i];
    if (e.kind === "tool_call") { try { const a = JSON.parse(e.args); return a.step ?? a.command ?? a.path?.split("/").pop() ?? e.tool; } catch { return e.tool; } }
    if (e.kind === "assistant") return e.text.split("\n")[0].replace(/\*\*/g, "");
    if (e.kind === "thinking") return `thinking: ${e.text.split(". ")[0]}`;
  }
  return "starting";
}
function dashCard(b) {
  const t = S.tickets[b.tid];
  const c = h("div", `dcard needs${b.type === "review" ? " rv" : ""}`);
  c.dataset.ticket = b.tid;
  const hd = h("div", "dc-h");
  hd.append(h("span", "blk-k", b.type === "review" ? "review" : "question"), chip(b.tid), h("span", "dc-t", t.def.title), h("span", "sp"), h("time", "ts", hhmm(b.at)));
  const q = b.type === "review" ? `${b.criteria.filter((x) => x[1] === "met").length}/${b.criteria.length} met${b.criteria.some((x) => x[3]) ? " · ⚠ one verdict contradicts its evidence" : ""}` : b.question;
  const active = keyBlock() === b;
  const opts = h("div", "dc-opts");
  (b.type === "ask" ? b.options : ["Close as done", "Send back…"]).forEach((label, i) => { const o = btn("dopt", "", { act: "choose", block: b.id, i }); o.append(h("span", "n", String(i + 1)), label); if (active) o.append(kbd("Alt", String(i + 1))); opts.append(o); });
  opts.append(btn("plink", `open ${b.tid}`, { tview: b.tid }));
  c.append(hd, h("div", "dc-q", q), opts);
  if (S.cardReply?.id === b.id) c.append(cardReplyBox(b));
  return c;
}
function renderDash() {
  const box = $("#dash");
  const states = Object.values(S.tickets).map((t) => `${t.state}${t.rev}`).join();
  const key = `${S.mainRev}|${states}|${Math.floor(S.sim)}|${S.phone}|${S.cardReply?.id}|${S.cardReply?.mode}`;
  if (renderDash.key === key) return;
  renderDash.key = key;
  const open = openBlocks();
  const ts = Object.values(S.tickets);
  const run = ts.filter((t) => t.state === "running");
  const done = ts.filter((t) => t.state === "done");
  const sec = (title, count, cls) => { const s = h("section", `dsec ${cls}`); const hh = h("div", "dsec-h"); hh.append(h("span", "", title)); if (count !== undefined) hh.append(h("span", "cnt0", String(count))); s.append(hh); return s; };

  const needs = sec("Needs you", open.length, "d-needs");
  if (!open.length) needs.append(h("div", "empty-note", "Nothing needs you."));
  for (const b of open) needs.append(dashCard(b));
  const selfs = allBlocks().filter((b) => b.type === "self");
  if (selfs.length) needs.append(h("div", "dnote", `Main answered ${selfs.length} question${selfs.length > 1 ? "s" : ""} for you today: ${selfs.map((b) => b.tid).join(", ")}. They are in the Main chat.`));

  const running = sec("Running", run.length + ts.filter((t) => t.state === "question" || t.state === "review").length, "d-run");
  for (const t of ts.filter((x) => x.state !== "done")) {
    const r = h("div", "drow");
    r.dataset.ticket = t.id;
    r.append(chip(t.id), h("span", "dr-t", t.def.title), h("span", "dr-h", t.def.host), h("span", "dr-m", `${elapsed(t)} min`), h("span", "dr-n", t.state === "running" ? nowLine(t) : stateLabel(t)));
    running.append(r);
  }
  if (!run.length && !open.length) running.append(h("div", "empty-note", "Nothing running."));

  const hosts = sec("Hosts", undefined, "d-hosts");
  for (const host of ["central", "node"]) {
    const st = hostStats(host);
    const r = h("div", "dhost");
    r.dataset.board = host;
    const hd = h("div", "dh-h"); hd.append(h("span", "hdot on"), h("b", "", HOSTS[host]), h("span", "muted", host), h("span", "sp"), h("span", "muted", "connected"));
    const meter = (label, v, max, txt) => { const m = h("div", "meter"); m.append(h("span", "ml", label)); const bar2 = h("span", "mb"); const fill = h("i", v / max > 0.8 ? "hot" : ""); fill.style.width = `${Math.round((v / max) * 100)}%`; bar2.append(fill); m.append(bar2, h("span", "mv", txt)); return m; };
    r.append(hd, meter("load", st.load, 100, `${st.load}%`), meter("memory", st.mem[0], st.mem[1], `${st.mem[0].toFixed(1)} / ${st.mem[1]} GB`));
    const q = h("div", "dh-q"); q.append(h("span", "", `${st.running} open`), h("span", "", `${st.queued} queued`), h("span", "", `${st.done} done today`));
    r.append(q);
    hosts.append(r);
  }

  const total = ts.reduce((a, t) => a + cost(t), 0);
  const fin = sec("Done today", done.length, "d-done");
  for (const t of done) {
    const r = h("div", "drow");
    r.dataset.ticket = t.id;
    r.append(chip(t.id), h("span", "dr-t", t.def.title), h("span", "dr-m", `${elapsed(t)} min`), h("span", "dr-m", `${abbreviate(tokens(t))} tok`), h("span", "dr-c", `$${cost(t).toFixed(2)}`));
    fin.append(r);
  }
  if (!done.length) fin.append(h("div", "empty-note", "Nothing done yet today."));
  const sum = h("div", "dsum"); sum.append(h("span", "muted", "Spent today, every Ticket"), h("span", "sp"), h("b", "", `$${total.toFixed(2)}`), h("span", "muted", `· ${abbreviate(ts.reduce((a, t) => a + tokens(t), 0))} tok · simulated`));
  fin.append(sum);
  const grid = h("div", "dgrid");
  grid.append(needs, running, hosts, fin);
  box.replaceChildren(grid);
}

// ---------------------------------------------------------------------------------------------------------------------
// floating form windows: one frame for the command entry, settings and every list (search, Alt+number, back/forward,
// next field, status line, contextual help)
const SETTINGS = [
  { k: "footer", label: "Footer", what: "One global line under everything, or only each session pane's own footer", opts: [["global", "Global line"], ["panes", "Pane footers only"]] },
  { k: "tabs", label: "Board tabs", what: "Boards made for each host automatically, or only boards you create", opts: [["auto", "Automatic per host"], ["manual", "Only mine"]] },
  { k: "cmdKey", label: "Command key", what: "Which keys open the command entry", opts: [["both", "⌘K and Alt+X"], ["alt", "Alt+X only"]] },
  { k: "send", label: "Send in Main", what: "Which key sends a message to Main", opts: [["enter", "Enter"], ["mod", "⌘+Enter"]] },
];
function commands() {
  const c = [
    { g: "Create", label: "New Ticket", sub: "brief, host, review", run: () => openWin("ticket") },
    { g: "Create", label: "New board", sub: "empty or a copy of this one", run: () => openWin("board") },
    ...visibleBoards().map((b) => ({ g: "Boards", label: b.label, sub: b.kind === "dash" ? "everything at a glance" : b.host ? `${HOSTS[b.host]}` : "", run: () => goBoard(b.id) })),
    ...Object.values(S.tickets).map((t) => ({ g: "Tickets", label: `${t.id} · ${t.def.title}`, sub: stateLabel(t), run: () => openTicketView(t.id) })),
    { g: "Manage", label: "Models", sub: "who runs Main, Executors, helpers", run: () => openWin("models") },
    { g: "Manage", label: "Skills", sub: "what Executors may load", run: () => openWin("skills") },
    { g: "Manage", label: "Settings", sub: "footer, board tabs, command key", run: () => openWin("settings") },
    { g: "View", label: S.side ? "Hide the Main sidebar" : "Show the Main sidebar", sub: "` s", run: () => { S.side = !S.side; side.key = ""; } },
    { g: "View", label: "Keys", sub: "` ?", run: () => { S.help = true; } },
  ];
  return c;
}
function views(v) {
  const d = v.data;
  switch (v.kind) {
    case "cmd": {
      const q = (v.q ?? "").toLowerCase();
      const items = commands().filter((c) => !q || `${c.g} ${c.label} ${c.sub}`.toLowerCase().includes(q));
      return { title: "Command", crumbs: ["Command", q ? "SEARCH" : "ALL"], search: "Type a command, a board or a Ticket…", items, status: `COMMAND · ${items.length} ITEMS · ↑↓ ENTER`, help: "**Command entry.** Everything starts here: a new Ticket, a board, a Ticket's session, models, skills, settings.\n\n| Key | Does |\n|---|---|\n| ⌘K or Alt+X | open from anywhere |\n| ↑ ↓ Enter | pick |\n| Alt+1…9 | pick by number |\n| Esc | close |" };
    }
    case "models": {
      const items = [{ g: "", label: "Add a model", sub: "CREATE", create: true, run: () => toast("Prototype: adding a model is not drawn") }];
      for (const g of MODELS) for (const m of g.items) items.push({ g: g.group, label: m.id, sub: m.role, run: () => openWin("model", m.id) });
      return { title: "Models", crumbs: ["Models", "MODELS"], search: "Search models…", items, status: `MODELS · 0/1 FIELDS · ${items.length} ITEMS`, help: "Models come from Pi's own logins (`~/.pi/agent/auth.json`, `models.json`).\n\n| Role | Model |\n|---|---|\n| Main | claude-opus-5-5 |\n| Executor | claude-sonnet-5-5 |\n| helpers | deepseek-v4.1-flash |" };
    }
    case "model": {
      const m = MODELS.flatMap((g) => g.items).find((x) => x.id === v.arg);
      d.thinking ??= m.thinking;
      return { title: "Models", crumbs: ["Models", "MODELS", m.id.split("/").pop().toUpperCase()], fields: [
        { label: "Model", value: m.id }, { label: "Role", value: m.role }, { label: "Context", value: m.ctx }, { label: "Price", value: m.price },
        { label: "Thinking", seg: ["thinking", d.thinking, [["low", "low"], ["medium", "medium"], ["high", "high"]]] },
      ], status: "MODEL · 1/1 FIELDS", help: `**${m.id}**\n\nUsed as: ${m.role}. Changing the thinking level here is drawn only.` };
    }
    case "skills": {
      const items = SKILLS.map((s) => ({ g: "", label: s.id, sub: `${s.used} Tickets`, run: () => openWin("skill", s.id) }));
      return { title: "Skills", crumbs: ["Skills", "SKILLS"], search: "Search skills…", items, status: `SKILLS · ${items.length} ITEMS`, help: "Skills an Executor may load. The count is how many of this month's Tickets loaded it." };
    }
    case "skill": {
      const s = SKILLS.find((x) => x.id === v.arg);
      return { title: "Skills", crumbs: ["Skills", "SKILLS", s.id.toUpperCase()], fields: [{ label: "Skill", value: s.id }, { label: "Does", value: s.what }, { label: "Used by", value: `${s.used} Tickets this month` }], status: "SKILL", help: `skill://${s.id}` };
    }
    case "settings": {
      const items = SETTINGS.map((s) => ({ g: "", label: s.label, sub: s.what, setting: s, run: () => { const i = s.opts.findIndex((o) => o[0] === S.set[s.k]); S.set[s.k] = s.opts[(i + 1) % s.opts.length][0]; applySettings(); } }));
      return { title: "Settings", crumbs: ["Settings", "CONSOLE"], items, status: `SETTINGS · ${items.length} FIELDS · Alt+number flips`, help: "These are the open decisions v5 chose a default for. Flip one to see the other choice; the README lists them." };
    }
    case "ticket": {
      const step = v.arg ?? "brief";
      const crumbs = ["New Ticket", "BRIEF", "HOST", "REVIEW"];
      if (step === "brief") return { title: "New Ticket", crumbs, step: 1, fields: [{ label: "Title", input: "title", ph: "What should get done" }, { label: "Brief", input: "brief", area: true, ph: "Done when…" }], next: () => openWin("ticket", "host", d), status: `NEW TICKET · ${[d.title, d.brief].filter(Boolean).length}/2 FIELDS` };
      if (step === "host") return { title: "New Ticket", crumbs, step: 2, items: ["central", "node"].map((host) => ({ g: "Host", label: `${host} · ${HOSTS[host]}`, sub: `${hostStats(host).load}% load`, run: () => { d.host = host; openWin("ticket", "review", d); } })), status: "NEW TICKET · HOST" };
      return { title: "New Ticket", crumbs, step: 3, fields: [{ label: "Title", value: d.title || "(untitled)" }, { label: "Brief", value: d.brief || "(none)" }, { label: "Host", value: `${d.host} · ${HOSTS[d.host]}` }], primary: ["Create Ticket", () => { const id = createTicket({ title: d.title || "Untitled", brief: d.brief, host: d.host }); closeWin(); openTicketView(id); }], next: null, status: "NEW TICKET · REVIEW · ⌘+Enter creates" };
    }
    case "board": {
      const make = (copy) => {
        const id = `b${S.boards.length}`;
        S.boards.push({ id, label: d.name || `board ${S.boards.length}` });
        S.ws[id] = { order: copy && curWs() ? [...curWs().order] : [], focus: null };
        S.ws[id].focus = S.ws[id].order[0] ?? null;
        closeWin(); goBoard(id);
      };
      return { title: "New board", crumbs: ["New board", "NAME"], fields: [{ label: "Name", input: "name", ph: `board ${S.boards.length}` }], items: [{ g: "Start with", label: "Nothing", sub: "an empty board", run: () => make(false) }, { g: "Start with", label: "This board's panes", sub: S.ws[S.cur] ? `${S.ws[S.cur].order.length} panes` : "none here", run: () => make(true) }], status: "NEW BOARD · 1 FIELD" };
    }
  }
}
function openWin(kind, arg, data) {
  const v = { kind, arg, data: data ?? {}, q: "", sel: 0 };
  if (!S.win) S.win = { stack: [v], i: 0, help: false };
  else { S.win.stack = S.win.stack.slice(0, S.win.i + 1); S.win.stack.push(v); S.win.i++; }
  renderWin(true);
}
function closeWin() { S.win = null; renderWin(); }
function winView() { return S.win?.stack[S.win.i]; }
function winMove(d) { if (!S.win) return; const i = S.win.i + d; if (i < 0 || i >= S.win.stack.length) return; S.win.i = i; renderWin(true); }
function winPick(i) {
  const v = winView(); const spec = views(v);
  const item = spec.items?.[i];
  if (!item) return;
  const before = S.win;
  item.run();
  if (v.kind === "cmd" && S.win === before && winView() === v) closeWin();
  else if (v.kind === "settings") renderWin(true);
  render();
}
function winNext() {
  const v = winView(); const spec = views(v);
  const inputs = [...document.querySelectorAll("#layer .win [data-field]")];
  const i = inputs.indexOf(document.activeElement);
  if (i >= 0 && i < inputs.length - 1) { inputs[i + 1].focus(); return; }
  if (spec.next) spec.next();
  else if (spec.primary) { spec.primary[1](); render(); }
}
function renderWin(focus) {
  const layer = $("#layer");
  $(".win", layer)?.remove();
  $(".win-help", layer)?.remove();
  if (!S.win) return;
  const v = winView();
  const spec = views(v);
  const w = h("div", `win win-${v.kind}`);
  const pos = S.win.pos;
  if (pos) Object.assign(w.style, { left: `${pos.x}px`, top: `${pos.y}px`, transform: "none" });
  const th = h("div", "win-h");
  th.append(btn("wc close", "", { act: "win-close" }), btn(`wc helpq${S.win.help ? " on" : ""}`, "?", { act: "win-help" }), h("span", "sp"), h("span", "win-t", spec.title));
  const cr = h("div", "win-cr");
  const crumbs = spec.crumbs;
  cr.append(h("span", "muted", `(${crumbs[0]}`));
  crumbs.slice(1).forEach((c, i) => {
    if (i) cr.append(h("span", "muted", "→"));
    const on = spec.step ? i + 1 === spec.step : i === crumbs.length - 2;
    cr.append(h("span", `crb${on ? " on" : ""}`, c));
  });
  cr.append(h("span", "muted", ")"));
  w.append(th, cr);
  if (spec.search !== undefined) {
    const s = h("div", "win-s");
    const inp = h("input"); inp.placeholder = spec.search; inp.value = v.q; inp.dataset.wsearch = "1";
    s.append(h("span", "muted", "⌕"), inp, h("span", "win-pos", `${spec.items.length ? v.sel + 1 : 0}/${spec.items.length}`));
    w.append(s);
  }
  const body = h("div", "win-b");
  if (spec.fields) {
    const fs = h("div", "win-f");
    for (const f of spec.fields) {
      const r = h("label", "wf");
      r.append(h("span", "wf-l", f.label));
      if (f.input) {
        const inp = h(f.area ? "textarea" : "input"); inp.placeholder = f.ph ?? ""; inp.value = v.data[f.input] ?? ""; inp.dataset.field = f.input; if (f.area) inp.rows = 3;
        r.append(inp);
      } else if (f.seg) { const [name, val, opts] = f.seg; const sg = seg(`win:${name}`, val, opts); r.append(sg); }
      else r.append(h("span", "wf-v", f.value));
      fs.append(r);
    }
    body.append(fs);
  }
  if (spec.items) body.append(winList(v, spec));
  w.append(body);
  const bt = h("div", "win-btns");
  const bb = (label, keys, act, off) => { const b2 = btn(`wbtn${off ? " off" : ""}`, "", { act }); b2.append(h("span", "", label), kbd(...keys)); return b2; };
  bt.append(h("span", "sp"), bb("BACK", ["Alt", "←"], "win-back", S.win.i === 0), bb("FORWARD", ["Alt", "→"], "win-fwd", S.win.i >= S.win.stack.length - 1), bb(spec.primary ? spec.primary[0].toUpperCase() : "NEXT FIELD", ["⌘", "Enter"], "win-next", !spec.fields && !spec.primary));
  w.append(bt, h("div", "win-st", spec.status));
  layer.append(w);
  if (S.win.help && spec.help) {
    const hp = h("div", "win-help");
    const hh = h("div", "win-h"); hh.append(h("span", "sp"), h("span", "win-t", "Contextual help"));
    hp.append(hh, md(spec.help, "prose"), h("div", "win-st", "CONTEXTUAL HELP · MARKDOWN"));
    layer.append(hp);
  }
  if (focus) (w.querySelector("[data-wsearch]") ?? w.querySelector("[data-field]"))?.focus();
}
function winList(v, spec) {
  const list = h("div", "win-l");
  let g = null;
  spec.items.forEach((it, i) => {
    if (it.g !== g) { g = it.g; if (g) list.append(h("div", "wl-g", g)); }
    const r = btn(`wl${i === v.sel ? " on" : ""}${it.create ? " create" : ""}`, "", { act: "win-pick", i });
    r.append(h("span", "wl-i", it.create ? "+" : "›"));
    const tx = h("span", "wl-tx"); tx.append(h("span", "wl-l", it.label), h("span", "wl-s", it.sub ?? ""));
    r.append(tx);
    if (it.setting) { const s = it.setting; r.append(h("span", "wl-v", s.opts.find((o) => o[0] === S.set[s.k])[1])); }
    if (it.create) r.append(h("span", "badge", "CREATE"));
    if (i < 9) r.append(kbd("Alt", String(i + 1)));
    list.append(r);
  });
  if (!spec.items.length) list.append(h("div", "empty-note", "Nothing matches."));
  return list;
}
function refreshWinList() {
  const v = winView(); const spec = views(v);
  v.sel = Math.min(v.sel, Math.max(0, spec.items.length - 1));
  $("#layer .win-l")?.replaceWith(winList(v, spec));
  const pos = $("#layer .win-pos"); if (pos) pos.textContent = `${spec.items.length ? v.sel + 1 : 0}/${spec.items.length}`;
  const st = $("#layer .win-st"); if (st) st.textContent = spec.status;
  $("#layer .wl.on")?.scrollIntoView({ block: "nearest" });
}
function applySettings() {
  document.body.classList.toggle("no-gfoot", S.set.footer === "panes");
  if (S.set.tabs === "manual" && boardOf(S.cur)?.host) S.cur = "dash";
  renderTabs.key = "";
  render();
}

// pane menu
function renderMenu() {
  const layer = $("#layer");
  // The menu is rebuilt only when it or what it offers changes: rebuilding it on every clock frame detached the item
  // under the pointer, so a click on it landed on nothing.
  const key = S.menu ? `${S.menu.id}|${S.menu.x}|${S.menu.y}|${S.full}|${!!S.float[S.menu.id]}|${S.panes[S.menu.id] ? 1 : 0}` : "";
  if (renderMenu.key === key && (!key || $(".pmenu", layer))) return;
  renderMenu.key = key;
  $(".pmenu", layer)?.remove();
  if (!S.menu) return;
  const p = S.panes[S.menu.id];
  if (!p) { S.menu = null; renderMenu.key = ""; return; }
  const m = h("div", "pmenu");
  Object.assign(m.style, { left: `${S.menu.x}px`, top: `${S.menu.y}px` });
  const tid = ticketOf(p);
  const it = (label, keys, act, extra = {}) => { const b = btn("mi", "", { act, ...extra, pane: p.id }); b.append(h("span", "", label), h("span", "mk", keys)); m.append(b); };
  it(S.full === p.id ? "Restore" : "Maximize", "` f", "max");
  it("Minimize", "` z", "min");
  it(S.float[p.id] ? "Return to tiles" : "Float", "` w", "float");
  if (p.kind === "session") { it("Event timeline", "` o", "toc"); it("Direct intervention…", "", "direct-warn", { tid }); }
  if (tid && p.kind !== "session") it(`${tid} session`, "` e", "open", { open: `session/${tid}` });
  if (tid && DIFFS[tid] && p.kind !== "diff") it("Diff", "` d", "open", { open: `diff/${tid}` });
  if (tid && reviewsOf(tid).length && p.kind !== "review") it("Review", "` r", "open", { open: `review/${tid}` });
  m.append(h("div", "msep"));
  it("Close", "` q", "close");
  layer.append(m);
}

// ---------------------------------------------------------------------------------------------------------------------
// chrome: board tabs with minimaps, hosts, the Main toggle, the global footer, the phone tabs
const KCOLOR = { session: "var(--k-session)", diff: "var(--k-diff)", term: "var(--k-term)", file: "var(--k-file)", image: "var(--k-image)", mermaid: "var(--k-mermaid)", review: "var(--k-review)", card: "var(--k-card)" };
function minimap(b) {
  const m = h("span", "mini");
  const W = 30, H = 19;
  if (b.kind === "dash") {
    for (const [x, y, w, hh] of [[0, 0, 14, 9], [16, 0, 14, 9], [0, 11, 14, 8], [16, 11, 14, 8]]) { const s = h("i", "dsh"); Object.assign(s.style, { left: `${x}px`, top: `${y}px`, width: `${w}px`, height: `${hh}px` }); m.append(s); }
    return m;
  }
  const ws = S.ws[b.id];
  const rs = rects(tiled(ws), W, H, 1.5);
  for (const id of shown(ws)) {
    const r = S.float[id] ? { x: W * 0.3, y: H * 0.2, w: W * 0.45, h: H * 0.55 } : rs[id];
    const s = h("i", S.float[id] ? "fl" : "");
    Object.assign(s.style, { left: `${r.x}px`, top: `${r.y}px`, width: `${Math.max(1, r.w)}px`, height: `${Math.max(1, r.h)}px`, background: KCOLOR[id.split("/")[0]] });
    m.append(s);
  }
  return m;
}
const visibleBoards = () => S.boards.filter((b) => S.set.tabs === "auto" || !b.host);
function renderTabs() {
  const n = openBlocks().length;
  const key = `${S.cur}|${n}|${S.boards.length}|${JSON.stringify(Object.fromEntries(Object.entries(S.ws).map(([k, w]) => [k, shown(w)])))}|${Object.keys(S.float).join()}|${S.set.tabs}|${S.phone}|${S.pview}|${S.tv}`;
  if (renderTabs.key === key) return;
  renderTabs.key = key;
  const tab = (b) => {
    const on = S.phone ? S.pview === b.id : S.cur === b.id;
    const x = btn(`tab${on ? " on" : ""}`, "", { board: b.id });
    if (!S.phone) x.append(minimap(b));
    x.append(h("span", "tl", b.label));
    if (b.kind === "needs" && n) x.append(h("span", "cnt", String(n)));
    return x;
  };
  // The Ticket view's temporary tab: one at most, gone when you go back.
  const tvTab = () => {
    if (!S.tv) return [];
    const x = tab(boardOf("ticket"));
    x.classList.add("tv");
    const c = btn("tvx", "×", { act: "tv-back" }); c.title = "Back (Esc)";
    x.append(c);
    return [x];
  };
  if (S.phone) {
    const m = btn(`tab${S.pview === "main" ? " on" : ""}`, "", { board: "main" });
    m.append(h("span", "tl", "Main"));
    if (n) m.append(h("span", "cnt", String(n)));
    $("#ptabs").replaceChildren(m, ...visibleBoards().map(tab), ...tvTab());
    $("#tabs").replaceChildren();
  } else {
    const plus = btn("tab plus", "+", { act: "new-board" }); plus.title = "New board";
    $("#tabs").replaceChildren(...visibleBoards().map(tab), ...tvTab(), plus);
  }
}
function renderHosts() {
  const key = `${Math.floor(S.sim * 2)}|${Object.values(S.tickets).map((t) => t.state).join()}`;
  if (renderHosts.key === key) return;
  renderHosts.key = key;
  $("#hosts").replaceChildren(...["central", "node"].map((host) => {
    const st = hostStats(host);
    const b = btn("host", "", { board: host });
    b.title = `${HOSTS[host]} (${host}) · connected · load ${st.load}% · memory ${st.mem[0].toFixed(1)}/${st.mem[1]} GB · ${st.running} open, ${st.queued} queued`;
    const lv = h("span", "lvl"); const f = h("i", st.load > 80 ? "hot" : ""); f.style.height = `${st.load}%`; lv.append(f);
    b.append(h("span", "hdot on"), h("span", "", HOSTS[host]), lv);
    return b;
  }));
}
function renderChrome() {
  const n = openBlocks().length;
  const sb = $("#sidebtn");
  const skey = `${S.side}`;
  if (sb.dataset.k !== skey) {
    sb.dataset.k = skey;
    sb.replaceChildren();
    sb.title = S.side ? "Hide the Main sidebar (` s)" : "Show the Main sidebar (` s)";
    if (S.side) sb.append(h("span", "", "Main"), h("span", "ar", "▸"));
    else sb.append(h("span", "ar", "◂"), h("span", "", "Main"));
    sb.classList.toggle("closed", !S.side);
  }
  // The header's needs-you badge opens the next open decision's Ticket view.
  const nb = $("#needbtn");
  if (nb.dataset.k !== String(n)) {
    nb.dataset.k = String(n);
    nb.hidden = !n;
    nb.replaceChildren(h("span", "dot"), `needs you ${n}`);
    nb.title = "Open the next Ticket that needs you (` n)";
  }
  $("#side").classList.toggle("focus", S.sideFocus && S.side && !S.phone);
  $("#ptabs").hidden = !S.phone;
  $("#leader").hidden = !S.leader;
  $("#play").textContent = S.playing ? "❚❚" : "▶";
  for (const b of document.querySelectorAll("[data-speed]")) b.classList.toggle("on", Number(b.dataset.speed) === S.speed);
  $("#phonebtn").classList.toggle("on", S.framed);
  $("#cmdbtn kbd").textContent = S.set.cmdKey === "both" ? "⌘K" : "Alt+X";
  // global footer: focused pane, key hints, connection and clock
  let focus = "Dashboard";
  const ws = curWs();
  const p = ws && S.panes[ws.focus];
  if (S.sideFocus && S.side) focus = "Main";
  else if (p) {
    const tid = ticketOf(p);
    const t = S.tickets[tid];
    focus = t ? `${tid} · ${t.def.host} · ${elapsed(t)} min · ${abbreviate(tokens(t))} tok · ${stateLabel(t)}` : `${KIND[p.kind]} · ${p.arg}`;
  } else if (ws) focus = S.cur === "ticket" && S.tv && !S.tickets[S.tv] ? `${S.tv} · ${TICKETS[S.tv].host} · queued` : `${boardOf(S.cur).label} · empty`;
  const ff = $("#ffocus");
  ff.replaceChildren(h("span", "fl", "focus"), h("span", "", focus));
  const maxed = S.sideMax && S.side ? "Main" : S.full && p?.id === S.full ? "pane" : null;
  if (maxed) ff.prepend(h("span", "fmax", `▣ ${maxed} maximized`));
  const mins = ws ? minOf(ws).length : 0;
  if (mins && !S.phone) ff.append(h("span", "fl", `· ${mins} minimized`));
  const hints = [];
  if (n) hints.push(["Alt+1…", "answer"]);
  if (maxed) hints.push(["Esc", "restore"]);
  else if (S.cur === "ticket") hints.push(["Esc", "back"]);
  hints.push([S.set.cmdKey === "both" ? "⌘K" : "Alt+X", "command"], ["` ←→", "focus"], ["` f", maxed ? "restore" : "maximize"], ["` z", "minimize"], ["` w", "float"], ["` s", "Main"], ["` ?", "keys"]);
  const hk = `${hints.map((x) => x.join(":")).join()}`;
  if ($("#fhints").dataset.k !== hk) { $("#fhints").dataset.k = hk; $("#fhints").replaceChildren(...hints.map(([k, d]) => { const s = h("span", "fh"); s.append(h("kbd", "", k), d); return s; })); }
  const c = $("#fconn"); c.replaceChildren(h("span", "hdot on"), "connected", h("span", "clock", hhmm(S.sim)));
}
function renderPhoneStrip() {
  const strip = $("#pstrip");
  const ws = curWs();
  const show = S.phone && S.pview !== "main" && !!ws;
  const skey = `${show}|${S.cur}|${S.phoneFront[S.cur]}|${ws?.order.join()}`;
  if (renderPhoneStrip.key === skey) return;
  renderPhoneStrip.key = skey;
  strip.hidden = !show || !ws.order.length;
  if (!show) return;
  strip.replaceChildren(...ws.order.map((id) => {
    const [kind, arg] = id.split("/");
    const label = kind === "card" ? `${S.blocks[arg]?.tid} needs you` : `${arg} ${KIND[kind]}`;
    return btn(`pill${S.phoneFront[S.cur] === id ? " on" : ""}`, label, { front: id });
  }));
}
// The strip under the board: one chip per minimized pane, in the order they left; a click puts the pane back in its
// place. A chip of a Ticket that waits for you carries the needs-you dot.
function renderMinStrip() {
  const strip = $("#minstrip");
  const ws = curWs();
  const ids = ws && !S.phone && S.cur !== "dash" ? minOf(ws) : [];
  const key = ids.map((id) => `${id}:${openOf(S.panes[id] ? ticketOf(S.panes[id]) : null) ? 1 : 0}`).join();
  if (renderMinStrip.key === key) return;
  renderMinStrip.key = key;
  strip.hidden = !ids.length;
  if (!ids.length) { strip.replaceChildren(); return; }
  const chips = ids.map((id) => {
    const [kind, ...rest] = id.split("/");
    const arg = rest.join("/");
    const tid = S.panes[id] ? ticketOf(S.panes[id]) : null;
    const needs = !!(tid && openOf(tid));
    const label = kind === "card" ? `${S.blocks[arg]?.tid} needs you` : kind === "file" ? FILES[arg]?.name ?? arg : kind === "image" ? IMAGES[arg]?.name ?? arg : kind === "mermaid" ? "diagram" : `${arg} ${KIND[kind]}`;
    const c = btn(`minchip${needs ? " needs" : ""}`, "", { act: "restore", pane: id });
    c.title = needs ? `Restore ${label} · ${tid} needs you` : `Restore ${label}`;
    const band = h("span", "mband"); band.style.background = KCOLOR[kind];
    c.append(band, h("span", "ml", label));
    if (needs) c.append(h("span", "dot"));
    return c;
  });
  strip.replaceChildren(h("span", "minl", `minimized · ${ids.length}`), ...chips, h("span", "sp"), kbd("`", "⇧Z"), h("span", "minh", "restore last"));
}
function renderHelp() {
  const box = $("#help");
  if (renderHelp.open === S.help) return;
  renderHelp.open = S.help;
  box.hidden = !S.help;
  if (!S.help) return;
  const rows = [
    ["⌘K · Alt+X", "command entry: new Ticket, boards, Tickets, models, skills, settings"],
    ["` ←↑→↓", "focus the pane in that direction"], ["` ⇧←↑→↓", "swap with that pane"], ["` q", "close the pane"],
    ["` f", "maximize the focused pane (or Main), or restore the tiling"], ["` z", "minimize the focused pane to the strip under the board (on Main: hide it)"], ["` ⇧Z", "restore the last minimized pane"],
    ["` w", "float the pane, or return it to the tiles"], ["` = / ` -", "grow / shrink the pane"],
    ["` 1…9", "Dashboard, central, node, Needs you, your boards"], ["` s", "show or hide the Main sidebar"], ["` m", "Main, cursor in its box"],
    ["` n", "next Ticket that needs you, in its Ticket view"], ["` e / d / t / r", "session / diff / terminal / review of the focused Ticket"], ["` o", "event timeline of the focused session"],
    ["Esc", "restore a maximized pane or Main; else leave the Ticket view, back to the board you came from"],
    ["Alt 1…9", "choose in the decision of the Ticket in view, else the oldest (in a form window: pick an item)"], ["Alt D", "open the diff of that review"],
    ["Alt ← / Alt →", "form window: back / forward"], ["⌘ Enter", "form window: next field"], ["` ?", "this sheet"],
  ];
  box.innerHTML = `<div class="sheet"><div class="sheet-h">Keys <button class="ib" data-act="help">×</button></div><table>${rows.map(([k, d]) => `<tr><td class="mono">${k}</td><td>${d}</td></tr>`).join("")}</table><p class="muted">The leader is the backquote key.</p></div>`;
}

function render() {
  S.phone = S.framed || innerWidth < 720;
  syncNeeds();
  $("#side").style.width = `${S.sideW}px`;
  document.body.classList.toggle("phone", S.phone);
  document.body.classList.toggle("framed", S.framed);
  document.body.classList.toggle("on-dash", S.cur === "dash");
  document.body.classList.toggle("pv-main", S.phone && S.pview === "main");
  if (S.phone && S.pview !== "main" && S.pview !== S.cur) S.cur = S.pview;
  syncTv();
  const ws = curWs();
  if (S.phone && ws && !ws.order.includes(S.phoneFront[S.cur])) S.phoneFront[S.cur] = ws.order[0];
  // A card's reply box is rebuilt when its card redraws; keep the cursor in it.
  const typing = document.activeElement?.dataset?.creply ? { id: document.activeElement.dataset.creply, at: document.activeElement.selectionStart, el: document.activeElement } : null;
  $("#dash").hidden = S.cur !== "dash";
  $("#ws").hidden = S.cur === "dash";
  renderTabs();
  renderHosts();
  renderPhoneStrip();
  renderMinStrip();
  renderSide();
  renderTv();
  if (S.cur === "dash") renderDash();
  else if (!S.phone || S.pview !== "main") {
    for (const id of ws.order) {
      if (S.phone && S.phoneFront[S.cur] !== id) continue;
      const p = getPane(id);
      RENDER[p.kind](p);
      syncHead(p);
    }
    const roles = slotRoles(ws);
    for (const id of ws.order) if (S.panes[id]) renderSlot(S.panes[id], roles[id]);
  }
  layout();
  // layout can resize a pane after its body was drawn: a pane that follows the bottom keeps following it
  if (ws && S.cur !== "dash") for (const id of ws.order) {
    const p = S.panes[id];
    if (!p) continue;
    if (p.scroll) { const body = $(".pb", p.node); if (body.scrollHeight - body.scrollTop - body.clientHeight > 1) body.scrollTop = body.scrollHeight; }
    if (p.kind === "session") updateJump(p);
  }
  renderChrome();
  renderMenu();
  renderHelp();
  if (typing && !typing.el.isConnected) {
    const box = replyBox(typing.id);
    if (box) { box.focus(); box.setSelectionRange(typing.at, typing.at); }
  }
  const states = Object.values(S.tickets).map((t) => t.state).join();
  if (render.states !== states) {
    render.states = states;
    for (const c of document.querySelectorAll(".tchip")) c.className = `tchip ${chipState(c.dataset.tview)}`;
  }
}
function goBoard(id, draw = true) {
  if (id === "ticket" && !S.tv) return;
  if (id !== "ticket" && S.tv) leaveTv();
  if (id === "main") { S.pview = "main"; side.key = ""; if (draw) render(); return; }
  if (!boardOf(id)) return;
  S.cur = id; S.full = null; S.sideMax = false; S.menu = null;
  if (S.phone) S.pview = id;
  if (draw) render();
}

// ---------------------------------------------------------------------------------------------------------------------
// toasts
function toast(msg, kind = "") {
  const box = h("div", `toast ${kind}`, msg);
  $("#toasts").append(box);
  setTimeout(() => box.classList.add("out"), 3200);
  setTimeout(() => box.remove(), 3600);
}
function toastNeeds(t) { if (!S.ff) toast(`${t.id} needs you · the question is in its session`, "needs"); }

// ---------------------------------------------------------------------------------------------------------------------
// keys
function neighbor(dir) {
  const ws = curWs();
  if (!ws) return null;
  const area = $("#ws").getBoundingClientRect();
  const rs = rects(tiled(ws), area.width, area.height);
  const a = rs[ws.focus];
  if (!a) return null;
  const cx = a.x + a.w / 2, cy = a.y + a.h / 2;
  let best = null, bestD = Infinity;
  for (const id of tiled(ws)) {
    if (id === ws.focus) continue;
    const r = rs[id];
    const ok = dir === "l" ? r.x + r.w <= a.x + 1 : dir === "r" ? r.x >= a.x + a.w - 1 : dir === "u" ? r.y + r.h <= a.y + 1 : r.y >= a.y + a.h - 1;
    if (!ok) continue;
    const dd = Math.hypot(r.x + r.w / 2 - cx, r.y + r.h / 2 - cy);
    if (dd < bestD) { bestD = dd; best = id; }
  }
  return best;
}
const DIRS = { ArrowLeft: "l", ArrowRight: "r", ArrowUp: "u", ArrowDown: "d" };
function focusedTicket() { const ws = curWs(); const p = ws && S.panes[ws.focus]; return p ? ticketOf(p) : null; }
function toggleToc(id) { if (!id || !id.startsWith("session/")) { toast("Focus a session pane first"); return; } S.toc = S.toc === id ? null : id; delete S.tocAt[id]; }

function leaderKey(e) {
  const ws = curWs();
  const dir = DIRS[e.key];
  if (dir && ws) {
    if (e.shiftKey) { const other = neighbor(dir); if (other) { const i = ws.order.indexOf(ws.focus), j = ws.order.indexOf(other); [ws.order[i], ws.order[j]] = [ws.order[j], ws.order[i]]; } }
    else { const other = neighbor(dir); if (other) { ws.focus = other; S.sideFocus = false; } else if (dir === "r" && S.side) S.sideFocus = true; else if (dir === "l") S.sideFocus = false; }
  } else if (e.code === "KeyQ" && ws) closePane(ws.focus);
  else if (e.code === "KeyF" && S.sideFocus && S.side) return toggleSideMax();
  else if (e.code === "KeyF" && ws) return toggleMax(ws.focus);
  else if (e.code === "KeyZ" && e.shiftKey && ws) { const last = minOf(ws).at(-1); if (last) return restore(last); toast("Nothing minimized on this board"); }
  else if (e.code === "KeyZ" && S.sideFocus && S.side) { S.side = false; S.sideMax = false; S.sideFocus = false; side.key = ""; }
  else if (e.code === "KeyZ" && ws) return minimize(ws.focus);
  else if (e.code === "KeyW" && ws) toggleFloat(ws.focus);
  else if ((e.key === "=" || e.key === "-") && ws) { const r = S.ratio[ws.focus] ?? 0.5; S.ratio[ws.focus] = Math.min(0.8, Math.max(0.2, r + (e.key === "=" ? 0.05 : -0.05))); }
  else if (/^Digit[1-9]$/.test(e.code)) { const b = visibleBoards()[Number(e.code.slice(5)) - 1]; if (b) goBoard(b.id, false); }
  else if (e.code === "KeyS") { S.side = !S.side; if (!S.side) S.sideMax = false; side.key = ""; S.sideFocus = S.side; }
  else if (e.code === "KeyM") { showSide(); render(); $("#main-input")?.focus(); }
  else if (e.code === "KeyN") return nextNeeds();
  else if (e.code === "KeyO") toggleToc(ws?.focus);
  else if (["KeyE", "KeyD", "KeyT", "KeyR"].includes(e.code)) {
    const tid = focusedTicket() ?? activeBlock()?.tid;
    if (!tid) toast("Focus a Ticket's pane first");
    else return openPane(`${{ KeyE: "session", KeyD: "diff", KeyT: "term", KeyR: "review" }[e.code]}/${tid}`);
  } else if (e.key === "?" || e.code === "Slash") S.help = !S.help;
  render();
}

function winKeys(e) {
  const v = winView();
  if (e.key === "Escape") { e.preventDefault(); closeWin(); return true; }
  if (e.altKey && /^Digit[1-9]$/.test(e.code)) { e.preventDefault(); winPick(Number(e.code.slice(5)) - 1); return true; }
  if (e.altKey && e.key === "ArrowLeft") { e.preventDefault(); winMove(-1); return true; }
  if (e.altKey && e.key === "ArrowRight") { e.preventDefault(); winMove(1); return true; }
  if ((e.metaKey || e.ctrlKey) && e.key === "Enter") { e.preventDefault(); winNext(); return true; }
  const spec = views(v);
  if (spec.items && (e.key === "ArrowDown" || e.key === "ArrowUp")) { e.preventDefault(); v.sel = (v.sel + (e.key === "ArrowDown" ? 1 : -1) + spec.items.length) % spec.items.length; refreshWinList(); return true; }
  if (spec.items && e.key === "Enter" && document.activeElement?.dataset.wsearch) { e.preventDefault(); winPick(v.sel); return true; }
  return false;
}

document.addEventListener("keydown", (e) => {
  // Text entry only: a focused checkbox (the diff's "viewed") must not swallow Esc or the leader key.
  const el = document.activeElement;
  const typing = el?.tagName === "TEXTAREA" || (el?.tagName === "INPUT" && !/^(checkbox|radio|button|submit|reset)$/.test(el.type));
  const cmdKey = (e.metaKey && e.code === "KeyK" && S.set.cmdKey === "both") || (e.altKey && e.code === "KeyX");
  if (cmdKey) { e.preventDefault(); if (winView()?.kind === "cmd") closeWin(); else { S.win = null; openWin("cmd"); } return; }
  if (S.win && winKeys(e)) return;
  if (S.menu && e.key === "Escape") { S.menu = null; render(); return; }
  if (e.altKey && /^Digit[1-9]$/.test(e.code)) { e.preventDefault(); act(keyBlock(), Number(e.code.slice(5)) - 1); return; }
  if (e.altKey && e.code === "KeyD") { e.preventDefault(); const b = keyBlock(); if (b?.type === "review") openPane(`diff/${b.tid}`); return; }
  if (S.leader && ["Shift", "Alt", "Control", "Meta"].includes(e.key)) return;
  if (S.leader) { e.preventDefault(); S.leader = false; if (e.key !== "Escape") leaderKey(e); else render(); return; }
  if (e.code === "Backquote" && !typing) { e.preventDefault(); S.leader = true; render(); setTimeout(() => { if (S.leader) { S.leader = false; render(); } }, 2500); return; }
  if (e.key === "Escape") {
    if (S.help) { S.help = false; render(); }
    else if (S.toc) { S.toc = null; render(); }
    else if (typing && el.dataset.creply) { S.cardReply = null; render(); }
    else if (S.sideMax || S.full) { if (typing) el.blur(); if (S.sideMax) toggleSideMax(); else toggleMax(S.full); }
    else if (typing) el.blur();
    else if (S.cur === "ticket") closeTicketView();
    return;
  }
  if (typing && e.key === "Enter" && !e.shiftKey) {
    const ta = document.activeElement;
    const mod = e.metaKey || e.ctrlKey;
    if (ta.id === "main-input" && (S.set.send === "enter" ? true : mod)) { e.preventDefault(); sendMain(ta.value); ta.value = ""; render(); }
    else if (ta.dataset.direct) { e.preventDefault(); sendDirect(ta.dataset.direct, ta.value); ta.value = ""; render(); }
    else if (ta.dataset.creply) { e.preventDefault(); submitCardReply(ta.dataset.creply, ta.value); render(); }
  }
});
document.addEventListener("input", (e) => {
  const t = e.target;
  if (t.dataset.wsearch) { const v = winView(); v.q = t.value; v.sel = 0; refreshWinList(); }
  else if (t.dataset.field) { winView().data[t.dataset.field] = t.value; const st = $("#layer .win-st"); if (st) st.textContent = views(winView()).status; }
  else if (t.dataset.creply && S.cardReply?.id === t.dataset.creply) S.cardReply.text = t.value;
});

// ---------------------------------------------------------------------------------------------------------------------
// clicks and drags
document.addEventListener("click", (e) => {
  const t = e.target.closest("button, input, label, [data-ticket], [data-board]");
  const pane = e.target.closest(".pane");
  if (!e.target.closest(".pmenu")) S.menu = null;
  if (pane && !S.phone) { if (pane.id === "side") S.sideFocus = true; else { const ws = curWs(); if (ws?.order.includes(pane.dataset.pane)) { ws.focus = pane.dataset.pane; S.sideFocus = false; } } }
  if (!t) { render(); return; }
  const d = t.dataset;
  if (d.tview) { openTicketView(d.tview); return; }
  if (d.open) { openPane(d.open); return; }
  if (d.board && !d.act) { goBoard(d.board); return; }
  if (d.ticket && !e.target.closest("button")) { openTicketView(d.ticket); return; }
  if (d.focuspane) { const ws = curWs(); if (ws?.order.includes(d.focuspane)) { ws.focus = d.focuspane; S.full = null; const n = S.panes[d.focuspane].node; n.classList.remove("flash"); void n.offsetWidth; n.classList.add("flash"); } render(); if (d.focuspane.startsWith("session/")) revealDecision(S.panes[d.focuspane]); return; }
  if (d.toc) { const p = S.panes[pane?.dataset.pane]; if (d.tocI !== undefined) S.tocAt[p.id] = Number(d.tocI); render(); scrollToKey(p, d.toc); return; }
  if (d.front) { S.phoneFront[S.cur] = d.front; render(); return; }
  if (d.speed) { S.speed = Number(d.speed); S.playing = true; render(); return; }
  if (d.seg) {
    if (d.seg === "filter") { S.filter = d.v; side.key = ""; }
    else if (d.seg.startsWith("win:")) { winView().data[d.seg.slice(4)] = d.v; renderWin(); }
    else mode[d.seg.slice(5)] = d.v;
    render(); return;
  }
  if (d.jump) { const f = pane?.querySelector(`.dfile[data-path="${d.jump}"]`); if (f) scrollBodyTo($(".pb", pane), f, "start"); return; }
  if (d.viewed) { if (t.checked) viewed.add(d.viewed); else viewed.delete(d.viewed); render(); return; }
  const id = d.pane ?? pane?.dataset.pane;
  switch (d.act) {
    case "choose": act(S.blocks[d.block], Number(d.i), e.target.closest(".pane, #tvbar, #dash")); break;
    case "words": startCardReply(S.blocks[d.block], "words", e.target.closest(".pane, #tvbar, #dash")); break;
    case "creply-send": { const ta = t.parentElement.querySelector("[data-creply]"); submitCardReply(d.block, ta.value); render(); break; }
    case "creply-cancel": S.cardReply = null; render(); break;
    case "undo": undo(S.blocks[d.block]); render(); break;
    case "dismiss": S.blocks[d.block].dismissed = true; bump(S.blocks[d.block]); render(); break;
    case "tv-back": closeTicketView(); break;
    case "jump-need": revealDecision(S.panes[id]); break;
    case "need": nextNeeds(); break;
    case "reconsider": reconsider(S.blocks[d.block]); render(); break;
    case "send-main": { const ta = $("#main-input"); sendMain(ta.value); ta.value = ""; render(); break; }
    case "max": toggleMax(id); break;
    case "min": minimize(id); break;
    case "restore": restore(d.pane); break;
    case "side-max": toggleSideMax(); break;
    case "float": S.menu = null; toggleFloat(id); break;
    case "close": S.menu = null; closePane(id); break;
    case "menu": { const r = t.getBoundingClientRect(); S.menu = { id, x: r.left, y: r.bottom + 4 }; render(); break; }
    case "toc": { S.menu = null; toggleToc(id); render(); break; }
    case "toc-prev": case "toc-next": { const p = S.panes[id]; const n = p.node.querySelectorAll(".toc-i").length; const cur = S.tocAt[id] ?? n - 1; const i = Math.max(0, Math.min(n - 1, cur + (d.act === "toc-next" ? 1 : -1))); S.tocAt[id] = i; render(); const it = p.node.querySelectorAll(".toc-i")[i]; if (it) scrollToKey(p, it.dataset.toc); break; }
    case "fold": { const opts = convOptions(pane.dataset.pane.split("/")[1]); opts.onToggle(d.key, "executor", d.kind); break; }
    case "phone-back": S.pview = "main"; side.key = ""; render(); break;
    case "direct-warn": S.menu = null; S.direct[d.tid] = "warn"; S.tickets[d.tid].rev++; render(); break;
    case "direct-open": S.direct[d.tid] = "open"; S.tickets[d.tid].rev++; render(); pane?.querySelector("[data-direct]")?.focus(); break;
    case "direct-off": S.direct[d.tid] = "off"; S.tickets[d.tid].rev++; render(); break;
    case "send-direct": { const ta = pane.querySelector("[data-direct]"); sendDirect(d.tid, ta.value); ta.value = ""; render(); break; }
    case "side": S.side = !S.side; if (!S.side) S.sideMax = false; side.key = ""; render(); break;
    case "new-board": openWin("board"); break;
    case "cmd": S.win = null; openWin("cmd"); break;
    case "win-close": closeWin(); break;
    case "win-help": S.win.help = !S.win.help; renderWin(); break;
    case "win-back": winMove(-1); break;
    case "win-fwd": winMove(1); break;
    case "win-next": winNext(); break;
    case "win-pick": winPick(Number(d.i)); break;
    case "help": S.help = !S.help; render(); break;
    case "play": S.playing = !S.playing; render(); break;
    case "skip": advance(5); render(); break;
    case "reset": location.search = ""; break;
    case "phone": S.framed = !S.framed; S.pview = "main"; for (const p of Object.values(S.panes)) p.key = ""; side.key = ""; renderTabs.key = ""; render(); break;
    default: render();
  }
});
let drag = null;
document.addEventListener("mousedown", (e) => {
  if (e.target.id === "grip") { drag = { kind: "side" }; e.preventDefault(); return; }
  const ph = e.target.closest(".floating .ph, .win > .win-h");
  if (!ph || e.target.closest("button")) return;
  if (ph.parentElement.classList.contains("win")) { const r = ph.parentElement.getBoundingClientRect(); drag = { kind: "win", dx: e.clientX - r.left, dy: e.clientY - r.top }; }
  else { const id = ph.parentElement.dataset.pane; const f = S.float[id]; drag = { kind: "pane", id, dx: e.clientX - f.x, dy: e.clientY - f.y }; }
  e.preventDefault();
});
addEventListener("mousemove", (e) => {
  if (!drag) return;
  if (drag.kind === "side") { S.sideW = Math.round(Math.min(760, Math.max(300, innerWidth - e.clientX))); render(); }
  else if (drag.kind === "win") { S.win.pos = { x: e.clientX - drag.dx, y: e.clientY - drag.dy }; const w = $("#layer .win"); Object.assign(w.style, { left: `${S.win.pos.x}px`, top: `${S.win.pos.y}px`, transform: "none" }); }
  else { const f = S.float[drag.id]; f.x = e.clientX - drag.dx; f.y = e.clientY - drag.dy; layout(); }
});
addEventListener("mouseup", () => { drag = null; });

// ---------------------------------------------------------------------------------------------------------------------
// clock
function advance(minutes) { const end = S.sim + minutes; while (S.sim < end) { S.sim = Math.min(end, S.sim + 0.05); tick(); } }
let last = performance.now();
function frame(now) {
  const dt = (now - last) / 1000;
  last = now;
  if (S.playing && !document.hidden) { advance(Math.min(dt, 0.25) * S.speed); render(); }
  requestAnimationFrame(frame);
}
addEventListener("resize", () => render());

// ---------------------------------------------------------------------------------------------------------------------
// start. URL parameters: at, pause, speed, board, open, focus, side=0, sidew, filter, view=phone, pview, toc, float,
// win (cmd, models, skills, settings, ticket, board), q, tv (a Ticket id: open its Ticket view from `board`),
// max (a pane id), min (pane ids, comma-separated), sidemax=1
S.ff = true;
advance(Number(params.get("at") || 0));
S.ff = false;
for (const spec of (params.get("open") || "").split(",").filter(Boolean)) {
  const [kind, ...rest] = spec.split("/");
  const ws = curWs();
  if (ws && paneExists(kind, rest.join("/")) && !ws.order.includes(spec)) { ws.order.push(spec); ws.focus = spec; }
}
if (params.get("focus") && curWs()) curWs().focus = params.get("focus");
if (params.get("front")) S.phoneFront[S.cur] = params.get("front");
render();
if (params.get("tv")) openTicketView(params.get("tv"));
if (params.get("float")) toggleFloat(params.get("float"));
for (const id of (params.get("min") || "").split(",").filter(Boolean)) minimize(id);
if (params.get("max")) toggleMax(params.get("max"));
if (params.get("sidemax") === "1") toggleSideMax();
if (params.get("toc")) { S.toc = params.get("toc"); render(); }
if (params.get("win")) { openWin(params.get("win")); const q = params.get("q"); if (q) { winView().q = q; renderWin(true); } }
requestAnimationFrame(frame);
window.proto = { S, openPane, toggleMax, minimize, restore, toggleSideMax, act, activeBlock, keyBlock, advance, render, openWin, goBoard, openTicketView, closeTicketView, undo };
