// What every layout variant draws the same way: a decision block, a session transcript, a review, a diff, a terminal,
// a file, Main's conversation, a tiled board with maximize and minimize, the command palette, the clock controls.
// Each variant arranges these differently (variants/{b,e,f}/app.js) and owns only its frame. Text and logic come from
// engine.js; the pieces reuse prototype v8's renderer and stylesheet, so a block looks the same in every variant.

import { buildRows, toggleFold, defaultLevel, abbreviate } from "../../v8/renderer/model.js";
import { renderRows } from "../../v8/renderer/transcript.js";
import { renderRichInto, drawDiagram, linkify } from "../../v8/renderer/rich.js";
import * as G from "./engine.js";
const { E, HOSTS, TICKETS, FILES, IMAGES, DIFFS, hhmm, clockOf } = G;
export { abbreviate };

export const $ = (sel, root = document) => root.querySelector(sel);
export const h = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text !== undefined) n.textContent = text; return n; };
export const params = new URLSearchParams(location.search);

// Layout state every variant shares. `rev` changes on every interaction; a region redraws when its key changes.
export const U = {
  rev: 0, mobile: false, framed: params.get("view") === "phone", playing: params.get("pause") !== "1", speed: Number(params.get("speed") || 1),
  reply: null, direct: {}, drafts: {}, folds: new Map(), cards: new Map(), viewed: new Set(), mode: {}, open: new Set(), pal: null, leader: false, ff: false,
};
export const touch = () => { U.rev++; };
let V = null; // the variant: { render, openTicket, openPart, keyTicket, onAct, leader, escape, commands, tiles }
export function variant(v) { V = v; }

// ---------------------------------------------------------------------------------------------------------------------
// small builders
const chipState = (tid) => `st-${E.tickets[tid]?.state ?? "queued"}`;
function hash(text) { let x = 5381; for (let i = 0; i < text.length; i++) x = (x * 33 + text.charCodeAt(i)) >>> 0; return x.toString(36); }
const richOpts = { chip: chipState, diagramId: (src) => { const id = `d${hash(src)}`; if (!E.diagrams[id]) E.diagrams[id] = { title: "Diagram from the Main chat", source: src }; return id; } };
export function rich(node, text) { renderRichInto(node, text, richOpts); return node; }
export function md(text, cls = "prose") { return rich(h("div", cls), text); }
export function chip(tid) { const c = h("button", `tchip ${chipState(tid)}`); c.dataset.tview = tid; c.title = `Open ${tid}`; c.append(h("span", "dot"), tid); return c; }
export function link(label, spec) { const b = h("button", "plink", label); b.dataset.open = spec; return b; }
export function btn(cls, label, data = {}) { const b = h("button", cls, label); Object.assign(b.dataset, data); return b; }
export function kbd(...keys) { const k = h("span", "keys"); for (const key of keys) k.append(h("kbd", "", key)); return k; }
export function seg(name, value, options) { const box = h("div", "seg"); for (const [v, label] of options) box.append(btn(v === value ? "on" : "", label, { seg: name, v })); return box; }
export function stateDot(t) { const s = h("span", `pst ${chipState(t.id)}`); s.append(h("span", "dot"), G.stateLabel(t)); return s; }
export function draftBox(key, placeholder, sendAct, data = {}, rows = 1) {
  const cin = h("div", "cin");
  const ta = h("textarea"); ta.rows = rows; ta.placeholder = placeholder; ta.dataset.draft = key; ta.value = U.drafts[key] ?? "";
  cin.append(ta, btn("send", "Send", { act: sendAct, ...data }));
  return cin;
}
export const KIND = { session: "session", diff: "diff", term: "terminal", file: "file", image: "image", mermaid: "diagram", review: "review", card: "needs you", talk: "talk" };
export const KCOLOR = { session: "var(--k-session)", diff: "var(--k-diff)", term: "var(--k-term)", file: "var(--k-file)", image: "var(--k-image)", mermaid: "var(--k-mermaid)", review: "var(--k-review)", card: "var(--k-card)", talk: "var(--warning)" };
// The decision Alt+1…9 answers: the one of the Ticket in view, else the oldest open one.
export function keyBlock() { const tid = V?.keyTicket?.(); return (tid && G.openOf(tid)) || G.openBlocks()[0] || null; }

// A region is redrawn only when its key changes. Text typed in a box survives the redraw (drafts), the focus comes
// back to the same box, and a region that was scrolled to its end stays at its end.
export function region(node, key, build, { stick = false } = {}) {
  if (node._key === key) return false;
  const first = node._key === undefined;
  node._key = key;
  const atEnd = node.scrollHeight - node.scrollTop - node.clientHeight < 40;
  const top = node.scrollTop;
  const fa = document.activeElement;
  const focusKey = fa?.dataset?.draft;
  const sel = focusKey ? [fa.selectionStart, fa.selectionEnd] : null;
  const out = build();
  node.replaceChildren(...(Array.isArray(out) ? out : [out]).filter(Boolean));
  node.scrollTop = stick && (atEnd || first) ? node.scrollHeight : top;
  // A stuck region (a chat, a terminal) stays at its end when its content grows later: a diagram, an image.
  if (stick) {
    if (!node._ro) {
      node._stuck = true;
      node.addEventListener("scroll", () => { node._stuck = node.scrollHeight - node.scrollTop - node.clientHeight < 40; });
      node._ro = new ResizeObserver(() => { if (node._stuck) node.scrollTop = node.scrollHeight; });
    }
    node._ro.disconnect();
    for (const c of node.children) node._ro.observe(c);
  }
  if (focusKey && !document.activeElement?.dataset?.draft) {
    const again = [...document.querySelectorAll(`[data-draft="${CSS.escape(focusKey)}"]`)].find((el) => el.offsetParent);
    if (again) { again.focus({ preventScroll: true }); again.setSelectionRange(...sel); }
  }
  return true;
}
export function flash(node) { if (!node) return; node.classList.remove("flash"); void node.offsetWidth; node.classList.add("flash"); }

