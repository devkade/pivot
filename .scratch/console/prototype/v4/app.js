// Pivot console prototype v4: one window of panes around one global Main conversation.
// Chat and Executor sessions are drawn by Pivot's own renderer (renderer/*.js copied from packages/host); rich.js adds
// tables, Mermaid through Pele, Ticket chips and pane links. Everything else here is the prototype: fake data, a
// simulated clock, tiling and keys.

import { buildRows, toggleFold, defaultLevel } from "./renderer/model.js";
import { renderRows } from "./renderer/transcript.js";
import { renderRichInto, drawDiagram, linkify } from "./renderer/rich.js";
import { BASE, MAIN_MODEL, HOSTS, TICKETS, MAIN_SCRIPT, FILES, IMAGES, DIFFS, DIAGRAMS } from "./data.js";

const $ = (sel, root = document) => root.querySelector(sel);
const h = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text !== undefined) n.textContent = text; return n; };
const GAP = 6;
const MIN = 60000;
const atOf = (sim) => BASE + Math.round(sim * MIN);
const hhmm = (sim) => { const d = new Date(atOf(sim)); return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`; };
const params = new URLSearchParams(location.search);

// ---------------------------------------------------------------------------------------------------------------------
// state
const WS = [
  { id: "central", key: "1", label: "central", sub: HOSTS.central },
  { id: "node", key: "2", label: "node", sub: HOSTS.node },
  { id: "needs", key: "3", label: "needs you", sub: "" },
];
const S = {
  sim: 0, speed: Number(params.get("speed") || 1), playing: params.get("pause") !== "1",
  tickets: {}, main: [], mainRev: 0, blocks: {}, nextId: 1, mainScript: 0,
  ws: Object.fromEntries(WS.map((w) => [w.id, { order: ["main"], focus: "main" }])),
  cur: params.get("ws") || "central", ratio: {}, full: null, leader: false,
  panes: {}, phone: false, framed: params.get("view") === "phone",
  reply: null, direct: {}, folds: new Map(), cards: new Map(), diagrams: { ...DIAGRAMS },
  filter: { central: "all", node: "all", needs: "needs" }, help: false,
};
const nid = () => `e${S.nextId++}`;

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
function bump(b) { b.rev++; S.mainRev++; }

function startTicket(id, at) {
  const def = TICKETS[id];
  S.tickets[id] = { id, def, state: "running", entries: [], term: [], rev: 0, steps: def.steps, ptr: 0, nextAt: at + def.steps[0][0], blocked: null, block: null };
}
function exec(t, entry, at) {
  const e = { id: nid(), at: atOf(at), role: "executor", ...entry };
  if (e.kind === "report") e.text = e.text.replace("[report ticket]", `[report ticket ${t.id}]`);
  t.entries.push(e); t.rev++;
}
function setState(t, state) { t.state = state; t.rev++; S.mainRev++; }

function apply(t, act, at) {
  if (act.e) {
    // a tool call and its result share a call id
    let callId;
    for (const entry of act.e) {
      if (entry.kind === "tool_call") callId = nid();
      exec(t, entry.kind.startsWith("tool_") ? { ...entry, callId } : entry, at);
    }
  }
  if (act.term) { for (const text of act.term) t.term.push({ at, text }); t.rev++; }
  const asked = (q) => exec(t, { kind: "report", text: `[report ticket] state: attention; reply in thread\nQuestion: ${q}` }, at);
  if (act.ask) { asked(act.ask.question); t.block = pushBlock({ type: "ask", tid: t.id, ...act.ask }, at); t.blocked = "ask"; setState(t, "question"); toastNeeds(t); }
  if (act.review) { t.block = pushBlock({ type: "review", tid: t.id, ...act.review }, at); t.blocked = "review"; setState(t, "review"); toastNeeds(t); }
  if (act.self) {
    asked(act.self.question);
    pushBlock({ type: "self", tid: t.id, ...act.self }, at);
    exec(t, { kind: "user", tag: "from Main", text: `Main answered: ${act.self.answer.replace(/\*/g, "")}` }, at);
    toast(`Main answered ${t.id}'s question for you`, "self");
  }
  if (act.done) { setState(t, "done"); t.steps = []; mainSays(act.done, at); }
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
  for (const [id, def] of Object.entries(TICKETS)) if (!S.tickets[id] && S.sim >= def.start) startTicket(id, def.start);
  for (const t of Object.values(S.tickets)) tickTicket(t);
}

// ---------------------------------------------------------------------------------------------------------------------
// a person's actions
const openBlocks = () => S.main.filter((i) => i.type === "block").map((i) => S.blocks[i.id]).filter((b) => b.state === "open" && b.type !== "self");
const activeBlock = () => openBlocks()[0] ?? null;

