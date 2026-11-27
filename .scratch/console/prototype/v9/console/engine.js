// The console's content, separate from any layout: the simulated clock, the Tickets' scripts, the Main conversation,
// and what a person's answers do. Copied from the variants' engine (../../variants/shared/engine.js) with one addition:
// a Ticket can fail (`fail` in a script), which opens a decision of type "fail" (retry or drop) and marks its host in
// trouble while it stands. The data is v8's plus the failing T-110 (data9.js).
// A layout listens with on(): "needs" (a Ticket waits for a person), "self" (Main answered for the person),
// "start" (a Ticket's Executor started), "reconsider" (a person reopened Main's answer).

import { BASE, MAIN_MODEL, HOSTS, TICKETS, MAIN_SCRIPT, FILES, IMAGES, DIFFS, DIAGRAMS } from "./data9.js";
export { BASE, HOSTS, TICKETS, FILES, IMAGES, DIFFS, DIAGRAMS };

const MIN = 60000;
export const atOf = (sim) => BASE + Math.round(sim * MIN);
export const clockOf = (ms) => { const d = new Date(ms); return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`; };
export const hhmm = (sim) => clockOf(atOf(sim));
export const simOf = (ms) => (ms - BASE) / MIN;

// `rev` changes on every change to the content; a layout redraws a region when the revs it reads change.
export const E = { sim: 0, rev: 0, mainRev: 0, tickets: {}, main: [], blocks: {}, nextId: 1, mainScript: 0, diagrams: { ...DIAGRAMS } };
const nid = () => `e${E.nextId++}`;

const listeners = {};
export function on(name, fn) { (listeners[name] ??= []).push(fn); }
function emit(name, ...args) { for (const fn of listeners[name] ?? []) fn(...args); }

// ---------------------------------------------------------------------------------------------------------------------
// simulation
function pushMain(entry, at) { E.main.push({ type: "entry", entry: { id: nid(), at: atOf(at), role: "main", ...entry } }); E.mainRev++; E.rev++; }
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
  E.blocks[b.id] = b;
  E.main.push({ type: "block", id: b.id });
  E.mainRev++; E.rev++;
  return b;
}
export function bump(b) { b.rev++; E.mainRev++; E.rev++; if (E.tickets[b.tid]) E.tickets[b.tid].rev++; }

function startTicket(id, def, at) {
  E.tickets[id] = { id, def, state: "running", entries: [], term: [], rev: 0, steps: def.steps, ptr: 0, nextAt: at + def.steps[0][0], blocked: null, block: null, doneAt: null };
  E.rev++;
  emit("start", E.tickets[id]);
}
function exec(t, entry, at) {
  const e = { id: nid(), at: atOf(at), role: "executor", ...entry };
  if (e.kind === "report") e.text = e.text.replace("[report ticket]", `[report ticket ${t.id}]`);
  t.entries.push(e); t.rev++; E.rev++;
}
const ENDED = new Set(["done", "failed", "dropped"]);
export const ended = (t) => ENDED.has(t?.state);
function setState(t, state) { t.state = state; t.doneAt = ENDED.has(state) ? E.sim : null; t.rev++; E.mainRev++; E.rev++; }

function apply(t, act, at) {
  if (act.e) {
    let callId;
    for (const entry of act.e) {
      if (entry.kind === "tool_call") callId = nid();
      exec(t, entry.kind.startsWith("tool_") ? { ...entry, callId } : entry, at);
    }
  }
  if (act.term) { for (const text of act.term) t.term.push({ at, text }); t.rev++; E.rev++; }
  const asked = (q) => { exec(t, { kind: "report", text: `[report ticket] state: attention; reply in thread\nQuestion: ${q}` }, at); return t.entries.at(-1).id; };
  // The question's report entry is where its decision block is drawn in the session transcript.
  if (act.ask) { const entryId = asked(act.ask.question); t.block = pushBlock({ type: "ask", tid: t.id, entryId, ...act.ask }, at); t.blocked = "ask"; setState(t, "question"); emit("needs", t); }
  if (act.review) {
    t.block = pushBlock({ type: "review", tid: t.id, ...act.review }, at);
    exec(t, { kind: "verdict", text: t.block.id }, at);
    t.blocked = "review"; setState(t, "review"); emit("needs", t);
  }
  if (act.self) {
    asked(act.self.question);
    pushBlock({ type: "self", tid: t.id, ...act.self }, at);
    exec(t, { kind: "user", tag: "from Main", text: `Main answered: ${act.self.answer.replace(/\*/g, "")}` }, at);
    emit("self", t);
  }
  // A failure is a report with the failed state, and a decision for the person: retry it, or drop the Ticket.
  if (act.fail) {
    exec(t, { kind: "report", text: `[report ticket] state: failed; reply in thread\n${act.fail.topic}` }, at);
    t.block = pushBlock({ type: "fail", tid: t.id, entryId: t.entries.at(-1).id, ...act.fail }, at);
    t.blocked = "fail"; setState(t, "failed"); t.disk = true; emit("needs", t);
  }
  if (act.done) { exec(t, { kind: "stop", text: "Done · reported ready, nothing left to judge" }, at); setState(t, "done"); t.steps = []; mainSays(act.done, at); }
}
function tickTicket(t) {
  while (!t.blocked && t.ptr < t.steps.length && E.sim >= t.nextAt) {
    const at = t.nextAt;
    apply(t, t.steps[t.ptr][1], at);
    t.ptr++;
    if (!t.blocked && t.ptr < t.steps.length) t.nextAt = at + t.steps[t.ptr][0];
  }
}
function resumeTicket(t, steps) {
  if (steps) { t.steps = steps; t.ptr = 0; }
  t.blocked = null; t.block = null;
  if (t.ptr < t.steps.length) t.nextAt = E.sim + t.steps[t.ptr][0];
  setState(t, "running");
}
function tick() {
  while (E.mainScript < MAIN_SCRIPT.length && E.sim >= MAIN_SCRIPT[E.mainScript][0]) {
    const [at, act] = MAIN_SCRIPT[E.mainScript++];
    if (act.user) pushMain({ kind: "user", text: act.user }, at);
    if (act.mainCalls) mainCalls(act.mainCalls, at);
    if (act.main) mainSays(act.main, at);
  }
  for (const [id, def] of Object.entries(TICKETS)) if (!E.tickets[id] && E.sim >= def.start) startTicket(id, def, def.start);
  for (const t of Object.values(E.tickets)) tickTicket(t);
}
// The clock moves in steps of 3 simulated seconds, so a jump lands events in the order they were scripted.
export function advance(minutes) { const end = E.sim + minutes; while (E.sim < end) { E.sim = Math.min(end, E.sim + 0.05); tick(); } }

// ---------------------------------------------------------------------------------------------------------------------
// queries
export const allBlocks = () => E.main.filter((i) => i.type === "block").map((i) => E.blocks[i.id]);
export const openBlocks = () => allBlocks().filter((b) => b.state === "open" && b.type !== "self");
export const selfBlocks = () => allBlocks().filter((b) => b.type === "self");
export const reviewsOf = (tid) => allBlocks().filter((b) => b.type === "review" && b.tid === tid);
// A Ticket's decision: its newest question or review, open or settled.
export const decisionOf = (tid) => allBlocks().filter((b) => b.tid === tid && b.type !== "self").at(-1) ?? null;
export const openOf = (tid) => { const b = decisionOf(tid); return b?.state === "open" ? b : null; };
export const topicOf = (b) => b.topic ?? (b.reopened ? `reconsider: ${b.question}` : b.question);
export const settledText = (b) => b.state === "answered" ? `You chose: ${b.choice}` : b.state === "closed" ? "You closed it as done" : b.state === "sent back" ? `You sent it back: ${b.reason}` : b.state === "dropped" ? "You dropped it" : "You reopened Main's answer";
export const optionsOf = (b) => b.type === "ask" || b.type === "fail" ? b.options : ["Close as done", "Send back…"];
export const plain = (md) => md.replace(/\*\*?/g, "").replace(/:\s*$/, "").trim();
export function ticket(tid) { return E.tickets[tid] ?? (TICKETS[tid] ? { id: tid, def: TICKETS[tid], rev: -1, state: "queued", entries: [], term: [], steps: [], ptr: 0 } : null); }
export const live = (t) => t.state === "running" && t.steps.length > 0 && t.ptr < t.steps.length;
export function stateLabel(t) { return { running: "running", question: "needs you", review: "needs you · review", failed: "failed", dropped: "dropped", done: "done", queued: "queued" }[t?.state] ?? ""; }

// Simulated token use and cost: what the entries would have cost, so the numbers grow with the work.
const W_TOK = { assistant: 38000, thinking: 14000, tool_call: 6000, tool_result: 22000, user: 4000, report: 3000 };
export function tokens(t) { let n = 0; for (const e of t.entries) n += W_TOK[e.kind] ?? 0; return n + t.term.length * 900; }
export const elapsed = (t) => Math.max(0, Math.round((t.doneAt ?? E.sim) - t.def.start));
export const cost = (t) => tokens(t) / 1e6 * 3.4;
export function hostStats(host) {
  const ts = Object.values(E.tickets).filter((t) => t.def.host === host);
  const running = ts.filter((t) => !ended(t)).length;
  const queued = Object.values(TICKETS).filter((d) => d.host === host && d.start > E.sim).length;
  const wob = Math.round(Math.sin(E.sim * 1.7 + (host === "node" ? 2 : 0)) * 4);
  const load = Math.min(96, (host === "node" ? 14 : 18) + running * (host === "node" ? 52 : 17) + wob);
  const mem = host === "node" ? [9.1 + running * 4.2, 24] : [8.4 + running * 1.5, 16];
  // A host is in trouble only while a Ticket on it failed for a host reason (T-110: the disk is full); a retry clears
  // the build cache first, so the trouble ends with the person's answer.
  const full = ts.some((t) => t.disk);
  const disk = host === "node" ? (ts.some((t) => t.retried) ? 93 : 97) : 41;
  const trouble = full ? `disk ${disk}% full` : "";
  return { running, queued, load, mem, disk, trouble, done: ts.length - running };
}
// What a running Ticket is doing now, in one line.
export function nowLine(t) {
  for (let i = t.entries.length - 1; i >= 0; i--) {
    const e = t.entries[i];
    if (e.kind === "tool_call") { try { const a = JSON.parse(e.args); return a.step ?? a.command ?? a.path?.split("/").pop() ?? e.tool; } catch { return e.tool; } }
    if (e.kind === "assistant") return e.text.split("\n")[0].replace(/\*\*/g, "");
    if (e.kind === "thinking") return `thinking: ${e.text.split(". ")[0]}`;
  }
  return "starting";
}
// A Ticket's parts: its session, its review rounds, the diff once it edited, its terminal, its files and images.
export function partsOf(tid) {
  const t = E.tickets[tid];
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
  return out;
}
export function partExists(spec) {
  const [kind, ...rest] = spec.split("/");
  const arg = rest.join("/");
  if (kind === "session" || kind === "term") return !!E.tickets[arg];
  if (kind === "review") return reviewsOf(arg).length > 0;
  if (kind === "diff") return !!DIFFS[arg];
  if (kind === "file") return !!FILES[arg];
  if (kind === "image") return !!IMAGES[arg];
  if (kind === "mermaid") return !!E.diagrams[arg];
  if (kind === "card") return !!E.blocks[arg];
  return false;
}
export function ticketOfSpec(spec) {
  const [kind, ...rest] = spec.split("/");
  const arg = rest.join("/");
  if (["session", "term", "diff", "review"].includes(kind)) return arg;
  if (kind === "file") return FILES[arg]?.tid ?? null;
  if (kind === "image") return IMAGES[arg]?.tid ?? null;
  if (kind === "card") return E.blocks[arg]?.tid ?? null;
  return null;
}

// ---------------------------------------------------------------------------------------------------------------------
// a person's answers. A decision answered anywhere is the same block, so it closes everywhere at once.
export function answerAsk(b, choice) {
  const t = E.tickets[b.tid];
  b.state = "answered"; b.choice = choice; b.answeredAt = E.sim; bump(b);
  if (b.reopened) {
    const same = choice === b.mainAnswer;
    mainSays(same ? `Kept my answer for ${b.tid}.` : `Told ${b.tid}'s Executor to switch to your answer: *${choice}*. Work done on my answer may be redone.`, E.sim);
    exec(t, { kind: "user", tag: "from Main", text: same ? "The person kept Main's answer." : `The person reconsidered: ${choice}. Switch to it.` }, E.sim);
    if (t.blocked === "ask" && t.block === b) resumeTicket(t);
    return;
  }
  mainSays(`Passed your answer to ${b.tid}'s Executor: *${choice}*.`, E.sim);
  exec(t, { kind: "user", tag: "from Main", text: `The person answered: ${choice}.` }, E.sim);
  resumeTicket(t);
}
export function closeReview(b) {
  const t = E.tickets[b.tid];
  b.state = "closed"; b.answeredAt = E.sim; bump(b);
  exec(t, { kind: "stop", text: "Closed as done by you" }, E.sim);
  b.stopEntry = t.entries.at(-1);
  setState(t, "done"); t.blocked = null; t.steps = [];
  mainSays(t.def.done, E.sim);
}
export function sendBack(b, reason) {
  const t = E.tickets[b.tid];
  b.state = "sent back"; b.reason = reason; b.answeredAt = E.sim; bump(b);
  mainSays(`Sent ${b.tid} back to its Executor: ${reason}`, E.sim);
  exec(t, { kind: "user", tag: "from Main", text: `Sent back by the person: ${reason}` }, E.sim);
  resumeTicket(t, t.def.sendBack);
}
export function reconsider(b) {
  const t = E.tickets[b.tid];
  b.state = "reconsidered"; bump(b);
  exec(t, { kind: "report", text: `[report ticket ${b.tid}] state: attention; reply in thread\nQuestion (reopened by you): ${b.question}` }, E.sim);
  const entryId = t.entries.at(-1).id;
  const ask = pushBlock({ type: "ask", tid: b.tid, reopened: true, entryId, mainAnswer: plain(b.answer), topic: "reconsider Main's answer", question: b.question, context: `You reopened the answer Main gave for you at ${hhmm(b.at)}.`, why: `Main's answer was: ${b.answer} Its reason: ${b.reason}`, options: [plain(b.answer), ...b.alternatives] }, E.sim);
  if (t.state !== "done") { t.blocked = "ask"; t.block = ask; setState(t, "question"); }
  emit("reconsider", b.tid);
}
// A failed Ticket: retry it (its script's `retry`), or drop it. Words count as a retry with those instructions.
function retryFailed(b, choice) {
  const t = E.tickets[b.tid];
  b.state = "answered"; b.choice = choice; b.answeredAt = E.sim; bump(b);
  t.disk = false; t.retried = true;
  mainSays(`Passed your answer to ${b.tid}'s Executor: *${choice}*.`, E.sim);
  exec(t, { kind: "user", tag: "from Main", text: `The person answered: ${choice}.` }, E.sim);
  resumeTicket(t, t.def.retry);
}
function dropFailed(b) {
  const t = E.tickets[b.tid];
  b.state = "dropped"; b.answeredAt = E.sim; bump(b);
  exec(t, { kind: "stop", text: "Dropped by you" }, E.sim);
  b.stopEntry = t.entries.at(-1);
  t.blocked = null; t.steps = []; setState(t, "dropped");
  mainSays(`Dropped ${b.tid}. The node's disk is still 97 % full.`, E.sim);
}
// Undo puts an answered decision back to open: the Executor is told to hold, and the card opens again everywhere.
// Only the Ticket's newest decision can be undone, and not once a question's Ticket has finished.
export function canUndo(b) {
  if (b.type === "self" || b.state === "open" || decisionOf(b.tid) !== b) return false;
  if (b.type === "fail") return b.state === "dropped";
  return b.type === "review" || E.tickets[b.tid].state !== "done";
}
export function undo(b) {
  if (!canUndo(b)) return;
  const t = E.tickets[b.tid];
  const was = settledText(b).replace(/^You /, "your ");
  if (b.stopEntry) { t.entries = t.entries.filter((e) => e !== b.stopEntry); b.stopEntry = null; t.doneAt = null; }
  else exec(t, { kind: "user", tag: "from Main", text: "The person took their answer back. Hold until they answer again." }, E.sim);
  b.state = "open"; b.dismissed = false; delete b.choice; delete b.reason; delete b.answeredAt; bump(b);
  t.blocked = b.type; t.block = b;
  if (b.type === "review" || b.type === "fail") { t.steps = []; t.ptr = 0; }
  setState(t, b.type === "ask" ? "question" : b.type === "fail" ? "failed" : "review");
  mainSays(`You took back ${was} on ${b.tid}. I told its Executor to hold.`, E.sim);
}
// Option i of a decision: a question's answer, or a review's close (0); send back (1) needs words, so it returns "words".
export function choose(b, i) {
  if (!b || b.state !== "open") return null;
  if (b.type === "ask") { answerAsk(b, b.options[i]); return "done"; }
  if (b.type === "fail") { if (i === 0) retryFailed(b, b.options[0]); else dropFailed(b); return "done"; }
  if (i === 0) { closeReview(b); return "done"; }
  return "words";
}
export function answerInWords(b, text) {
  text = text.trim();
  if (!text || b?.state !== "open") return false;
  if (b.type === "review") sendBack(b, text); else if (b.type === "fail") retryFailed(b, text); else answerAsk(b, text);
  return true;
}
export function sendMain(text) {
  text = text.trim();
  if (!text) return;
  pushMain({ kind: "user", text }, E.sim);
  const tid = text.match(/\bT-\d{3}\b/)?.[0];
  if (tid && E.tickets[tid]) {
    exec(E.tickets[tid], { kind: "user", tag: "from Main", text: `From the person, through Main: ${text}` }, E.sim);
    mainSays(`Passed to ${tid}'s Executor with the Ticket attached.`, E.sim);
  } else mainSays("Noted. I'll apply it to the open Tickets where it fits.", E.sim);
}
export function sendDirect(tid, text) {
  text = text.trim();
  const t = E.tickets[tid];
  if (!text || !t) return;
  exec(t, { kind: "user", tag: "you", text }, E.sim);
  exec(t, { kind: "assistant", text: "Understood. I'll take that into account for the rest of this Ticket.", model: "anthropic/claude-sonnet-5-5" }, E.sim);
}