// ---------------------------------------------------------------------------------------------------------------------
// decisions: inform first, then judge. One block, drawn where the person is; answered in one place, closed in all.
export function critTable(b) {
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
function replyBox(b) {
  const box = h("div", "creply");
  box.append(h("div", "cr-l", U.reply.mode === "sendback" ? `Send ${b.tid} back · what is missing?` : `Answer ${b.tid} in your words`));
  const key = `reply:${b.id}`;
  if (U.drafts[key] === undefined) U.drafts[key] = U.reply.mode === "sendback" ? b.sendBack || "" : "";
  const cin = draftBox(key, "", "reply-send", { block: b.id }, 2);
  cin.append(btn("ib", "×", { act: "reply-cancel" }));
  box.append(cin);
  return box;
}
// where: "inline" (in a transcript), "band" (pinned above a Ticket's view), "card" (Needs you, phone), "pane".
export function decisionBlock(b, where = "card") {
  const active = keyBlock() === b;
  const t = G.ticket(b.tid);
  const node = h("div", `blk blk-${b.type} open${active ? " active" : ""} at-${where}`);
  node.dataset.block = b.id;
  const hd = h("div", "blk-h");
  hd.append(h("span", "blk-k", b.type === "review" ? "Needs you · review" : b.reopened ? "Needs you · reconsidering" : "Needs you · question"), chip(b.tid), h("span", "blk-title", where === "card" ? t?.def.title ?? "" : G.topicOf(b)), h("span", "sp"));
  if (where === "band") hd.append(h("span", "pinned", "pinned above the timeline"));
  hd.append(h("time", "ts", hhmm(b.at)));
  node.append(hd);
  if (b.type === "ask") {
    if (b.context) node.append(md(b.context, "prose inform"));
    if (b.why) node.append(md(b.why, "prose why"));
    node.append(md(`**${b.question}**`, "prose ask-q"));
  } else {
    node.append(md(b.summary, "prose inform"), critTable(b));
  }
  const opts = h("div", "opts");
  G.optionsOf(b).forEach((label, i) => {
    const o = btn("opt", "", { act: "choose", block: b.id, i });
    o.append(h("span", "n", String(i + 1)), h("span", "ol", label));
    if (active) o.append(kbd("Alt", String(i + 1)));
    opts.append(o);
  });
  node.append(opts);
  if (U.reply?.id === b.id) node.append(replyBox(b));
  const f = h("div", "blk-f");
  if (b.type === "ask") f.append(btn("btn quiet", "Answer in words", { act: "words", block: b.id }));
  else f.append(link("diff", `diff/${b.tid}`), link("terminal", `term/${b.tid}`));
  if (where === "card") f.append(btn("plink", `Open ${b.tid}`, { tview: b.tid }));
  f.append(h("span", "hint", b.type === "ask" ? `Either can be undone · Alt+1…${b.options.length}` : "Either can be undone · send-back note prefilled"));
  node.append(f);
  return node;
}
// After it is answered: one line with the answer and undo.
export function settledLine(b) {
  const n = h("div", "dbar settled");
  n.dataset.block = b.id;
  n.append(h("span", "check", "✓"), chip(b.tid), h("span", "db-t", G.topicOf(b)), h("span", "db-a", G.settledText(b)), h("span", "sp"), h("time", "ts", hhmm(b.answeredAt ?? b.at)));
  if (G.canUndo(b)) n.append(btn("btn quiet sm", "Undo", { act: "undo", block: b.id }));
  return n;
}
// A decision as compact answers, for a table row or a map card: the choices, still answerable in place.
export function inlineOptions(b) {
  const box = h("div", "dc-opts");
  const active = keyBlock() === b;
  G.optionsOf(b).forEach((label, i) => { const o = btn("dopt", "", { act: "choose", block: b.id, i }); o.append(h("span", "n", String(i + 1)), label); if (active) o.append(kbd("Alt", String(i + 1))); box.append(o); });
  return box;
}
export function selfBlock(b) {
  const t = E.tickets[b.tid];
  const node = h("div", "blk blk-self");
  node.dataset.block = b.id;
  const hd = h("div", "blk-h");
  hd.append(h("span", "blk-k", "Answered for you"), chip(b.tid), h("span", "blk-title", t?.def.title ?? ""), h("span", "sp"), h("time", "ts", hhmm(b.at)));
  const qa = h("div", "qa");
  qa.append(h("div", "qa-l", `${b.tid} asked`), md(b.question, "prose qa-v"), h("div", "qa-l", "Main answered"), md(b.answer, "prose qa-v strong"), h("div", "qa-l", "Because"), md(b.reason, "prose qa-v muted"));
  const f = h("div", "blk-f");
  if (b.state === "reconsidered") f.append(h("span", "muted", "You reopened this answer: it is in "), chip(b.tid));
  else { f.append(h("span", "muted", "Not sent to you.")); if (t?.state !== "done") f.append(btn("btn quiet", "Reconsider", { act: "reconsider", block: b.id })); }
  node.append(hd, qa, f);
  return node;
}
// In Main a decision is one line: who needs you and about what, and a link to the Ticket. Never the choices (R16).
export function noticeNode(b) {
  const open = b.state === "open";
  const n = btn(`notice${open ? " open" : ""}`, "", { tview: b.tid });
  n.dataset.block = b.id;
  const text = open ? `needs you: ${G.topicOf(b)}` : `${G.topicOf(b)} · ${G.settledText(b).replace(/^You /, "you ")}`;
  n.title = `${b.tid} ${text}`;
  n.append(open ? h("span", "dot") : h("span", "check", "✓"), h("b", "", b.tid), h("span", "nt", text), h("span", "sp"), h("time", "ts", hhmm(open ? b.at : b.answeredAt ?? b.at)), h("span", "go", "open →"));
  return n;
}

// ---------------------------------------------------------------------------------------------------------------------
// conversations: Pivot's rows; a session's rows get a kind band and its time, and its decisions at their place
const lastRows = new Map();
function convOptions(conv) {
  if (!U.folds.has(conv)) U.folds.set(conv, new Map());
  if (!U.cards.has(conv)) U.cards.set(conv, new Map());
  const overrides = U.folds.get(conv);
  return { overrides, cards: U.cards.get(conv), onCard: (id, open) => U.cards.get(conv).set(id, open), onToggle: (key, role, kind) => fold(conv, key, kind) };
}
function fold(conv, key, kind) {
  const overrides = U.folds.get(conv) ?? new Map();
  U.folds.set(conv, overrides);
  const row = lastRows.get(conv)?.find((r) => r.key === key);
  overrides.set(key, toggleFold(overrides.get(key) ?? defaultLevel(row?.kind ?? kind, conv === "main" ? "main" : "executor")));
  if (conv === "main") E.mainRev++; else if (E.tickets[conv]) E.tickets[conv].rev++;
  touch(); V.render();
}
export function rowNode(row, opts) {
  const node = renderRows([row], opts).firstElementChild;
  if (row.kind === "assistant") rich($(".prose", node), row.text);
  else if (row.kind === "user") linkify($(".bubble", node) ?? node, chipState);
  else if (row.kind === "report") linkify(node, chipState);
  return node;
}
export function band(row) {
  if (row.kind === "user") return row.tag === "you · direct" ? ["direct", "You · direct"] : ["inst", "Main instruction"];
  if (row.kind === "assistant") return ["exec", "Executor"];
  if (row.kind === "steps") return ["tool", "Tools"];
  if (row.kind === "thought") return ["thought", "Thinking"];
  if (row.kind === "report") return row.reportState === "attention" ? ["ask", "Question"] : ["report", "Report"];
  if (row.kind === "verdict") return ["verdict", "Review"];
  if (row.kind === "stop") return ["stop", "Stop"];
  return null;
}
export function verdictLine(b) {
  const met = b.criteria.filter((c) => c[1] === "met").length;
  const flagged = b.criteria.filter((c) => c[3]).length;
  return `${met}/${b.criteria.length} met${flagged ? ` · ⚠ ${flagged} contradicted` : ""}`;
}
function verdictBody(b) {
  const box = h("div", "kb-body verdict-b");
  const line = h("div", "vline");
  line.append(h("span", "v-met", verdictLine(b)), h("span", "muted", b.state === "open" ? "· waiting for you" : `· ${G.settledText(b).replace(/^You /, "you ")}`));
  box.append(line);
  for (const [c, v, , flag] of b.criteria) { const r = h("div", `vrow${flag ? " flag" : ""}`); r.append(h("span", `verdict v-${v}`, flag ? "met ⚠" : v), h("span", "", c)); box.append(r); }
  return box;
}
// A settled decision in a transcript: the question, the answer, undo.
function settledInline(b, row) {
  const box = h("div", `kb ${b.type === "review" ? "kb-verdict" : "kb-ask"} inline-dec settled`);
  box.dataset.key = row.key; box.dataset.block = b.id;
  const bh = h("div", "kb-h");
  bh.append(h("span", "kb-k", b.type === "review" ? "Review" : b.reopened ? "Question · reconsidered" : "Question"), h("span", "sp"), h("time", "kb-t", clockOf(row.at)));
  box.append(bh, b.type === "review" ? verdictBody(b) : md(`**${b.question}**`, "prose kb-body"));
  const ans = h("div", "dec-ans");
  ans.append(h("span", "check", "✓"), h("span", "db-a", G.settledText(b)), h("time", "ts", hhmm(b.answeredAt ?? b.at)), h("span", "sp"));
  if (G.canUndo(b)) ans.append(btn("btn quiet sm", "Undo", { act: "undo", block: b.id }));
  box.append(ans);
  return box;
}
// The decision a transcript row carries: a question at its report row, a review at its verdict row.
export function rowDecision(t, row) {
  if (row.kind === "verdict") return E.blocks[row.text] ?? null;
  return G.allBlocks().find((b) => b.tid === t.id && b.type === "ask" && b.entryId === row.id) ?? null;
}
export function sessionRows(t, { pinned = false } = {}) {
  const { rows, runningRowId } = buildRows(t.entries, { role: "executor" });
  lastRows.set(t.id, rows);
  const opts = { ...convOptions(t.id), runningRowId };
  const out = [];
  for (const row of rows) {
    const dec = rowDecision(t, row);
    if (dec) {
      if (dec.state === "open" && pinned) { const n = h("div", "kb kb-ask inline-dec pinned-ref"); n.dataset.key = row.key; const bh = h("div", "kb-h"); bh.append(h("span", "kb-k", dec.type === "review" ? "Review · pinned above" : "Question · pinned above"), h("span", "sp"), h("time", "kb-t", clockOf(row.at))); n.append(bh); out.push(n); }
      else if (dec.state === "open") { const n = decisionBlock(dec, "inline"); n.classList.add("inline-dec"); n.dataset.key = row.key; out.push(n); }
      else out.push(settledInline(dec, row));
      continue;
    }
    const bd = band(row);
    if (!bd) { out.push(rowNode(row, opts)); continue; }
    const box = h("div", `kb kb-${bd[0]}`);
    box.dataset.key = row.key;
    const bh = h("div", "kb-h");
    bh.append(h("span", "kb-k", bd[1]), h("span", "sp"));
    if (row.kind === "steps" || row.kind === "assistant") bh.append(btn("kb-a", "view", { act: "fold", conv: t.id, key: row.key, kind: row.kind }));
    bh.append(h("time", "kb-t", clockOf(row.at)));
    let inner;
    if (row.kind === "stop") { inner = h("div", "kb-body stop-b"); inner.append(h("span", "badge", t.state === "done" ? "DONE" : "STOPPED"), h("span", "", row.text)); }
    else inner = rowNode(row, opts);
    box.append(bh, inner);
    out.push(box);
  }
  if (G.live(t)) { const w = h("div", "working"); w.append(h("span", "wdot"), "working"); out.push(w); }
  return { rows, out };
}
// One line per event, for a timeline: what happened, in the words a person scans.
export function eventTitle(t, row) {
  const text = (row.text ?? "").replace(/\*\*/g, "");
  if (row.kind === "user") return text.replace(/^Brief: /, "Brief: ").split("\n")[0];
  if (row.kind === "assistant") return text.split("\n")[0];
  if (row.kind === "thought") return text.split(". ")[0];
  if (row.kind === "steps") { const s = row.summary; const last = s.lastProgress || row.items.filter((i) => i.kind === "tool").at(-1)?.summary || ""; return `${s.tools} tool${s.tools === 1 ? "" : "s"}${last ? ` · ${last}` : ""}`; }
  if (row.kind === "report") return (row.reportBody || text).split("\n")[0];
  if (row.kind === "stop") return text;
  if (row.kind === "verdict") { const b = E.blocks[row.text]; return b ? `${verdictLine(b)}` : "review"; }
  return text.split("\n")[0];
}
// What an event touched, as attachments: an edit brings the diff, a command the terminal, a link its pane.
export function attachmentsOf(t, row) {
  const out = new Set();
  if (row.kind === "steps") {
    for (const it of row.items) {
      if (it.kind !== "tool") continue;
      if (/edit|write/.test(it.tool) && DIFFS[t.id]) out.add(`diff/${t.id}`);
      if (it.tool === "bash" && t.term.length) out.add(`term/${t.id}`);
    }
  }
  const text = `${row.text ?? ""} ${row.reportBody ?? ""}`;
  for (const m of text.matchAll(/pane:([a-z]+\/[\w.-]+)/g)) out.add(m[1]);
  if (row.kind === "verdict" || (row.kind === "report" && row.reportState === "ready" && G.reviewsOf(t.id).length)) { if (DIFFS[t.id]) out.add(`diff/${t.id}`); if (t.term.length) out.add(`term/${t.id}`); }
  return [...out].filter(G.partExists);
}
export function partLabel(spec) {
  const [kind, ...rest] = spec.split("/");
  const arg = rest.join("/");
  if (kind === "diff") { let a = 0, d = 0; for (const f of DIFFS[arg]) for (const hk of f.hunks) for (const l of hk.lines) { if (l[0] === "+") a++; if (l[0] === "-") d++; } return `diff +${a} −${d}`; }
  if (kind === "file") return FILES[arg]?.name ?? arg;
  if (kind === "image") return IMAGES[arg]?.name ?? arg;
  if (kind === "mermaid") return "diagram";
  return KIND[kind] ?? kind;
}

// ---------------------------------------------------------------------------------------------------------------------
// part bodies: what a pane of each kind shows. paneParts returns the pieces a frame arranges; paneSig says when to redraw.
export function paneSig(spec) {
  const tid = G.ticketOfSpec(spec);
  const t = tid && E.tickets[tid];
  const [kind] = spec.split("/");
  return `${t ? t.rev : kind === "card" ? E.blocks[spec.slice(5)]?.rev : ""}|${U.rev}|${U.mobile}|${keyBlock()?.id}`;
}
export function paneParts(spec) {
  const [kind, ...rest] = spec.split("/");
  const arg = rest.join("/");
  const t = E.tickets[arg];
  if (kind === "session") {
    const { out } = sessionRows(t);
    const box = h("div", "rows"); box.append(...out);
    const links = [];
    for (const s of G.partsOf(t.id)) if (s !== spec) links.push(link(partLabel(s), s));
    return { kind, crumbs: [chip(t.id), "session"], sub: t.def.title, bar: [h("span", "bar-l", `${t.def.host} · ${HOSTS[t.def.host]}`), ...links], body: box, stick: true,
      foot: [stateDot(t), h("span", "fm", `${G.elapsed(t)} min`), h("span", "fm", `${abbreviate(G.tokens(t))} tok`), h("span", "sp"), btn("fbtn", "talk to Executor", { act: "talk", tid: t.id })] };
  }
  if (kind === "review") {
    const rounds = G.reviewsOf(arg);
    const col = h("div", "col");
    const open = rounds.find((b) => b.state === "open");
    if (open) col.append(decisionBlock(open, "pane"));
    [...rounds].reverse().forEach((b, i) => {
      if (b === open) return;
      const sec = h("div", "round");
      const rh = h("div", "round-h");
      rh.append(h("span", "blk-k", `Round ${rounds.length - i}`), h("time", "ts", hhmm(b.at)), h("span", "sp"), h("span", "muted", G.settledText(b)));
      if (G.canUndo(b)) rh.append(btn("btn quiet sm", "Undo", { act: "undo", block: b.id }));
      sec.append(rh, md(b.summary, "prose inform"), critTable(b));
      col.append(sec);
    });
    return { kind, crumbs: [chip(arg), "review"], sub: t.def.title, bar: [h("span", "bar-l", "Criteria, verdicts, evidence"), h("span", "muted", `${rounds.length} round${rounds.length > 1 ? "s" : ""}`), h("span", "sp"), link("diff", `diff/${arg}`), link("session", `session/${arg}`)], body: col,
      foot: [h("span", "muted", open ? "Answering here closes it in the session, the Dashboard and Needs you." : t.state === "done" ? "Closed as done." : "No review waiting.")] };
  }
  if (kind === "card") {
    const b = E.blocks[arg];
    const col = h("div", "col");
    col.append(b.state === "open" ? decisionBlock(b, "card") : settledLine(b));
    return { kind, crumbs: [chip(b.tid), "needs you"], sub: G.ticket(b.tid)?.def.title ?? "", bar: [], body: col, foot: [h("span", "muted", `The same ${b.type === "review" ? "review" : "question"} sits in ${b.tid}'s transcript at ${hhmm(b.at)}.`)] };
  }
  if (kind === "diff") return { kind, crumbs: [chip(arg), "diff"], sub: partLabel(spec), bar: diffBar(arg), body: diffBody(arg), foot: [] };
  if (kind === "term") {
    const pre = h("pre", "term");
    if (!t.term.length) pre.append(h("span", "muted", "No commands yet."));
    for (const line of t.term) pre.append(h("span", line.text.startsWith("$ ") ? "cmd" : /passed|✔|done|ok\b/.test(line.text) ? "okl" : "", `${line.text}\n`));
    if (G.live(t)) pre.append(h("span", "cursor", "▍"));
    return { kind, crumbs: [chip(arg), "terminal"], sub: "read-only", bar: [h("span", "mono muted", t.def.cwd), h("span", "sp"), h("span", `tstate ${G.live(t) ? "on" : ""}`, G.live(t) ? "running" : "idle")], body: pre, stick: true, foot: [] };
  }
  if (kind === "file") {
    const f = FILES[arg];
    const m = U.mode[spec] ?? "rendered";
    const col = h("div", "col doc");
    col.append(m === "source" ? h("pre", "code src", f.text) : md(f.text));
    return { kind, crumbs: [f.tid ? chip(f.tid) : "file", f.name], sub: "", extra: [seg(`mode:${spec}`, m, [["rendered", "Markdown"], ["source", "Source"]])], bar: [h("span", "mono muted path", f.path)], body: col, foot: [] };
  }
  if (kind === "image") {
    const im = IMAGES[arg];
    const box = h("div", "imgbox fit");
    const el = h("img"); el.src = `../../v8/${im.src}`; el.alt = im.name; box.append(el);
    return { kind, crumbs: [chip(im.tid), im.name], sub: "", bar: [h("span", "mono muted path", im.path), h("span", "sp"), h("span", "mono muted", `png · ${im.size}`)], body: box, foot: [h("span", "muted", `from ${im.tid} · ${im.by}`)] };
  }
  if (kind === "mermaid") {
    const d = E.diagrams[arg];
    const c = h("div", "diagram-canvas big");
    requestAnimationFrame(() => drawDiagram(c, d.source));
    return { kind, crumbs: ["Main", d.title], sub: "Mermaid, drawn by Pele", bar: [], body: c, foot: [] };
  }
  if (kind === "talk") return { kind, crumbs: [chip(arg), "talk to Executor"], sub: "last resort", bar: [], body: talkBody(arg), stick: true, foot: [] };
  return { kind, crumbs: [spec], bar: [], body: h("div", "empty-note", "Nothing here."), foot: [] };
}
function diffBar(tid) {
  const files = DIFFS[tid];
  const seen = files.filter((f) => U.viewed.has(`${tid}:${f.path}`)).length;
  return [h("span", "dstat", partLabel(`diff/${tid}`).slice(5)), h("span", "muted", `${seen}/${files.length} viewed`), h("span", "sp"), ...files.map((f) => btn("plink mono", f.path.split("/").pop(), { jump: f.path }))];
}
export function diffBody(tid) {
  const wrap = h("div", "dwrap");
  for (const f of DIFFS[tid]) {
    const sec = h("div", "dfile"); sec.dataset.path = f.path;
    const fh = h("div", "dfh");
    let a = 0, d = 0; for (const hk of f.hunks) for (const l of hk.lines) { if (l[0] === "+") a++; if (l[0] === "-") d++; }
    const cb = h("label", "viewed"); const input = h("input"); input.type = "checkbox"; input.checked = U.viewed.has(`${tid}:${f.path}`); input.dataset.viewed = `${tid}:${f.path}`; cb.append(input, " viewed");
    const name = h("span", "mono", f.path); name.title = f.path;
    fh.append(name, h("span", "sp"), h("span", "add", `+${a}`), h("span", "del", `−${d}`), cb);
    sec.append(fh);
    if (!input.checked) {
      const tbl = h("div", "dcode");
      for (const hk of f.hunks) {
        tbl.append(h("div", "dl hunk", `@@ -${hk.old} +${hk.new} @@`));
        let o = hk.old, n = hk.new;
        for (const l of hk.lines) {
          const sign = l[0];
          const row = h("div", `dl ${sign === "+" ? "a" : sign === "-" ? "d" : ""}`);
          row.append(h("span", "ln", sign === "+" ? "" : String(o)), h("span", "ln", sign === "-" ? "" : String(n)), h("span", "sg", sign === " " ? "" : sign === "-" ? "−" : "+"), h("span", "cd", l.slice(1)));
          if (sign !== "+") o++; if (sign !== "-") n++;
          tbl.append(row);
        }
      }
      sec.append(tbl);
    }
    wrap.append(sec);
  }
  return wrap;
}
// Talking to an Executor directly: a last resort, so it warns once; then the Executor's screen shows with the box (R11).
export function talkBody(tid) {
  const t = E.tickets[tid];
  const col = h("div", "col talk");
  const d = U.direct[tid] ?? "warn";
  const warn = h("div", "talk-warn");
  warn.append(h("b", "", "Last resort."), h("span", "", " This skips Main: Main neither weighs nor remembers what you say here. Asking Main to pass it on is the usual way."));
  col.append(warn);
  if (d !== "open") { const row = h("div", "talk-act"); row.append(btn("btn warn", `Talk to ${tid}'s Executor anyway`, { act: "talk-open", tid }), btn("btn quiet", "Ask Main instead", { act: "ask-main", tid })); col.append(row); return col; }
  const tail = h("div", "talk-screen");
  tail.append(h("div", "talk-l", `${tid}'s Executor · its screen, newest last`));
  const { out } = sessionRows(t);
  const rows = h("div", "rows"); rows.append(...out.slice(-5)); tail.append(rows);
  col.append(tail, draftBox(`direct:${tid}`, `Direct to ${tid}'s Executor (Main bypassed)…`, "send-direct", { tid }));
  return col;
}

// ---------------------------------------------------------------------------------------------------------------------
// Main: the one global conversation. A self-answer is a block with reconsider (R10); a decision is a notice (R16).
const mainNodes = new Map();
export function mainColumn() {
  const nodes = [];
  let run = [];
  const flush = () => {
    if (!run.length) return;
    const { rows, runningRowId } = buildRows(run, { role: "main" });
    lastRows.set("main", [...(lastRows.get("main") ?? []).filter((r) => !rows.includes(r)), ...rows]);
    const opts = { ...convOptions("main"), runningRowId };
    for (const row of rows) {
      const level = opts.overrides.get(row.key) ?? defaultLevel(row.kind, row.role);
      const key = `main|${row.key}|${level}|${row.items?.length ?? 0}|${row.items?.map((i) => i.status).join("") ?? ""}|${(row.text ?? "").length}`;
      if (!mainNodes.has(key)) mainNodes.set(key, rowNode(row, opts));
      nodes.push(mainNodes.get(key));
    }
    run = [];
  };
  for (const item of E.main) {
    if (item.type === "entry") { run.push(item.entry); continue; }
    flush();
    const b = E.blocks[item.id];
    const key = `blk|${b.id}|${b.rev}|${E.tickets[b.tid]?.state}`;
    if (!mainNodes.has(key)) mainNodes.set(key, b.type === "self" ? selfBlock(b) : noticeNode(b));
    nodes.push(mainNodes.get(key));
  }
  flush();
  if (!E.main.length) nodes.push(h("div", "empty-note", "Main is listening. Tell it what to work on."));
  const col = h("div", "col"); col.append(...nodes);
  return col;
}
// The pinned line over Main's chat: what waits for the person, as links (never the choices).
export function mainPins() {
  const open = G.openBlocks();
  if (!open.length) return [];
  return [h("span", "pin-l", `Needs you (${open.length})`), ...open.map((b) => { const x = btn("pin", "", { tview: b.tid }); x.title = G.topicOf(b); x.append(h("span", "dot"), `${b.tid} ${b.type === "review" ? "review" : "question"}`); return x; })];
}
export function mainComposer() {
  const f = h("div", "composer");
  f.append(draftBox("main", "Message Main…", "send-main"));
  return f;
}

// ---------------------------------------------------------------------------------------------------------------------
// dashboards: one grouped table (B, E) or a map of the hosts (F). Both keep host load, running and done (R18).
function meter(v, max) { const bar = h("span", "mb"); const fill = h("i", v / max > 0.8 ? "hot" : ""); fill.style.width = `${Math.round((v / max) * 100)}%`; bar.append(fill); return bar; }
export function hostHead(host) {
  const st = G.hostStats(host);
  const n = h("button", "hhead"); n.dataset.board = host;
  n.append(h("span", "hdot on"), h("b", "", host), h("span", "muted", HOSTS[host]), meter(st.load, 100), h("span", "mono", `${st.load}%`), h("span", "mono muted", `${st.mem[0].toFixed(1)}/${st.mem[1]} GB`));
  return n;
}
export function dashTable({ dense = false } = {}) {
  const open = G.openBlocks();
  const ts = Object.values(E.tickets);
  const running = ts.filter((t) => t.state === "running");
  const done = ts.filter((t) => t.state === "done");
  const queued = Object.entries(TICKETS).filter(([id]) => !E.tickets[id]);
  const wrap = h("div", `dtable${dense ? " dense" : ""}`);
  const hosts = h("div", "dt-hosts"); hosts.append(hostHead("central"), hostHead("node")); wrap.append(hosts);
  const table = h("table", "dt");
  table.innerHTML = "<thead><tr><th></th><th>Ticket</th><th>Title</th><th>Host</th><th>State</th><th>Now</th><th class=r>Age</th></tr></thead>";
  const tb = h("tbody");
  const group = (label, n, cls) => { const tr = h("tr", `dt-g ${cls}`); const td = h("td"); td.colSpan = 7; td.append(h("span", "", `${label} · ${n}`)); tr.append(td); tb.append(tr); };
  const row = (t, cls, now, state) => {
    const tr = h("tr", `dt-r ${cls}`); tr.dataset.ticket = t.id; tr.tabIndex = -1;
    const dot = h("td", "dt-dot"); if (cls === "needs") dot.append(h("span", "dot"));
    const tdT = h("td"); tdT.append(chip(t.id));
    tr.append(dot, tdT, h("td", "dt-t", t.def.title), h("td", "mono muted", t.def.host), h("td", `dt-s ${cls}`, state), now, h("td", "mono muted r", t.state === "queued" ? "" : `${G.elapsed(t)} min`));
    tb.append(tr);
    return tr;
  };
  group("Needs you", open.length, "g-needs");
  for (const b of open) {
    const t = E.tickets[b.tid];
    const now = h("td", "dt-n"); now.append(h("span", "dt-q", b.type === "review" ? verdictLine(b) : b.question));
    row(t, "needs", now, b.type === "review" ? "review" : "question");
    const tr = h("tr", "dt-ans"); tr.dataset.answers = b.tid; const td = h("td"); td.colSpan = 7; td.append(inlineOptions(b)); if (U.reply?.id === b.id) td.append(replyBox(b)); tr.append(h("td"), td); td.colSpan = 6; tb.append(tr);
  }
  if (!open.length) { const tr = h("tr", "dt-empty"); const td = h("td", "muted", "Nothing needs you."); td.colSpan = 7; tr.append(td); tb.append(tr); }
  group("Running", running.length + queued.length, "g-run");
  for (const t of running) { const now = h("td", "dt-n muted", G.nowLine(t)); row(t, "run", now, "running"); }
  for (const [id] of queued) { const t = G.ticket(id); const now = h("td", "dt-n muted", `starts ${hhmm(Math.ceil(t.def.start))}`); row(t, "queued", now, "queued"); }
  group("Done today", done.length, "g-done");
  for (const t of done) { const now = h("td", "dt-n muted", `${abbreviate(G.tokens(t))} tok · $${G.cost(t).toFixed(2)}`); row(t, "done", now, `done ${hhmm(t.doneAt)}`); }
  table.append(tb); wrap.append(table);
  const selfs = G.selfBlocks();
  const total = ts.reduce((a, t) => a + G.cost(t), 0);
  const sum = h("div", "dt-sum");
  sum.append(h("span", "muted", selfs.length ? `Main answered ${selfs.length} for you today (${selfs.map((b) => b.tid).join(", ")}), in Main.` : "Main has answered nothing for you yet."), h("span", "sp"), h("span", "muted", "spent today"), h("b", "", `$${total.toFixed(2)}`));
  wrap.append(sum);
  return wrap;
}
export function hostMap() {
  const wrap = h("div", "hmap");
  const cols = h("div", "hm-cols");
  for (const host of ["central", "node"]) {
    const st = G.hostStats(host);
    const col = h("section", "hm-host");
    const hd = h("button", "hm-h"); hd.dataset.board = host;
    hd.append(h("span", "hdot on"), h("b", "", host), h("span", "muted", HOSTS[host]), h("span", "sp"), h("span", "muted", "open board →"));
    const load = h("div", "hm-load"); load.append(meter(st.load, 100), h("span", "mono", `load ${st.load}%`), h("span", "mono muted", `${st.mem[0].toFixed(1)}/${st.mem[1]} GB · ${st.running} Ticket${st.running === 1 ? "" : "s"}`));
    col.append(hd, load);
    const ts = Object.values(E.tickets).filter((t) => t.def.host === host && t.state !== "done");
    const queued = Object.entries(TICKETS).filter(([id, d]) => d.host === host && !E.tickets[id]).map(([id]) => G.ticket(id));
    const order = [...ts.filter((t) => G.openOf(t.id)), ...ts.filter((t) => !G.openOf(t.id)), ...queued];
    for (const t of order) {
      const b = G.openOf(t.id);
      const c = h("div", `hm-t${b ? " needs" : ""}${t.state === "queued" ? " queued" : ""}`); c.dataset.ticket = t.id;
      const top = h("div", "hm-th"); if (b) top.append(h("span", "dot nd")); top.append(chip(t.id), h("span", "hm-tt", t.def.title), h("span", "sp"), h("span", "mono muted", t.state === "queued" ? `starts ${hhmm(Math.ceil(t.def.start))}` : `${G.elapsed(t)} min`));
      c.append(top);
      if (b) { c.append(h("div", "hm-q", b.type === "review" ? `review · ${verdictLine(b)}` : `question · ${b.question}`), inlineOptions(b)); if (U.reply?.id === b.id) c.append(replyBox(b)); }
      else c.append(h("div", "hm-n muted", t.state === "queued" ? "queued" : G.nowLine(t)));
      col.append(c);
    }
    if (!order.length) col.append(h("div", "hm-idle muted", "Idle: nothing running on this host."));
    cols.append(col);
  }
  wrap.append(cols);
  const done = Object.values(E.tickets).filter((t) => t.state === "done");
  const strip = h("div", "hm-done");
  strip.append(h("span", "blk-k ok", `Done today · ${done.length}`));
  for (const t of done) { const d = h("button", "hm-d"); d.dataset.ticket = t.id; d.append(chip(t.id), h("span", "", t.def.title), h("span", "mono muted", `${hhmm(t.doneAt)} · $${G.cost(t).toFixed(2)}`)); strip.append(d); }
  if (!done.length) strip.append(h("span", "muted", "Nothing done yet today."));
  const selfs = G.selfBlocks();
  if (selfs.length) strip.append(h("span", "sp"), h("span", "muted", `Main answered ${selfs.length} for you (${selfs.map((b) => b.tid).join(", ")})`));
  wrap.append(strip);
  return wrap;
}

// ---------------------------------------------------------------------------------------------------------------------
// story timeline (E dense, F roomy): a Ticket from top to bottom, one event per row, its decision pinned above.
export function storyRows(t, { dense }) {
  const { rows } = buildRows(t.entries, { role: "executor" });
  lastRows.set(t.id, rows);
  const opts = { ...convOptions(t.id) };
  const list = h("div", `story${dense ? " dense" : ""}`);
  for (const row of rows) {
    const bd = band(row);
    if (!bd) continue;
    const dec = rowDecision(t, row);
    const ev = h("div", `ev k-${bd[0]}${dec?.state === "open" ? " ev-open" : ""}`); ev.dataset.key = row.key;
    const line = h("div", "ev-l");
    const openKey = `${t.id}|${row.key}`;
    const expanded = !dense || U.open.has(openKey);
    line.append(h("time", "ev-t", clockOf(row.at)), h("span", "ev-dot"), h("span", "ev-k", bd[1]));
    // Roomy (F): the event's own body says it, so its line keeps only the kind and time; dense (E): one line each.
    let title = !dense && ["user", "assistant", "thought", "report"].includes(row.kind) ? "" : eventTitle(t, row);
    if (dec) title = dec.state === "open" ? `${dec.type === "review" ? "Review opened" : G.topicOf(dec)} · pinned above` : `${dec.type === "review" ? "Review" : "Question"} · ${G.settledText(dec)}`;
    const tt = h("span", "ev-tt", title);
    line.append(tt);
    for (const s of attachmentsOf(t, row)) line.append(btn("att", partLabel(s), { open: s }));
    if (dense && !dec) line.append(btn("ev-x", expanded ? "▾" : "▸", { act: "ev-toggle", ev: openKey }));
    if (dec && dec.state !== "open" && G.canUndo(dec)) line.append(btn("btn quiet sm", "Undo", { act: "undo", block: dec.id }));
    ev.append(line);
    if (expanded && !dec && row.kind !== "stop") {
      const body = h("div", "ev-b");
      body.append(rowNode(row, opts));
      ev.append(body);
    }
    if (dec && dec.state !== "open" && !dense) {
      const body = h("div", "ev-b");
      body.append(dec.type === "review" ? verdictBody(dec) : md(`**${dec.question}**`, "prose"));
      ev.append(body);
    }
    list.append(ev);
  }
  if (G.live(t)) { const w = h("div", "ev ev-live"); const l = h("div", "ev-l"); l.append(h("time", "ev-t", "now"), h("span", "ev-dot"), h("span", "ev-k", "Working"), h("span", "ev-tt muted", G.nowLine(t))); w.append(l); list.append(w); }
  // The last row: talking to the Executor directly, as a last resort (R11).
  const talk = h("div", "ev ev-talk");
  const tl = h("div", "ev-l");
  tl.append(h("time", "ev-t", "now"), h("span", "ev-dot"), btn("ev-tt talk-go", "Talk to the Executor directly (last resort)…", { act: "talk", tid: t.id }));
  talk.append(tl);
  if (U.direct[t.id]) { const b = h("div", "ev-b"); b.append(talkBody(t.id)); talk.append(b); }
  list.append(talk);
  return list;
}

// ---------------------------------------------------------------------------------------------------------------------
// tiled boards (R4, R5, R7, R8): dwindle, a new pane to the right or below; maximize, minimize to a strip, restore.
export class Tiles {
  constructor(id, label) { this.id = id; this.label = label; this.order = []; this.min = []; this.focus = null; this.full = null; this.ratio = {}; }
  shown() { return this.order.filter((s) => !this.min.includes(s)); }
  add(spec, focus = true) { if (!this.order.includes(spec)) this.order.push(spec); this.min = this.min.filter((s) => s !== spec); if (focus) this.focus = spec; if (this.full && this.full !== spec) this.full = null; }
  close(spec) { const i = this.order.indexOf(spec); if (i < 0) return; this.order.splice(i, 1); this.min = this.min.filter((s) => s !== spec); if (this.full === spec) this.full = null; if (this.focus === spec) this.focus = this.shown()[Math.max(0, i - 1)] ?? null; }
  minimize(spec) { if (!spec || !this.order.includes(spec) || this.min.includes(spec)) return; this.min.push(spec); if (this.full === spec) this.full = null; if (this.focus === spec) this.focus = this.shown().at(-1) ?? null; }
  restore(spec) { spec ??= this.min.at(-1); if (!spec) return; this.min = this.min.filter((s) => s !== spec); this.focus = spec; this.full = null; }
  toggleMax(spec) { spec ??= this.focus; if (!spec) return; this.min = this.min.filter((s) => s !== spec); this.full = this.full === spec ? null : spec; this.focus = spec; }
}
function rects(order, W, H, ratio, gap = 6) {
  const out = {};
  let free = { x: 0, y: 0, w: W, h: H };
  order.forEach((id, i) => {
    if (i === order.length - 1) { out[id] = free; return; }
    const r = ratio[id] ?? 0.5;
    if (free.w >= free.h * 1.1) { const w1 = Math.round((free.w - gap) * r); out[id] = { x: free.x, y: free.y, w: w1, h: free.h }; free = { x: free.x + w1 + gap, y: free.y, w: free.w - w1 - gap, h: free.h }; }
    else { const h1 = Math.round((free.h - gap) * r); out[id] = { x: free.x, y: free.y, w: free.w, h: h1 }; free = { x: free.x, y: free.y + h1 + gap, w: free.w, h: free.h - h1 - gap }; }
  });
  return out;
}
// Draw a board's panes into `area` (absolute children) and its minimized chips into `strip`.
// opts.single: only the focused pane, full size (a phone, or B's one focused pane); opts.back: a back button label.
export function drawTiles(tiles, area, strip, opts = {}) {
  const W = area.clientWidth, H = area.clientHeight;
  let rs = {};
  const shown = tiles.shown();
  if (opts.single) { const f = shown.includes(tiles.focus) ? tiles.focus : shown.at(-1); if (f) rs[f] = { x: 0, y: 0, w: W, h: H }; }
  else if (tiles.full && shown.includes(tiles.full)) rs[tiles.full] = { x: 0, y: 0, w: W, h: H };
  else rs = rects(shown, W, H, tiles.ratio);
  const nodes = new Map([...area.children].filter((n) => n.dataset.pane).map((n) => [n.dataset.pane, n]));
  for (const [spec, n] of nodes) if (!tiles.order.includes(spec)) { n.classList.add("leaving"); setTimeout(() => n.remove(), 180); nodes.delete(spec); }
  for (const spec of tiles.order) {
    let n = nodes.get(spec);
    if (!G.partExists(spec)) continue;
    if (!n) {
      n = h("section", `pane pane-${spec.split("/")[0]} enter`); n.dataset.pane = spec; n.dataset.tiles = tiles.id;
      n.innerHTML = `<header class="ph"></header><div class="pbar"></div><div class="pb"></div><footer class="pf"></footer>`;
      area.append(n);
      requestAnimationFrame(() => requestAnimationFrame(() => n.classList.remove("enter")));
    }
    const r = rs[spec];
    n.classList.toggle("hidden", !r);
    n.classList.toggle("focus", !!r && tiles.focus === spec && shown.length > 1 && !opts.single);
    n.classList.toggle("max", tiles.full === spec);
    if (r) { Object.assign(n.style, { left: `${r.x}px`, top: `${r.y}px`, width: `${r.w}px`, height: `${r.h}px` }); fillPane(n, spec, tiles, opts); }
  }
  let empty = $(":scope > .ws-empty", area);
  const msg = !shown.length ? (tiles.order.length ? "Every pane here is minimized: a chip below brings one back." : opts.empty ?? "Nothing here yet.") : "";
  if (msg && !empty) { empty = h("div", "ws-empty"); area.append(empty); }
  if (empty) { if (msg) empty.textContent = msg; else empty.remove(); }
  if (strip) {
    strip.hidden = !tiles.min.length || opts.single;
    region(strip, `${tiles.min.join()}|${tiles.min.map((s) => G.openOf(G.ticketOfSpec(s))?.id).join()}`, () => [h("span", "minl", `minimized · ${tiles.min.length}`), ...tiles.min.map((s) => {
      const c = btn(`minchip${G.openOf(G.ticketOfSpec(s)) ? " needs" : ""}`, "", { pact: "restore", pane: s, tiles: tiles.id });
      const band0 = h("span", "mband"); band0.style.background = KCOLOR[s.split("/")[0]];
      c.append(band0); if (G.openOf(G.ticketOfSpec(s))) c.append(h("span", "dot"));
      c.append(`${G.ticketOfSpec(s) ?? ""} ${KIND[s.split("/")[0]]}`); c.title = "Restore";
      return c;
    }), h("span", "minh", "` ⇧Z restores the last")]);
  }
}
function fillPane(n, spec, tiles, opts) {
  const sig = `${paneSig(spec)}|${tiles.full === spec}|${opts.single ? 1 : 0}|${opts.back ?? ""}|${n.clientWidth > 520}`;
  if (n._sig === sig) return;
  n._sig = sig;
  const P = paneParts(spec);
  const ph = $(".ph", n);
  const ctl = h("div", "ph-c");
  if (opts.back) ctl.append(btn("back", `‹ ${opts.back}`, { act: "back" }));
  if (!U.mobile) {
    const mk = (cls, act, tip) => { const b = btn(`wc ${cls}`, "", { pact: act, pane: spec, tiles: tiles.id }); b.title = tip; return b; };
    ctl.append(mk("close", "close", "Close (` q)"), mk("min", "min", "Minimize (` z)"), mk(`max${tiles.full === spec ? " on" : ""}`, "max", tiles.full === spec ? "Restore (` f or Esc)" : "Maximize (` f)"));
  }
  const mid = h("div", "ph-x");
  if (P.sub) mid.append(h("span", "ph-sub", P.sub));
  if (P.extra) mid.append(...P.extra);
  if (tiles.full === spec) { const tag = btn("maxtag", "", { pact: "max", pane: spec, tiles: tiles.id }); tag.append(h("span", "", "maximized"), h("kbd", "", "Esc")); mid.prepend(tag); }
  const crumb = h("div", "crumb");
  P.crumbs.forEach((c, i) => { if (i) crumb.append(h("span", "sl", "/")); crumb.append(typeof c === "string" ? h("span", i === P.crumbs.length - 1 ? "ttl" : "cr", c) : c); });
  ph.replaceChildren(ctl, mid, crumb);
  const bar = $(".pbar", n); bar.replaceChildren(...P.bar); bar.hidden = !P.bar.length;
  region($(".pb", n), sig, () => P.body, { stick: P.stick });
  const f = $(".pf", n); const line = h("div", "pline"); line.append(...P.foot); f.replaceChildren(line); f.hidden = !P.foot.length;
}

// ---------------------------------------------------------------------------------------------------------------------
// the command palette (⌘K): every board, every Ticket, every answer, every action, by typing
export function openPalette(q = "") { U.pal = { q, i: 0 }; drawPalette(true); }
export function closePalette() { U.pal = null; $("#layer").replaceChildren(); }
function paletteItems() {
  const items = [...(V.commands?.() ?? [])];
  for (const b of G.openBlocks()) G.optionsOf(b).forEach((label, i) => items.push({ label: `${b.type === "review" ? "review" : "answer"} ${b.tid}: ${label}`, hint: G.topicOf(b), run: () => runChoice(b, i) }));
  for (const tid of Object.keys(TICKETS)) {
    const t = G.ticket(tid);
    items.push({ label: `open ${tid} · ${t.def.title}`, hint: G.stateLabel(t), run: () => V.openTicket(tid) });
    if (E.tickets[tid]) for (const s of G.partsOf(tid).slice(1)) items.push({ label: `open ${tid} ${partLabel(s)}`, hint: KIND[s.split("/")[0]], run: () => V.openPart(s) });
    if (E.tickets[tid] && t.state !== "done") items.push({ label: `talk to ${tid}'s Executor (last resort)`, hint: "bypasses Main", run: () => { U.direct[tid] = "warn"; V.openTalk ? V.openTalk(tid) : V.openTicket(tid); } });
  }
  for (const b of G.selfBlocks()) if (b.state !== "reconsidered" && E.tickets[b.tid]?.state !== "done") items.push({ label: `reconsider Main's answer for ${b.tid}`, hint: b.answer.replace(/\*/g, ""), run: () => G.reconsider(b) });
  items.push({ label: U.playing ? "pause the clock" : "play the clock", hint: "prototype", run: () => { U.playing = !U.playing; } }, { label: "skip 5 minutes", hint: "prototype", run: () => G.advance(5) });
  return items;
}
function drawPalette(focus) {
  const layer = $("#layer");
  if (!U.pal) { layer.replaceChildren(); return; }
  const words = U.pal.q.toLowerCase().split(/\s+/).filter(Boolean);
  const all = paletteItems().filter((it) => words.every((w) => `${it.label} ${it.hint ?? ""}`.toLowerCase().includes(w)));
  U.pal.list = all;
  U.pal.i = Math.min(U.pal.i, Math.max(0, all.length - 1));
  let win = $(".pal", layer);
  if (!win) {
    win = h("div", "win pal");
    const s = h("div", "win-s"); const inp = h("input"); inp.id = "pal-q"; inp.placeholder = "go to · answer · ask Main · open pane"; inp.autocomplete = "off";
    s.append(h("span", "muted", "⌘K"), inp);
    win.append(s, h("div", "win-b pal-l"), h("div", "win-st pal-st"));
    layer.replaceChildren(h("div", "pal-bg"), win);
    inp.addEventListener("input", () => { U.pal.q = inp.value; U.pal.i = 0; drawPalette(); });
  }
  const inp = $("#pal-q", win);
  if (inp.value !== U.pal.q) inp.value = U.pal.q;
  const list = $(".pal-l", win);
  list.replaceChildren(...all.slice(0, 40).map((it, i) => { const r = btn(`pal-i${i === U.pal.i ? " on" : ""}`, "", { pal: i }); r.append(h("span", "pal-t", it.label), h("span", "pal-h", it.hint ?? "")); return r; }));
  if (!all.length) list.append(h("div", "empty-note", "No command matches."));
  $(".pal-st", win).replaceChildren(h("span", "", "↑↓ select · Enter run · Esc close"), h("span", "", `${all.length} commands`));
  $(".pal-i.on", list)?.scrollIntoView({ block: "nearest" });
  if (focus) inp.focus();
}
function runPalette(i) { const it = U.pal?.list?.[i]; closePalette(); if (it) { it.run(); touch(); V.render(); } }
function runChoice(b, i) {
  const r = G.choose(b, i);
  if (r === "words") { U.reply = { id: b.id, mode: "sendback" }; V.openTicket?.(b.tid); }
  else if (U.reply?.id === b.id) U.reply = null;
}

// ---------------------------------------------------------------------------------------------------------------------
// toasts, clock controls
export function toast(msg, kind = "") {
  const n = h("div", `toast ${kind}`, msg);
  $("#toasts").append(n);
  setTimeout(() => { n.classList.add("out"); setTimeout(() => n.remove(), 250); }, 3200);
}
export function player(label) {
  const p = h("div", "player"); p.title = "Prototype controls: fake data, simulated clock";
  p.append(h("span", "proto", label), btn("", U.playing ? "❚❚" : "▶", { act: "play" }), btn(U.speed === 1 ? "on" : "", "1×", { speed: 1 }), btn(U.speed === 4 ? "on" : "", "4×", { speed: 4 }), btn("", "+5 min", { act: "skip" }), btn("", "reset", { act: "reset" }), btn(U.framed ? "on" : "", "phone", { act: "phone" }));
  const a = h("a", "", "variants"); a.href = "../"; p.append(a);
  return p;
}
export function clockText() { return hhmm(E.sim); }

// ---------------------------------------------------------------------------------------------------------------------
// input: clicks, keys, the clock. Shared acts are handled here; a variant handles its own first (V.onAct).
export function start() {
  document.addEventListener("input", (e) => { const k = e.target.dataset?.draft; if (k) U.drafts[k] = e.target.value; });
  document.addEventListener("click", (e) => {
    const t = e.target.closest("button, input, label, [data-ticket], [data-board]");
    if (!t) return;
    const d = t.dataset;
    if (d.pal !== undefined) { runPalette(Number(d.pal)); return; }
    if (t.closest(".pal")) return;
    if (V.onAct?.(d, t, e)) { touch(); V.render(); return; }
    if (d.tview) { V.openTicket(d.tview); touch(); V.render(); return; }
    if (d.open) { V.openPart(d.open, e); touch(); V.render(); return; }
    if (d.ticket && !e.target.closest("button")) { V.openTicket(d.ticket); touch(); V.render(); return; }
    if (d.speed) { U.speed = Number(d.speed); U.playing = true; touch(); V.render(); return; }
    if (d.viewed) { if (t.checked) U.viewed.add(d.viewed); else U.viewed.delete(d.viewed); touch(); V.render(); return; }
    if (d.jump) { const pane = t.closest(".pane"); const f = pane?.querySelector(`.dfile[data-path="${d.jump}"]`); const body = pane && $(".pb", pane); if (f && body) body.scrollTo({ top: body.scrollTop + f.getBoundingClientRect().top - body.getBoundingClientRect().top, behavior: "smooth" }); return; }
    if (d.seg) { if (d.seg.startsWith("mode:")) U.mode[d.seg.slice(5)] = d.v; touch(); V.render(); return; }
    if (d.pact) { const tl = V.tiles?.(d.tiles); if (tl) { if (d.pact === "close") tl.close(d.pane); if (d.pact === "min") tl.minimize(d.pane); if (d.pact === "max") tl.toggleMax(d.pane); if (d.pact === "restore") tl.restore(d.pane); } touch(); V.render(); return; }
    const b = d.block ? E.blocks[d.block] : null;
    switch (d.act) {
      case "choose": { const r = G.choose(b, Number(d.i)); if (r === "words") { U.reply = { id: b.id, mode: "sendback" }; delete U.drafts[`reply:${b.id}`]; } else if (U.reply?.id === b?.id) U.reply = null; break; }
      case "words": U.reply = { id: b.id, mode: "words" }; break;
      case "reply-send": { if (G.answerInWords(b, U.drafts[`reply:${b.id}`] ?? "")) { U.reply = null; delete U.drafts[`reply:${b.id}`]; } break; }
      case "reply-cancel": U.reply = null; break;
      case "undo": G.undo(b); break;
      case "reconsider": G.reconsider(b); break;
      case "send-main": G.sendMain(U.drafts.main ?? ""); U.drafts.main = ""; break;
      case "talk": U.direct[d.tid] ??= "warn"; V.openTalk ? V.openTalk(d.tid) : null; break;
      case "talk-open": U.direct[d.tid] = "open"; break;
      case "ask-main": U.direct[d.tid] = undefined; delete U.direct[d.tid]; U.drafts.main = `${d.tid}: `; V.showMain?.(); break;
      case "send-direct": G.sendDirect(d.tid, U.drafts[`direct:${d.tid}`] ?? ""); U.drafts[`direct:${d.tid}`] = ""; break;
      case "fold": fold(d.conv, d.key, d.kind); return;
      case "ev-toggle": if (U.open.has(d.ev)) U.open.delete(d.ev); else U.open.add(d.ev); break;
      case "play": U.playing = !U.playing; break;
      case "skip": G.advance(5); break;
      case "reset": location.search = ""; return;
      case "phone": U.framed = !U.framed; break;
      case "cmd": openPalette(); return;
      default: break;
    }
    touch(); V.render();
    if (d.act === "words" || (d.act === "choose" && U.reply)) focusReply();
    if (d.act === "talk-open") setTimeout(() => { const ta = [...document.querySelectorAll(`[data-draft="direct:${d.tid}"]`)].find((x) => x.offsetParent); ta?.focus(); });
  });
  document.addEventListener("keydown", (e) => {
    if (U.pal) {
      if (e.key === "Escape") { e.preventDefault(); closePalette(); return; }
      if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); U.pal.i = Math.max(0, Math.min((U.pal.list?.length ?? 1) - 1, U.pal.i + (e.key === "ArrowDown" ? 1 : -1))); drawPalette(); return; }
      if (e.key === "Enter") { e.preventDefault(); runPalette(U.pal.i); return; }
      return;
    }
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") { e.preventDefault(); openPalette(); return; }
    const typing = e.target.matches?.("textarea, input[type=text], input:not([type])");
    if (typing) {
      if (e.key === "Enter" && !e.shiftKey && e.target.dataset.draft) {
        e.preventDefault();
        const send = e.target.parentElement.querySelector(".send"); send?.click();
      } else if (e.key === "Escape") e.target.blur();
      return;
    }
    if (e.altKey && /^Digit[1-9]$/.test(e.code)) {
      const b = keyBlock(); const i = Number(e.code.slice(5)) - 1;
      if (b && i < G.optionsOf(b).length) { e.preventDefault(); runChoice(b, i); touch(); V.render(); if (U.reply) focusReply(); }
      return;
    }
    if (U.leader) {
      U.leader = false; e.preventDefault();
      const tl = V.tiles?.();
      const k = e.key;
      if (V.leader?.(k, e)) { touch(); V.render(); return; }
      if (tl) {
        if (k === "f") tl.toggleMax();
        else if (k === "z") tl.minimize(tl.focus);
        else if (k === "Z") tl.restore();
        else if (k === "q") tl.close(tl.focus);
        else if (k.startsWith("Arrow")) moveFocus(tl, k);
      }
      touch(); V.render(); return;
    }
    if (e.key === "`") { e.preventDefault(); U.leader = true; touch(); V.render(); return; }
    if (e.key === "Escape") { const tl = V.tiles?.(); if (tl?.full) { tl.full = null; touch(); V.render(); return; } if (V.escape?.()) { touch(); V.render(); } return; }
    if (V.key?.(e)) { touch(); V.render(); }
  });
  G.on("needs", (t) => { if (!U.ff) toast(`${t.id} needs you · ${G.topicOf(G.openOf(t.id) ?? { question: "" })}`, "needs"); });
  G.on("self", (t) => { if (!U.ff) toast(`Main answered ${t.id}'s question for you`, "self"); });
  G.on("reconsider", (tid) => V.openTicket(tid));
  addEventListener("resize", () => { touch(); V.render(); });
  let last = performance.now();
  const frame = (now) => {
    const dt = (now - last) / 1000; last = now;
    if (U.playing && !document.hidden) { G.advance(Math.min(dt, 0.25) * U.speed); V.render(); }
    requestAnimationFrame(frame);
  };
  U.ff = true; G.advance(Number(params.get("at") || 0)); U.ff = false;
  U.mobile = U.framed || params.get("view") === "phone" || innerWidth < 700;
  V.boot?.();
  V.render();
  requestAnimationFrame(frame);
}
function focusReply() { setTimeout(() => { const ta = [...document.querySelectorAll("[data-draft^='reply:']")].find((x) => x.offsetParent); if (ta) { ta.focus(); ta.setSelectionRange(ta.value.length, ta.value.length); } }); }
function moveFocus(tl, key) {
  const nodes = tl.shown().map((s) => [s, document.querySelector(`.pane[data-tiles="${tl.id}"][data-pane="${CSS.escape(s)}"]`)]).filter(([, n]) => n);
  const cur = nodes.find(([s]) => s === tl.focus)?.[1]?.getBoundingClientRect();
  if (!cur) { tl.focus = nodes[0]?.[0] ?? null; return; }
  const cx = cur.left + cur.width / 2, cy = cur.top + cur.height / 2;
  let best = null, bd = Infinity;
  for (const [s, n] of nodes) {
    if (s === tl.focus) continue;
    const r = n.getBoundingClientRect(); const x = r.left + r.width / 2, y = r.top + r.height / 2;
    const ok = key === "ArrowLeft" ? x < cx - 4 : key === "ArrowRight" ? x > cx + 4 : key === "ArrowUp" ? y < cy - 4 : y > cy + 4;
    const dist = Math.hypot(x - cx, y - cy);
    if (ok && dist < bd) { bd = dist; best = s; }
  }
  if (best) tl.focus = best;
}