function answerAsk(b, choice) {
  const t = S.tickets[b.tid];
  b.state = "answered"; b.choice = choice; b.answeredAt = S.sim; bump(b);
  if (b.reopened) {
    const same = choice === b.mainAnswer;
    mainSays(same ? `Kept my answer for ${b.tid}.` : `Told ${b.tid}'s Executor to switch to your answer: *${choice}*. Work done on my answer may be redone.`, S.sim);
    exec(t, { kind: "user", tag: "from Main", text: same ? "The person kept Main's answer." : `The person reconsidered: ${choice}. Switch to it.` }, S.sim);
    if (!same) exec(t, { kind: "assistant", text: `Switching to the person's answer: ${choice}.`, model: "anthropic/claude-sonnet-5-5" }, S.sim);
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
  const ask = pushBlock({ type: "ask", tid: b.tid, reopened: true, mainAnswer: plain(b.answer), question: b.question, context: `You reopened the answer Main gave for you at ${hhmm(b.at)}.`, why: `Main's answer was: ${b.answer} Its reason: ${b.reason}`, options: [plain(b.answer), ...b.alternatives] }, S.sim);
  if (t.state !== "done") { t.blocked = "ask"; t.block = ask; setState(t, "question"); }
  focusPane("main");
  requestAnimationFrame(() => scrollToBlock(ask.id));
}
const plain = (md) => md.replace(/\*\*?/g, "").replace(/:\s*$/, "").trim();

function act(b, i) {
  if (!b || b.state !== "open") return;
  if (b.type === "ask") answerAsk(b, b.options[i]);
  else if (b.type === "review") {
    if (i === 0) closeReview(b);
    else if (i === 1) startReply(b, "sendback");
  }
  render();
}

function startReply(b, mode) {
  S.reply = { id: b.id, mode };
  focusPane("main");
  render();
  const box = $("#main-input");
  if (box) {
    if (mode === "sendback" && !box.value) box.value = b.sendBack || "";
    box.focus();
    box.setSelectionRange(box.value.length, box.value.length);
  }
}

function sendMain(text) {
  text = text.trim();
  if (!text) return;
  const r = S.reply;
  S.reply = null;
  if (r) {
    const b = S.blocks[r.id];
    if (b?.state === "open") {
      if (r.mode === "sendback") return sendBack(b, text);
      return answerAsk(b, text);
    }
  }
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

// ---------------------------------------------------------------------------------------------------------------------
// panes
const KIND = {
  main: { glyph: "◆" }, session: { glyph: "▸" }, diff: { glyph: "±" }, term: { glyph: "$" },
  file: { glyph: "¶" }, image: { glyph: "▣" }, mermaid: { glyph: "◇" },
};
function paneExists(kind, arg) {
  if (kind === "main") return true;
  if (kind === "session" || kind === "term") return !!S.tickets[arg];
  if (kind === "diff") return !!DIFFS[arg];
  if (kind === "file") return !!FILES[arg];
  if (kind === "image") return !!IMAGES[arg];
  if (kind === "mermaid") return !!S.diagrams[arg];
  return false;
}
function ticketOf(p) {
  if (["session", "term", "diff"].includes(p.kind)) return p.arg;
  if (p.kind === "file") return FILES[p.arg]?.tid;
  if (p.kind === "image") return IMAGES[p.arg]?.tid;
  return null;
}

function getPane(id) {
  if (S.panes[id]) return S.panes[id];
  const [kind, ...rest] = id.split("/");
  const arg = rest.join("/");
  const node = h("section", `pane pane-${kind} enter`);
  node.dataset.pane = id;
  node.innerHTML = `<header class="ph"></header><div class="pbar"></div><div class="pb"></div><footer class="pf"></footer>`;
  const p = { id, kind, arg, node, key: "", scroll: true };
  S.panes[id] = p;
  $("#ws").append(node);
  requestAnimationFrame(() => requestAnimationFrame(() => node.classList.remove("enter")));
  const body = $(".pb", node);
  body.addEventListener("scroll", () => { p.scroll = body.scrollHeight - body.scrollTop - body.clientHeight < 40; });
  return p;
}

function openPane(spec) {
  const [kind, ...rest] = spec.split("/");
  const arg = rest.join("/");
  if (!paneExists(kind, arg)) { toast(`${spec}: nothing there yet`); return; }
  const ws = S.ws[S.cur];
  if (!ws.order.includes(spec)) ws.order.push(spec);
  S.full = null;
  focusPane(spec);
  const p = getPane(spec);
  p.node.classList.remove("flash"); void p.node.offsetWidth; p.node.classList.add("flash");
  render();
}
function closePane(id) {
  if (id === "main") { toast("Main stays: it is the one conversation"); return; }
  const ws = S.ws[S.cur];
  const i = ws.order.indexOf(id);
  if (i < 0) return;
  ws.order.splice(i, 1);
  if (S.full === id) S.full = null;
  if (ws.focus === id) ws.focus = ws.order[Math.max(0, i - 1)];
  const p = S.panes[id];
  if (p && !Object.values(S.ws).some((w) => w.order.includes(id))) {
    p.node.classList.add("leaving");
    setTimeout(() => { p.node.remove(); delete S.panes[id]; }, 180);
  }
  render();
}
function focusPane(id) { const ws = S.ws[S.cur]; if (ws.order.includes(id)) ws.focus = id; }

// ---------------------------------------------------------------------------------------------------------------------
// layout: dwindle. Each pane takes its share of what is left, so the newest pane lands bottom-right.
function rects(order, W, H) {
  const out = {};
  let free = { x: 0, y: 0, w: W, h: H };
  order.forEach((id, i) => {
    if (i === order.length - 1) { out[id] = free; return; }
    const r = S.ratio[id] ?? (i === 0 ? 0.44 : 0.5);
    if (free.w >= free.h * 1.1) {
      const w1 = Math.round((free.w - GAP) * r);
      out[id] = { x: free.x, y: free.y, w: w1, h: free.h };
      free = { x: free.x + w1 + GAP, y: free.y, w: free.w - w1 - GAP, h: free.h };
    } else {
      const h1 = Math.round((free.h - GAP) * r);
      out[id] = { x: free.x, y: free.y, w: free.w, h: h1 };
      free = { x: free.x, y: free.y + h1 + GAP, w: free.w, h: free.h - h1 - GAP };
    }
  });
  return out;
}

function layout() {
  const area = $("#ws").getBoundingClientRect();
  const ws = S.ws[S.cur];
  const W = area.width, H = area.height;
  let rs;
  if (S.phone) rs = { [S.phoneFront ?? "main"]: { x: 0, y: 0, w: W, h: H } };
  else if (S.full && ws.order.includes(S.full)) rs = { [S.full]: { x: 0, y: 0, w: W, h: H } };
  else rs = rects(ws.order, W, H);
  for (const p of Object.values(S.panes)) {
    const r = rs[p.id];
    p.node.classList.toggle("hidden", !r);
    p.node.classList.toggle("focus", !S.phone && ws.focus === p.id && ws.order.length > 1);
    if (r) Object.assign(p.node.style, { left: `${r.x}px`, top: `${r.y}px`, width: `${r.w}px`, height: `${r.h}px` });
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// rendering helpers
const chipState = (tid) => `st-${S.tickets[tid]?.state ?? "queued"}`;
const richOpts = { chip: chipState, diagramId: (src) => { const id = `d${hash(src)}`; if (!S.diagrams[id]) S.diagrams[id] = { title: "Diagram from the Main chat", source: src }; return id; } };
function hash(text) { let x = 5381; for (let i = 0; i < text.length; i++) x = (x * 33 + text.charCodeAt(i)) >>> 0; return x.toString(36); }
function rich(node, text) { renderRichInto(node, text, richOpts); return node; }
function md(text, cls = "prose") { return rich(h("div", cls), text); }

function stateLabel(t) { return { running: "running", question: "needs you", review: "needs you · review", done: "done", queued: "queued" }[t?.state] ?? ""; }

function head(p, title, sub, extra = []) {
  const ph = $(".ph", p.node);
  ph.replaceChildren();
  const tid = ticketOf(p);
  const left = h("div", "ph-t");
  if (S.phone && p.id !== "main") {
    const back = h("button", "back", "‹ Main");
    back.dataset.act = "phone-back";
    left.append(back);
  }
  left.append(h("span", "glyph", KIND[p.kind].glyph));
  if (tid) {
    const chip = h("button", `tchip ${chipState(tid)}`);
    chip.dataset.open = `session/${tid}`;
    chip.append(h("span", "dot"), tid);
    left.append(chip);
  }
  left.append(h("span", "ttl", title));
  if (sub) left.append(h("span", "sub", sub));
  const right = h("div", "ph-r");
  right.append(...extra);
  if (!S.phone) {
    const full = h("button", "ib", S.full === p.id ? "⤡" : "⤢"); full.dataset.act = "full"; full.title = "Fullscreen (` f)";
    right.append(full);
    if (p.id !== "main") { const x = h("button", "ib", "×"); x.dataset.act = "close"; x.title = "Close (` q)"; right.append(x); }
  }
  ph.append(left, right);
}
function bar(p, ...nodes) { const b = $(".pbar", p.node); b.replaceChildren(...nodes); b.hidden = nodes.length === 0; }
function foot(p, ...nodes) { const f = $(".pf", p.node); f.replaceChildren(...nodes); f.hidden = nodes.length === 0; }
function link(label, open) { const b = h("button", "plink", label); b.dataset.open = open; return b; }
function seg(name, value, options) {
  const box = h("div", "seg");
  for (const [v, label] of options) { const b = h("button", v === value ? "on" : "", label); b.dataset.seg = name; b.dataset.v = v; box.append(b); }
  return box;
}
function stick(p, fn) {
  const body = $(".pb", p.node);
  const keep = p.scroll;
  const top = body.scrollTop;
  fn(body);
  if (keep) body.scrollTop = body.scrollHeight; else body.scrollTop = top;
}

// ---------------------------------------------------------------------------------------------------------------------
// Main pane
const mainNodes = new Map();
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
const lastRows = new Map();

function rowNodes(entries, conv, role) {
  const { rows, runningRowId } = buildRows(entries, { role });
  lastRows.set(conv, [...(lastRows.get(conv) ?? []).filter((r) => !rows.includes(r)), ...rows]);
  const opts = { ...convOptions(conv), runningRowId };
  return rows.map((row) => {
    const level = opts.overrides.get(row.key) ?? defaultLevel(row.kind, row.role);
    const key = `${conv}|${row.key}|${level}|${row.items?.length ?? 0}|${row.items?.map((i) => i.status).join("") ?? ""}|${row.id === runningRowId}|${(row.text ?? "").length}`;
    if (conv === "main" && mainNodes.has(key)) return mainNodes.get(key);
    const node = renderRows([row], opts).firstElementChild;
    if (row.kind === "assistant") rich($(".prose", node), row.text);
    else if (row.kind === "user") linkify($(".bubble", node) ?? node, chipState);
    else if (row.kind === "report") linkify(node, chipState);
    if (conv === "main") mainNodes.set(key, node);
    return node;
  });
}

function blockNode(b) {
  const key = `blk|${b.id}|${b.rev}|${activeBlock() === b}|${S.tickets[b.tid]?.state}`;
  if (mainNodes.has(key)) return mainNodes.get(key);
  const active = activeBlock() === b;
  const t = S.tickets[b.tid];
  const status = b.type === "self" ? "" : b.state === "open" ? " open" : " settled";
  const node = h("div", `blk blk-${b.type}${status}${active ? " active" : ""}`);
  node.dataset.block = b.id;
  const hd = h("div", "blk-h");
  const kindText = b.type === "self" ? "Main answered for you" : b.type === "review" ? "Needs you · review" : b.reopened ? "Needs you · reconsidering" : "Needs you · question";
  hd.append(h("span", "blk-k", kindText));
  const chip = h("button", `tchip ${chipState(b.tid)}`); chip.dataset.open = `session/${b.tid}`; chip.append(h("span", "dot"), b.tid);
  hd.append(chip, h("span", "blk-title", t?.def.title ?? ""), h("span", "sp"), h("time", "ts", hhmm(b.at)));
  node.append(hd);

  if (b.type === "self") {
    const qa = h("div", "qa");
    qa.append(h("div", "qa-l", `${b.tid} asked`), md(b.question, "prose qa-v"), h("div", "qa-l", "Main answered"), md(b.answer, "prose qa-v strong"), h("div", "qa-l", "Because"), md(b.reason, "prose qa-v muted"));
    node.append(qa);
    const f = h("div", "blk-f");
    if (b.state === "reconsidered") f.append(h("span", "muted", "You reopened this answer below."));
    else {
      f.append(h("span", "muted", "Not sent to you."));
      if (t?.state !== "done") { const rc = h("button", "btn quiet", "Reconsider"); rc.dataset.act = "reconsider"; rc.dataset.block = b.id; f.append(rc); }
    }
    node.append(f);
    mainNodes.set(key, node);
    return node;
  }

  // inform
  if (b.type === "ask") {
    if (b.context) node.append(md(b.context, "prose inform"));
    if (b.why) node.append(md(b.why, "prose why"));
    node.append(md(`**${b.question}**`, "prose ask-q"));
  } else {
    node.append(md(b.summary, "prose inform"));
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
    table.append(tb); tbl.append(table); node.append(tbl);
  }

  // judge
  if (b.state === "open") {
    const opts = h("div", "opts");
    const labels = b.type === "ask" ? b.options : ["Close as done", "Send back…"];
    labels.forEach((label, i) => {
      const o = h("button", "opt");
      o.dataset.act = "choose"; o.dataset.block = b.id; o.dataset.i = i;
      o.append(h("span", "n", String(i + 1)), h("span", "ol", label));
      if (active) { const k = h("span", "keys"); k.innerHTML = `<kbd>Alt</kbd><kbd>${i + 1}</kbd>`; o.append(k); }
      opts.append(o);
    });
    node.append(opts);
    const f = h("div", "blk-f");
    if (b.type === "ask") { const w = h("button", "btn quiet", "Answer in words"); w.dataset.act = "words"; w.dataset.block = b.id; f.append(w); }
    else { const d = link("Open diff", `diff/${b.tid}`); f.append(d); if (active) { const k = h("span", "keys"); k.innerHTML = "<kbd>Alt</kbd><kbd>D</kbd>"; f.append(k); } }
    if (active) f.append(h("span", "hint", b.type === "ask" ? "Alt+1…" + b.options.length + " to choose" : "Alt+1 close · Alt+2 send back"));
    node.append(f);
  } else {
    const done = h("div", "settle");
    const text = b.state === "answered" ? `You chose: ${b.choice}` : b.state === "closed" ? "You closed it as done" : `You sent it back: ${b.reason}`;
    done.append(h("span", "check", "✓"), h("span", "", text), h("span", "sp"), h("time", "ts", hhmm(b.answeredAt)));
    node.append(done);
  }
  mainNodes.set(key, node);
  return node;
}

function renderMain(p) {
  const filter = S.filter[S.cur];
  const open = openBlocks().length;
  const key = `${S.mainRev}|${filter}|${S.phone}|${S.full === p.id}|${S.reply?.id}|${S.reply?.mode}`;
  if (p.key === key) return;
  p.key = key;
  head(p, "Main", "one conversation for every Ticket", [seg("filter", filter, [["all", "All"], ["needs", open ? `Needs you · ${open}` : "Needs you"]])]);
  bar(p);
  stick(p, (body) => {
    let col = $(".col", body);
    if (!col) { col = h("div", "col"); body.append(col); }
    const nodes = [];
    if (filter === "needs") {
      const opens = openBlocks();
      if (!opens.length) nodes.push(h("div", "empty-note", "Nothing needs you right now."));
      for (const b of opens) nodes.push(blockNode(b));
      const selfs = S.main.filter((i) => i.type === "block" && S.blocks[i.id].type === "self").map((i) => S.blocks[i.id]);
      if (selfs.length) { nodes.push(h("div", "divider-l", "Main answered for you")); for (const b of selfs) nodes.push(blockNode(b)); }
    } else {
      let run = [];
      const flush = () => { if (run.length) nodes.push(...rowNodes(run, "main", "main")); run = []; };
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
  // composer
  const f = $(".pf", p.node);
  if (!$("#main-input", f)) {
    f.innerHTML = `<div class="composer"><div class="reply" hidden></div><div class="cin"><textarea id="main-input" rows="1" placeholder="Message Main…"></textarea><button class="send" data-act="send-main">Send</button></div><div class="chint"></div></div>`;
  }
  const r = S.reply && S.blocks[S.reply.id];
  const reply = $(".reply", f);
  reply.hidden = !r;
  if (r) {
    reply.replaceChildren(h("span", "", S.reply.mode === "sendback" ? `Send ${r.tid} back · what is missing?` : `Answer ${r.tid} in your words`), (() => { const x = h("button", "ib", "×"); x.dataset.act = "reply-cancel"; return x; })());
  }
  const ab = activeBlock();
  $(".chint", f).textContent = ab ? `${ab.tid} needs you · Alt+1…${ab.type === "ask" ? ab.options.length : 2} in the card` : "Enter sends · Shift+Enter new line · ` ? keys";
}

function scrollToBlock(id) {
  const node = document.querySelector(`[data-block="${id}"]`);
  node?.scrollIntoView({ block: "center", behavior: "smooth" });
  node?.classList.remove("flash"); void node?.offsetWidth; node?.classList.add("flash");
}

// ---------------------------------------------------------------------------------------------------------------------
// Executor session
function renderSession(p) {
  const t = S.tickets[p.arg];
  const d = S.direct[t.id] ?? "off";
  const key = `${t.rev}|${d}|${S.phone}|${S.full === p.id}`;
  if (p.key === key) return;
  p.key = key;
  head(p, t.def.title, `${t.def.host} · ${HOSTS[t.def.host]} · ${stateLabel(t)}`);
  const links = [];
  if (DIFFS[t.id]) links.push(link("diff", `diff/${t.id}`));
  links.push(link("terminal", `term/${t.id}`));
  for (const [label, id] of t.def.files) links.push(link(label, `file/${id}`));
  bar(p, h("span", "bar-l", "Executor session"), ...links, h("span", "sp"), h("span", "mono muted", t.def.cwd));
  stick(p, (body) => {
    let rows = $(".rows", body);
    if (!rows) { rows = h("div", "rows"); body.append(rows); }
    rows.replaceChildren(...rowNodes(t.entries, t.id, "executor"));
    if (t.state === "running" && t.steps.length) { const w = h("div", "working"); w.append(h("span", "wdot"), "working"); rows.append(w); }
  });
  if (d === "off") {
    const btn = h("button", "btn dashed", "Direct intervention…"); btn.dataset.act = "direct-warn"; btn.dataset.tid = t.id;
    const to = h("button", "plink", "Talk to Main"); to.dataset.act = "to-main";
    const msg = h("span", "muted"); msg.append(to, " about this Ticket, in the Main chat.");
    foot(p, msg, h("span", "sp"), btn);
  } else if (d === "warn") {
    const ok = h("button", "btn warn", "Open anyway"); ok.dataset.act = "direct-open"; ok.dataset.tid = t.id;
    const no = h("button", "btn quiet", "Cancel"); no.dataset.act = "direct-off"; no.dataset.tid = t.id;
    foot(p, h("span", "warn-t", "Last resort: this skips Main, so Main neither weighs nor remembers it."), h("span", "sp"), ok, no);
  } else {
    const cin = h("div", "cin");
    const ta = h("textarea"); ta.rows = 1; ta.placeholder = `Direct to ${t.id}'s Executor (Main bypassed)…`; ta.dataset.direct = t.id;
    const send = h("button", "send", "Send"); send.dataset.act = "send-direct"; send.dataset.tid = t.id;
    const x = h("button", "ib", "×"); x.dataset.act = "direct-off"; x.dataset.tid = t.id; x.title = "Close direct intervention";
    cin.append(ta, send, x);
    foot(p, cin);
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// diff
const viewed = new Set();
function renderDiff(p) {
  const files = DIFFS[p.arg];
  const t = S.tickets[p.arg];
  const b = t?.block?.type === "review" && t.block.state === "open" ? t.block : null;
  const key = `${t?.rev}|${[...viewed].join()}|${S.phone}|${S.full === p.id}|${b?.id}`;
  if (p.key === key) return;
  p.key = key;
  let add = 0, del = 0;
  for (const f of files) for (const hk of f.hunks) for (const l of hk.lines) { if (l[0] === "+") add++; if (l[0] === "-") del++; }
  head(p, "diff", `${files.length} file${files.length > 1 ? "s" : ""}`);
  const stats = h("span", "dstat"); stats.append(h("span", "add", `+${add}`), " ", h("span", "del", `−${del}`));
  const seen = files.filter((f) => viewed.has(`${p.arg}:${f.path}`)).length;
  bar(p, stats, h("span", "muted", `${seen}/${files.length} viewed`), h("span", "sp"), ...files.map((f) => { const b2 = h("button", "plink mono", f.path.split("/").pop()); b2.dataset.jump = f.path; return b2; }));
  const body = $(".pb", p.node);
  body.replaceChildren();
  for (const f of files) {
    const sec = h("div", "dfile"); sec.dataset.path = f.path;
    const fh = h("div", "dfh");
    let a = 0, d = 0; for (const hk of f.hunks) for (const l of hk.lines) { if (l[0] === "+") a++; if (l[0] === "-") d++; }
    const cb = h("label", "viewed"); const input = h("input"); input.type = "checkbox"; input.checked = viewed.has(`${p.arg}:${f.path}`); input.dataset.viewed = `${p.arg}:${f.path}`; cb.append(input, " viewed");
    fh.append(h("span", "mono", f.path), h("span", "sp"), h("span", "add", `+${a}`), h("span", "del", `−${d}`), cb);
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
  if (b) {
    const c = h("button", "btn primary", "Close as done"); c.dataset.act = "choose"; c.dataset.block = b.id; c.dataset.i = 0;
    const s = h("button", "btn", "Send back…"); s.dataset.act = "choose"; s.dataset.block = b.id; s.dataset.i = 1;
    foot(p, h("span", "muted", "Waiting for your review"), h("span", "sp"), c, s);
  } else foot(p, h("span", "muted", t?.state === "done" ? "Closed as done." : "No review pending."));
}

// ---------------------------------------------------------------------------------------------------------------------
// terminal
function renderTerm(p) {
  const t = S.tickets[p.arg];
  const key = `${t.term.length}|${t.state}|${S.phone}|${S.full === p.id}`;
  if (p.key === key) return;
  p.key = key;
  const live = t.state === "running" && t.steps.length > 0;
  head(p, "terminal", "read-only");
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

// ---------------------------------------------------------------------------------------------------------------------
// file, image, mermaid
const mode = {};
function renderFile(p) {
  const f = FILES[p.arg];
  const m = mode[p.id] ?? "rendered";
  const key = `${m}|${S.phone}|${S.full === p.id}`;
  if (p.key === key) return;
  p.key = key;
  head(p, f.name, "");
  bar(p, h("span", "mono muted path", f.path), h("span", "sp"), seg(`mode:${p.id}`, m, [["rendered", "Rendered"], ["source", "Source"]]));
  const body = $(".pb", p.node);
  body.replaceChildren();
  const col = h("div", "col doc");
  col.append(m === "source" ? h("pre", "code src", f.text) : rich(h("div", "prose"), f.text));
  body.append(col);
  foot(p);
}
function renderImage(p) {
  const img = IMAGES[p.arg];
  const m = mode[p.id] ?? "fit";
  const key = `${m}|${S.phone}|${S.full === p.id}`;
  if (p.key === key) return;
  p.key = key;
  head(p, img.name, "");
  bar(p, seg(`mode:${p.id}`, m, [["fit", "Fit"], ["actual", "Actual size"]]), h("span", "sp"), h("span", "mono muted", `image/png · ${img.size}`));
  const body = $(".pb", p.node);
  body.replaceChildren();
  const box = h("div", `imgbox ${m}`);
  const el = h("img"); el.src = img.src; el.alt = img.name;
  box.append(el);
  body.append(box);
  const meta = h("dl", "meta");
  meta.innerHTML = "<dt>From</dt><dd></dd><dt>Path</dt><dd class=mono></dd>";
  meta.children[1].textContent = `${img.tid} · ${img.by}`;
  meta.children[3].textContent = img.path;
  foot(p, meta);
}
function renderMermaid(p) {
  const d = S.diagrams[p.arg];
  const m = mode[p.id] ?? "diagram";
  const key = `${m}|${S.phone}|${S.full === p.id}`;
  if (p.key === key) return;
  p.key = key;
  head(p, d.title, "");
  bar(p, h("span", "muted", "Mermaid, drawn by Pele"), h("span", "sp"), seg(`mode:${p.id}`, m, [["diagram", "Diagram"], ["source", "Source"]]));
  const body = $(".pb", p.node);
  body.replaceChildren();
  if (m === "source") body.append(h("pre", "code src", d.source));
  else { const c = h("div", "diagram-canvas big"); body.append(c); requestAnimationFrame(() => drawDiagram(c, d.source)); }
  foot(p);
}

const RENDER = { main: renderMain, session: renderSession, diff: renderDiff, term: renderTerm, file: renderFile, image: renderImage, mermaid: renderMermaid };

// ---------------------------------------------------------------------------------------------------------------------
// chrome
function renderTop() {
  $("#clock").textContent = hhmm(S.sim);
  $("#play").textContent = S.playing ? "❚❚" : "▶";
  for (const b of document.querySelectorAll("[data-speed]")) b.classList.toggle("on", Number(b.dataset.speed) === S.speed);
  $("#phonebtn").classList.toggle("on", S.framed);
  $("#leader").hidden = !S.leader;
  document.body.classList.toggle("phone", S.phone);
  document.body.classList.toggle("framed", S.framed);
  const n = openBlocks().length;
  const tkey = `${S.cur}|${n}`;
  if (renderTop.key === tkey) return;
  renderTop.key = tkey;
  $("#wstabs").replaceChildren(...WS.map((w) => {
    const b = h("button", `wst${S.cur === w.id ? " on" : ""}`);
    b.dataset.ws = w.id;
    b.append(h("span", "k", w.key), h("span", "", w.label));
    if (w.sub) b.append(h("span", "wsub", w.sub));
    if (w.id === "needs" && n) b.append(h("span", "cnt", String(n)));
    return b;
  }));
}

function renderPhoneStrip() {
  const strip = $("#pstrip");
  const skey = `${S.phone}|${S.cur}|${S.phoneFront}|${S.ws[S.cur].order.join()}`;
  if (renderPhoneStrip.key === skey) return;
  renderPhoneStrip.key = skey;
  if (!S.phone) { strip.hidden = true; return; }
  const order = S.ws[S.cur].order;
  strip.hidden = order.length < 2;
  strip.replaceChildren(...order.map((id) => {
    const [kind, arg] = id.split("/");
    const b = h("button", `pill${(S.phoneFront ?? "main") === id ? " on" : ""}`, id === "main" ? "Main" : `${arg} ${kind === "session" ? "session" : kind}`);
    b.dataset.front = id;
    return b;
  }));
}

function renderHelp() {
  const box = $("#help");
  if (renderHelp.open === S.help) return;
  renderHelp.open = S.help;
  box.hidden = !S.help;
  if (!S.help) return;
  const rows = [
    ["` then ←↑→↓", "focus the pane in that direction"], ["` then ⇧←↑→↓", "swap with that pane"], ["` q", "close the pane (Main stays)"],
    ["` f", "fullscreen the pane"], ["` = / ` -", "grow / shrink the pane"], ["` 1 2 3", "central · node · needs you"],
    ["` m", "Main, cursor in its box"], ["` n", "next card that needs you"], ["` e / d / t", "session / diff / terminal of the focused Ticket"],
    ["Alt 1…9", "choose in the card that needs you"], ["Alt D", "open the diff of the review card"], ["` ?", "this sheet"],
  ];
  box.innerHTML = `<div class="sheet"><div class="sheet-h">Keys <button class="ib" data-act="help">×</button></div><table>${rows.map(([k, d]) => `<tr><td class="mono">${k}</td><td>${d}</td></tr>`).join("")}</table><p class="muted">The leader is the backquote key. Panes open from what is said: a Ticket chip opens its session, a link opens its diff, file, image or diagram.</p></div>`;
}

function render() {
  S.phone = S.framed || innerWidth < 720;
  if (S.phone && S.phoneFront && !S.ws[S.cur].order.includes(S.phoneFront)) S.phoneFront = "main";
  renderTop();
  renderPhoneStrip();
  const ws = S.ws[S.cur];
  for (const id of ws.order) {
    const p = getPane(id);
    if (S.phone && (S.phoneFront ?? "main") !== id) continue;
    RENDER[p.kind](p);
  }
  layout();
  renderHelp();
  const states = Object.values(S.tickets).map((t) => t.state).join();
  if (render.states !== states || render.rev !== S.mainRev) {
    render.states = states; render.rev = S.mainRev;
    for (const chip of document.querySelectorAll(".tchip")) chip.className = `tchip ${chipState(chip.dataset.open.split("/")[1])}`;
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// toasts
function toast(msg, kind = "") {
  const box = h("div", `toast ${kind}`, msg);
  $("#toasts").append(box);
  setTimeout(() => box.classList.add("out"), 3200);
  setTimeout(() => box.remove(), 3600);
}
function toastNeeds(t) { if (!S.ff) toast(`${t.id} needs you · Alt+1… in the Main chat`, "needs"); }

// ---------------------------------------------------------------------------------------------------------------------
// keys
function neighbor(dir) {
  const ws = S.ws[S.cur];
  const area = $("#ws").getBoundingClientRect();
  const rs = rects(ws.order, area.width, area.height);
  const a = rs[ws.focus];
  if (!a) return null;
  const cx = a.x + a.w / 2, cy = a.y + a.h / 2;
  let best = null, bestD = Infinity;
  for (const id of ws.order) {
    if (id === ws.focus) continue;
    const r = rs[id];
    const x = r.x + r.w / 2, y = r.y + r.h / 2;
    const ok = dir === "l" ? r.x + r.w <= a.x + 1 : dir === "r" ? r.x >= a.x + a.w - 1 : dir === "u" ? r.y + r.h <= a.y + 1 : r.y >= a.y + a.h - 1;
    if (!ok) continue;
    const dd = Math.hypot(x - cx, y - cy);
    if (dd < bestD) { bestD = dd; best = id; }
  }
  return best;
}
const DIRS = { ArrowLeft: "l", ArrowRight: "r", ArrowUp: "u", ArrowDown: "d" };
function focusedTicket() { const p = S.panes[S.ws[S.cur].focus]; return p ? ticketOf(p) : null; }

function leaderKey(e) {
  const ws = S.ws[S.cur];
  const dir = DIRS[e.key];
  if (dir && e.shiftKey) {
    const other = neighbor(dir);
    if (other) { const i = ws.order.indexOf(ws.focus), j = ws.order.indexOf(other); [ws.order[i], ws.order[j]] = [ws.order[j], ws.order[i]]; }
  } else if (dir) { const other = neighbor(dir); if (other) ws.focus = other; }
  else if (e.code === "KeyQ") closePane(ws.focus);
  else if (e.code === "KeyF") S.full = S.full === ws.focus ? null : ws.focus;
  else if (e.key === "=" || e.key === "-") { const r = S.ratio[ws.focus] ?? (ws.order.indexOf(ws.focus) === 0 ? 0.44 : 0.5); S.ratio[ws.focus] = Math.min(0.8, Math.max(0.2, r + (e.key === "=" ? 0.05 : -0.05))); }
  else if (/^Digit[1-3]$/.test(e.code)) goWs(WS[Number(e.code.slice(5)) - 1].id);
  else if (e.code === "KeyM") { focusPane("main"); render(); $("#main-input")?.focus(); }
  else if (e.code === "KeyN") { const b = activeBlock(); if (!b) toast("Nothing needs you"); else { focusPane("main"); S.phoneFront = "main"; render(); scrollToBlock(b.id); } }
  else if (e.code === "KeyE" || e.code === "KeyD" || e.code === "KeyT") {
    const tid = focusedTicket() ?? activeBlock()?.tid;
    if (!tid) toast("Focus a Ticket's pane first");
    else openPane(`${{ KeyE: "session", KeyD: "diff", KeyT: "term" }[e.code]}/${tid}`);
  } else if (e.key === "?" || e.code === "Slash") S.help = !S.help;
  render();
}
function goWs(id) { S.cur = id; S.full = null; render(); }

document.addEventListener("keydown", (e) => {
  const typing = /TEXTAREA|INPUT/.test(document.activeElement?.tagName ?? "");
  if (e.altKey && /^Digit[1-9]$/.test(e.code)) { e.preventDefault(); act(activeBlock(), Number(e.code.slice(5)) - 1); return; }
  if (e.altKey && e.code === "KeyD") { e.preventDefault(); const b = activeBlock(); if (b?.type === "review") openPane(`diff/${b.tid}`); return; }
  if (S.leader && ["Shift", "Alt", "Control", "Meta"].includes(e.key)) return;
  if (S.leader) { e.preventDefault(); S.leader = false; if (e.key !== "Escape") leaderKey(e); else render(); return; }
  if (e.code === "Backquote" && !typing) { e.preventDefault(); S.leader = true; render(); setTimeout(() => { if (S.leader) { S.leader = false; render(); } }, 2500); return; }
  if (e.key === "Escape") { if (S.help) { S.help = false; render(); } else if (typing) document.activeElement.blur(); return; }
  if (typing && e.key === "Enter" && !e.shiftKey) {
    e.preventDefault();
    const ta = document.activeElement;
    if (ta.id === "main-input") { sendMain(ta.value); ta.value = ""; render(); }
    else if (ta.dataset.direct) { sendDirect(ta.dataset.direct, ta.value); ta.value = ""; render(); }
  }
});

// ---------------------------------------------------------------------------------------------------------------------
// clicks
document.addEventListener("click", (e) => {
  const t = e.target.closest("button, input, [data-pane]");
  const pane = e.target.closest(".pane");
  if (pane && !S.phone) focusPane(pane.dataset.pane);
  if (!t) { render(); return; }
  const d = t.dataset;
  if (d.open) { if (S.phone) S.phoneFront = d.open; openPane(d.open); return; }
  if (d.ws) return goWs(d.ws);
  if (d.front) { S.phoneFront = d.front; render(); return; }
  if (d.speed) { S.speed = Number(d.speed); S.playing = true; render(); return; }
  if (d.seg) {
    if (d.seg === "filter") S.filter[S.cur] = d.v;
    else mode[d.seg.slice(5)] = d.v;
    render(); return;
  }
  if (d.jump) { pane?.querySelector(`.dfile[data-path="${d.jump}"]`)?.scrollIntoView({ block: "start", behavior: "smooth" }); return; }
  if (d.viewed) { if (t.checked) viewed.add(d.viewed); else viewed.delete(d.viewed); render(); return; }
  const id = pane?.dataset.pane;
  switch (d.act) {
    case "choose": act(S.blocks[d.block], Number(d.i)); break;
    case "words": startReply(S.blocks[d.block], "words"); break;
    case "reconsider": reconsider(S.blocks[d.block]); render(); break;
    case "reply-cancel": S.reply = null; render(); break;
    case "send-main": { const ta = $("#main-input"); sendMain(ta.value); ta.value = ""; render(); break; }
    case "full": S.full = S.full === id ? null : id; render(); break;
    case "close": closePane(id); break;
    case "phone-back": S.phoneFront = "main"; render(); break;
    case "direct-warn": S.direct[d.tid] = "warn"; S.tickets[d.tid].rev++; render(); break;
    case "direct-open": S.direct[d.tid] = "open"; S.tickets[d.tid].rev++; render(); pane?.querySelector("[data-direct]")?.focus(); break;
    case "direct-off": S.direct[d.tid] = "off"; S.tickets[d.tid].rev++; render(); break;
    case "send-direct": { const ta = pane.querySelector("[data-direct]"); sendDirect(d.tid, ta.value); ta.value = ""; render(); break; }
    case "to-main": focusPane("main"); S.phoneFront = "main"; render(); $("#main-input")?.focus(); break;
    case "help": S.help = !S.help; render(); break;
    case "play": S.playing = !S.playing; render(); break;
    case "skip": advance(5); render(); break;
    case "reset": location.search = ""; break;
    case "phone": S.framed = !S.framed; S.phoneFront = "main"; for (const p of Object.values(S.panes)) p.key = ""; render(); break;
    default: render();
  }
});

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
// start
S.ff = true;
advance(Number(params.get("at") || 0));
S.ff = false;
for (const spec of (params.get("open") || "").split(",").filter(Boolean)) {
  const [kind, ...rest] = spec.split("/");
  if (paneExists(kind, rest.join("/")) && !S.ws[S.cur].order.includes(spec)) S.ws[S.cur].order.push(spec);
}
if (params.get("focus")) S.ws[S.cur].focus = params.get("focus");
if (params.get("front")) S.phoneFront = params.get("front");
if (params.get("filter")) S.filter[S.cur] = params.get("filter");
render();
requestAnimationFrame(frame);
window.proto = { S, openPane, act, activeBlock, advance, render };
