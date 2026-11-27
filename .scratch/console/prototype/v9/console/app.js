// Prototype v9: the console revised with what T3 Code does (../index.html lists each lesson and where to see it).
// Desktop: the inbox on the left (Needs you, Done, Working folded, Settled folded), the center (the open decisions as
// cards, a Ticket's view, or the Dashboard), Main on the right, resized by dragging its border. Phone (<720px): the inbox
// with the decisions on top, a Ticket full screen, Main as a bottom sheet. Content and logic: engine.js; the turn
// grammar: turns.js.

import * as G from "./engine.js";
import { U, $, h, btn, chip, params, region, touch, variant, start, drawTiles, Tiles, dashTable, player, partLabel, decisionBlock, mainComposer, keyBlock, verdictLine } from "./ui.js";
import * as T from "./turns.js";
const { E, HOSTS, TICKETS, hhmm } = G;

// ---------------------------------------------------------------------------------------------------------------------
// Main's width. The limits come from the neighbours (T3: the body keeps 640px, a side panel 360px, below which its
// composer overflows): Main is at least 360px wide and leaves the board 640px. Dragging it below 60% of its minimum
// collapses it to a strip that keeps the Needs you count. Width and collapse are remembered per board.
const MAIN = { def: 440, min: 360, boardMin: 640, inbox: 264, collapseAt: 0.6, peek: 56 };
const store = {
  get(board) { try { return JSON.parse(localStorage.getItem(`pivot.v9.main.${board}`)) ?? {}; } catch { return {}; } },
  set(board, v) { try { localStorage.setItem(`pivot.v9.main.${board}`, JSON.stringify({ ...store.get(board), ...v })); } catch {} },
};
const S = {
  view: ["dash", "needs"].includes(params.get("board")) ? params.get("board") : "needs", prev: "needs", tv: null,
  max: false, sheet: params.get("sheet") === "open" ? "open" : "peek", details: false,
  folds: { working: params.get("working") === "1", settled: false }, read: new Set(), settled: new Set(), closed: new Set(),
  drag: null, sdrag: null,
};
const board = () => S.view;
const TV = new Tiles("ticket", "ticket");

// The order of what needs a person (T3: approval > input > … > failed): a review to confirm, a question, a failure.
const PRI = { review: 0, ask: 1, fail: 2 };
const WORD = { review: "Review", ask: "Input", fail: "Failed" };
const needsSorted = () => G.openBlocks().sort((a, b) => PRI[a.type] - PRI[b.type] || a.at - b.at);

// ---------------------------------------------------------------------------------------------------------------------
// the inbox (T3's sidebar order: what needs you, what came back done, then folded: working, settled)
function sections() {
  const open = needsSorted();
  const need = new Set(open.map((b) => b.tid));
  const all = Object.keys(TICKETS).map(G.ticket);
  return {
    needs: open,
    done: all.filter((t) => G.ended(t) && !need.has(t.id) && !S.settled.has(t.id)).sort((a, b) => b.doneAt - a.doneAt),
    working: all.filter((t) => !need.has(t.id) && !G.ended(t)).sort((a, b) => (a.state === "queued") - (b.state === "queued") || a.def.start - b.def.start),
    settled: all.filter((t) => G.ended(t) && !need.has(t.id) && S.settled.has(t.id)),
  };
}
const ago = (sim) => { const m = Math.round(E.sim - sim); return m < 1 ? "now" : `${m}m`; };
function irow(t, cls, icon, text, right, extra = []) {
  const r = h("div", `irow ${cls}${S.view === "ticket" && S.tv === t.id ? " on" : ""}`);
  const b = btn("ir-b", "", { tview: t.id });
  b.title = `${t.id} · ${t.def.title}`;
  b.append(icon, h("span", "ir-id", t.id), h("span", "ir-t", text), right);
  r.append(b, ...extra);
  return r;
}
function needRow(b) {
  const t = G.ticket(b.tid);
  return irow(t, `need n-${b.type}`, h("span", `st-ic st-${b.type}`), b.type === "review" ? `review · ${verdictLine(b)}` : G.topicOf(b), h("span", `ir-w w-${b.type}`, WORD[b.type]));
}
// A working Ticket is one line: its state, what it does now, how long it has run (lead: state, current step, elapsed).
function workRow(t) {
  if (t.state === "queued") return irow(t, "queued", h("span", "st-ic st-queued"), t.def.title, h("span", "ir-w", hhmm(Math.ceil(t.def.start))));
  return irow(t, "work", h("span", "st-ic st-running"), G.nowLine(t), h("span", "ir-w w-run", `${G.elapsed(t)}m`));
}
function doneRow(t, settled) {
  const unread = !settled && !S.read.has(t.id);
  const extra = settled ? [] : [btn("ir-settle", "✓", { settle: t.id })];
  if (!settled) extra[0].title = "Settle: move to Settled";
  return irow(t, `done${unread ? " unread" : ""}`, h("span", `st-ic st-${t.state}`), t.def.title, h("span", `ir-w${unread ? " w-done" : ""}`, unread ? (t.state === "dropped" ? "Dropped" : "Done") : ago(t.doneAt)), extra);
}
function health() {
  const n = btn("health", "", { view: "dash" });
  n.title = "Hosts and today's work: open the Dashboard";
  for (const host of ["central", "node"]) {
    const st = G.hostStats(host);
    const x = h("span", `hh${st.trouble ? " bad" : ""}`);
    x.append(h("span", `hdot${st.trouble ? " bad" : " on"}`), h("span", "", host));
    // Host status shows only on trouble (tier 2): a healthy host is a dot and its name.
    if (st.trouble) x.append(h("span", "hh-t", st.trouble));
    n.append(x);
  }
  n.append(h("span", "sp"), h("span", "clock", hhmm(E.sim)));
  return n;
}
function group(id, label, list, row, { folded = false } = {}) {
  const sec = h("section", `isec s-${id}`);
  const hd = folded ? btn(`is-h fold${S.folds[id] ? " open" : ""}`, "", { ifold: id }) : h("div", "is-h");
  hd.append(h("span", "is-l", label), h("span", "is-n", String(list.length)));
  if (folded) hd.append(h("span", "chev", "›"));
  sec.append(hd);
  if (!folded || S.folds[id]) for (const x of list) sec.append(row(x));
  if (!folded && !list.length) sec.append(h("div", "is-empty", id === "needs" ? "Nothing needs you." : "Nothing came back yet."));
  return sec;
}
function drawInbox() {
  const el = $("#inbox");
  region(el, `${E.rev}|${U.rev}|${U.mobile}|${Math.floor(E.sim * 4)}`, () => {
    const sx = sections();
    const top = h("div", "ib-top");
    const k = btn("ib-k", "", { act: "cmd" }); k.append(h("span", "", "Search, act, shortcuts"), h("kbd", "", "⌘K"));
    top.append(h("div", "ib-brand", "◆ Pivot"), health(), k);
    const list = h("div", "ib-list");
    // On a phone the inbox is the first screen, so the decisions are there as cards; on a desktop they are the center.
    if (U.mobile) {
      const sec = h("section", "isec s-needs");
      const hd = h("div", "is-h"); hd.append(h("span", "is-l", "Needs you"), h("span", "is-n", String(sx.needs.length))); sec.append(hd);
      for (const b of sx.needs) sec.append(decisionBlock(b, "card"));
      if (!sx.needs.length) sec.append(h("div", "is-empty", "Nothing needs you."));
      list.append(sec);
    } else list.append(group("needs", "Needs you", sx.needs, needRow));
    list.append(group("done", "Done", sx.done, (t) => doneRow(t, false)), group("working", "Working", sx.working, workRow, { folded: true }), group("settled", "Settled", sx.settled, (t) => doneRow(t, true), { folded: true }));
    const foot = h("div", "ib-foot"); foot.append(player("v9"));
    return [top, list, foot];
  });
}

// ---------------------------------------------------------------------------------------------------------------------
// the center: the open decisions as cards (the Needs you board, R6 and R17), the Dashboard (R18), or a Ticket (R19)
function drawNeeds() {
  region($("#needsv"), `${E.rev}|${U.rev}|${keyBlock()?.id}`, () => {
    const col = h("div", "nv");
    const open = needsSorted();
    const hd = h("div", "nv-h");
    hd.append(h("h1", "", "Needs you"), h("span", "is-n big", String(open.length)), h("span", "sp"), h("span", "muted", "review → question → failed, oldest first"));
    col.append(hd);
    for (const b of open) col.append(decisionBlock(b, "card"));
    if (!open.length) {
      const sx = sections();
      const e = h("div", "nv-empty");
      e.append(h("div", "nv-big", "Nothing needs you."), h("div", "muted", `${sx.working.filter((t) => t.state === "running").length} working · ${sx.done.length} came back done. They wait in the list on the left.`));
      col.append(e);
    }
    return col;
  });
}
function drawDash() {
  region($("#dash"), `${E.rev}|${U.rev}|${Math.floor(E.sim)}`, () => {
    const box = h("div", "dash-in");
    const hd = h("div", "nv-h"); hd.append(btn("tv-back", "‹ Needs you", { view: "needs" }), h("h1", "", "Dashboard"), h("span", "sp"), h("span", "muted", "on demand: host load, running, done today, cost"));
    box.append(hd, dashTable());
    return box;
  });
}

function tabsOf(tid) {
  if (!E.tickets[tid]) return [];
  const b = G.openOf(tid);
  return G.partsOf(tid).map((s) => {
    const [kind] = s.split("/");
    const label = kind === "session" ? "Session" : kind === "review" ? "Review" : kind === "term" ? "Terminal" : partLabel(s);
    const needs = b && ((kind === "review" && b.type === "review") || (kind === "session" && b.type !== "review"));
    return { spec: s, label, needs };
  });
}
function firstSpec(tid) {
  if (!E.tickets[tid]) return null;
  // A review opens on its criteria (R14, R15: the judgment surface is not the session); anything else on the session.
  return G.openOf(tid)?.type === "review" ? `review/${tid}` : `session/${tid}`;
}
function openTicket(tid) {
  if (!G.ticket(tid)) return;
  if (S.view !== "ticket") S.prev = S.view;
  const spec = firstSpec(tid);
  if (S.tv !== tid || !TV.order.length) { S.tv = tid; TV.order = spec ? [spec] : []; TV.min = []; TV.full = null; TV.focus = spec; }
  else if (spec && G.openOf(tid)) TV.add(spec);
  S.view = "ticket"; S.max = false; S.details = false;
  if (G.ended(G.ticket(tid))) S.read.add(tid);
  if (U.mobile) S.sheet = "peek";
}
function closeTicket() { S.view = S.prev === "dash" ? "dash" : "needs"; S.tv = null; TV.order = []; TV.min = []; }
function pick(spec, split) {
  if (split && !U.mobile) { TV.add(spec); return; }
  TV.order = [spec]; TV.min = []; TV.full = null; TV.focus = spec;
}
// A link to a part: in its Ticket's view it splits right (a phone shows it alone); elsewhere it opens that Ticket.
function openPart(spec) {
  if (!G.partExists(spec)) return;
  const tid = G.ticketOfSpec(spec);
  if (!tid) return;
  if (S.view !== "ticket" || S.tv !== tid) { openTicket(tid); pick(spec, false); return; }
  pick(spec, !U.mobile);
}
function details(t) {
  const box = h("div", "tvd");
  const first = t.entries.find((e) => e.kind === "user");
  const kv = (k, v) => { const r = h("div", "kv"); r.append(h("span", "k", k), typeof v === "string" ? h("span", "v", v) : v); return r; };
  const grid = h("div", "kvs");
  grid.append(kv("host", `${t.def.host} · ${HOSTS[t.def.host]}`), kv("started", hhmm(t.def.start)), kv("elapsed", `${G.elapsed(t)} min`), kv("tokens", `${Math.round(G.tokens(t) / 1000)}k · $${G.cost(t).toFixed(2)}`));
  if (G.partExists(`diff/${t.id}`) && G.partsOf(t.id).includes(`diff/${t.id}`)) grid.append(kv("changes", partLabel(`diff/${t.id}`).slice(5)));
  grid.append(kv("work dir", t.def.cwd));
  box.append(grid);
  if (first) box.append(h("div", "k", "brief"), h("div", "tvd-brief", first.text.replace(/^Brief: /, "")));
  return box;
}
function drawTv() {
  const t = G.ticket(S.tv);
  if (!t) return;
  const b = G.openOf(t.id);
  region($("#tvbar"), `${t.id}|${t.rev}|${b?.rev}|${Math.floor(E.sim)}|${U.mobile}|${S.details}`, () => {
    const row = h("div", "tv-h");
    const st = b ? WORD[b.type] : t.state === "running" ? `Working ${G.elapsed(t)}m` : t.state === "queued" ? `starts ${hhmm(Math.ceil(t.def.start))}` : t.state === "dropped" ? "Dropped" : "Done";
    row.append(btn("tv-back", U.mobile ? "‹" : "‹ Esc", { act: "tv-back" }), chip(t.id), h("span", "tv-t", t.def.title), h("span", "sp"), h("span", `tv-s ${b ? `w-${b.type}` : t.state === "running" ? "w-run" : ""}`, st));
    if (E.tickets[t.id]) { const d = btn(`tv-dt${S.details ? " on" : ""}`, "Details", { act: "details" }); d.title = "Host, time, tokens, changes, the brief"; row.append(d); }
    return row;
  });
  const tabs = tabsOf(t.id);
  region($("#tvtabs"), `${t.id}|${tabs.map((x) => `${x.spec}${x.needs ? "!" : ""}`).join()}|${TV.order.join()}|${TV.focus}`, () => tabs.map((x) => {
    const b2 = btn(`tvtab${TV.order.includes(x.spec) ? " on" : ""}${TV.focus === x.spec ? " focus" : ""}`, "", { item: x.spec });
    if (x.needs) b2.append(h("span", `st-ic st-${b.type}`));
    b2.append(x.label);
    b2.title = U.mobile ? "" : "Click: show · ⌘-click: split right";
    return b2;
  }));
  $("#tvtabs").hidden = !tabs.length;
  const dt = $("#tvdetails");
  dt.hidden = !S.details || !E.tickets[t.id];
  if (!dt.hidden) region(dt, `${t.id}|${t.rev}|${Math.floor(E.sim)}`, () => details(E.tickets[t.id]));
  const empty = E.tickets[t.id] ? "Pick a part above." : `${t.id} is queued on ${t.def.host}: its Executor starts at ${hhmm(Math.ceil(t.def.start))}.`;
  if (U.mobile) { const one = new Tiles("ticket", ""); one.order = TV.focus ? [TV.focus] : []; one.focus = TV.focus; drawTiles(one, $("#tvws"), null, { single: true, empty }); }
  else drawTiles(TV, $("#tvws"), $("#tvstrip"), { empty });
}

// ---------------------------------------------------------------------------------------------------------------------
// Main: its turns, the Needs you lines above its composer, the composer. A resizable panel on a desktop, a sheet on a phone.
function mainState() { const s = store.get(board()); return { w: s.w ?? MAIN.def, collapsed: s.collapsed }; }
function geometry() {
  const W = $("#row").clientWidth;
  const inboxW = S.max ? 0 : MAIN.inbox;
  const max = W - inboxW - MAIN.boardMin;
  return { W, max, fits: max >= MAIN.min };
}
function layout() {
  const body = document.body;
  const side = $("#side");
  if (U.mobile) {
    body.classList.remove("main-collapsed", "main-over", "main-max");
    side.style.width = "";
    if (!S.sdrag) side.style.height = S.sheet === "open" ? `${Math.round($("#app").clientHeight * 0.88)}px` : `${MAIN.peek}px`;
    body.classList.toggle("sheet-open", S.sheet === "open");
    return;
  }
  side.style.height = "";
  const g = geometry();
  const st = mainState();
  // Too narrow for Main and a 640px board side by side: Main starts collapsed and opens over the board.
  const collapsed = !S.max && (st.collapsed ?? !g.fits);
  body.classList.toggle("main-max", S.max);
  body.classList.toggle("main-collapsed", collapsed);
  body.classList.toggle("main-over", !g.fits && !collapsed && !S.max);
  if (S.drag) return;
  side.style.width = S.max ? "" : `${g.fits ? Math.max(MAIN.min, Math.min(st.w, g.max)) : Math.min(st.w, g.W - 48)}px`;
}
function drawMain() {
  const el = $("#side");
  if (!el._built) {
    el._built = true;
    el.innerHTML = `<header class="ph mh"></header><div class="pb mbody"></div><div class="attn"></div><footer class="pf mf"></footer>`;
    $(".mf", el).append(mainComposer());
  }
  const open = needsSorted();
  region($(".mh", el), `${S.max}|${U.mobile}|${T.VIS.level}|${open.length}|${S.sheet}|${U.rev}`, () => {
    const out = [];
    if (U.mobile) out.push(btn("grab", "", { act: "sheet" }));
    const t = h("div", "mh-t");
    t.append(h("span", "logo", "◆"), h("span", "ttl", "Main"));
    if (U.mobile && open.length) t.append(h("span", "cnt", String(open.length)));
    if (U.mobile && S.sheet !== "open") { const last = E.main.filter((i) => i.type === "entry" && i.entry.kind === "assistant").at(-1); t.append(h("span", "mh-last", last ? last.entry.text.split("\n")[0].replace(/[*`]/g, "") : "")); }
    out.push(t, visMenu());
    if (!U.mobile) {
      const c = btn("mbtn", "⇥", { act: "main-min" }); c.title = "Collapse Main to a strip (` m) · or drag its border right";
      const m = btn(`mbtn${S.max ? " on" : ""}`, S.max ? "⤡" : "⤢", { act: "main-max" }); m.title = S.max ? "Restore (Esc)" : "Maximize Main (R8)";
      out.push(c, m);
    } else out.push(btn("mbtn", S.sheet === "open" ? "▾" : "▴", { act: "sheet" }));
    return out;
  });
  region($(".mbody", el), `${E.mainRev}|${U.rev}|${T.VIS.level}`, () => T.mainParts(), { stick: true });
  const at = $(".attn", el);
  region(at, `${open.map((b) => `${b.id}.${b.rev}`).join()}|${U.rev}`, () => T.attention(open));
  at.hidden = !open.length;
  region($("#mainstrip"), `${open.length}`, () => { const n = [h("span", "logo", "◆"), h("span", "ms-l", "Main")]; if (open.length) n.splice(1, 0, h("span", "cnt", String(open.length))); return n; });
  $("#mainstrip").title = `Show Main (\` m)${open.length ? ` · ${open.length} need you` : ""}`;
}
// T3's "Tool calls in chat" levels, for Main and every session at once.
function visMenu() {
  const d = h("details", "vmenu");
  const cur = T.LEVELS.find(([v]) => v === T.VIS.level);
  const s = h("summary", "", ""); s.append(h("span", "muted", "View"), h("span", "", cur[1]), h("span", "chev", "▾"));
  d.append(s);
  const list = h("div", "vm-l");
  for (const [v, label, sub] of T.LEVELS) { const b = btn(`vm-i${v === T.VIS.level ? " on" : ""}`, "", { vis: v }); b.append(h("span", "", label), h("span", "muted", sub)); list.append(b); }
  list.append(h("div", "vm-n muted", "Questions, reviews, failures and errors always show."));
  d.append(list);
  return d;
}

// Drag the border between the board and Main (T3: a 1px line, no library). Double-click resets; Left/Right step it.
function grip() {
  const g = $("#grip");
  const side = $("#side");
  g.addEventListener("pointerdown", (e) => {
    if (U.mobile || S.max) return;
    e.preventDefault();
    g.setPointerCapture(e.pointerId);
    S.drag = { x: e.clientX, w: side.getBoundingClientRect().width, cur: null, collapse: false };
    document.body.classList.add("dragging");
  });
  g.addEventListener("pointermove", (e) => {
    if (!S.drag) return;
    const raw = S.drag.w + (S.drag.x - e.clientX);
    const { max } = geometry();
    S.drag.collapse = raw < MAIN.min * MAIN.collapseAt;
    S.drag.cur = Math.max(MAIN.min, Math.min(raw, max));
    side.style.width = `${S.drag.cur}px`;
    document.body.classList.toggle("will-collapse", S.drag.collapse);
    g.dataset.w = S.drag.collapse ? "release to collapse" : `${Math.round(S.drag.cur)}px`;
    if (S.view === "ticket" && !U.mobile) drawTiles(TV, $("#tvws"), $("#tvstrip"), {});
  });
  const end = () => {
    const d = S.drag;
    if (!d) return;
    S.drag = null;
    document.body.classList.remove("dragging", "will-collapse");
    if (d.collapse) store.set(board(), { collapsed: true });
    else if (d.cur) store.set(board(), { w: Math.round(d.cur), collapsed: false });
    touch(); render();
  };
  g.addEventListener("pointerup", end);
  g.addEventListener("pointercancel", end);
  g.addEventListener("dblclick", () => { store.set(board(), { w: MAIN.def, collapsed: false }); touch(); render(); });
  g.addEventListener("keydown", (e) => {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    e.preventDefault();
    const { max } = geometry();
    store.set(board(), { w: Math.max(MAIN.min, Math.min(mainState().w + (e.key === "ArrowLeft" ? 24 : -24), max)), collapsed: false });
    touch(); render();
  });
}
// The phone's sheet: drag its header up to open, down to peek; a tap on the header toggles it. The drag follows the
// pointer over the whole page and is captured only once it moves, so a tap on a header button stays that button's click.
function sheet() {
  const side = $("#side");
  side.addEventListener("pointerdown", (e) => {
    if (!U.mobile || !e.target.closest(".mh") || e.target.closest(".vmenu")) return;
    S.sdrag = { y: e.clientY, h: side.getBoundingClientRect().height, moved: false, id: e.pointerId, tap: !e.target.closest("button") };
  });
  document.addEventListener("pointermove", (e) => {
    if (!S.sdrag) return;
    const dy = S.sdrag.y - e.clientY;
    if (!S.sdrag.moved && Math.abs(dy) > 6) { S.sdrag.moved = true; side.setPointerCapture(S.sdrag.id); }
    if (!S.sdrag.moved) return;
    const H = $("#app").clientHeight;
    side.style.height = `${Math.max(MAIN.peek, Math.min(H * 0.92, S.sdrag.h + dy))}px`;
  });
  document.addEventListener("pointerup", () => {
    const d = S.sdrag;
    if (!d) return;
    S.sdrag = null;
    if (d.moved) S.sheet = side.getBoundingClientRect().height > $("#app").clientHeight * 0.4 ? "open" : "peek";
    else if (d.tap) S.sheet = S.sheet === "open" ? "peek" : "open";
    else return;
    touch(); render();
  });
}

// ---------------------------------------------------------------------------------------------------------------------
function render() {
  U.mobile = U.framed || params.get("view") === "phone" || innerWidth < 720;
  const body = document.body;
  body.classList.toggle("mobile", U.mobile);
  body.classList.toggle("framed", U.framed);
  // A review the person closed as done is settled with it (T3's settle, tied to the review's done).
  for (const b of G.allBlocks()) if (b.type === "review" && b.state === "closed" && !S.closed.has(b.id)) { S.closed.add(b.id); S.settled.add(b.tid); S.read.add(b.tid); }
  if (S.view === "ticket" && G.ended(G.ticket(S.tv))) S.read.add(S.tv);
  if (S.tv) TV.order = TV.order.filter((s) => G.partExists(s));
  const n = G.openBlocks().length;
  document.title = n ? `(${n}) Needs you · Pivot v9` : "Pivot console · v9";
  body.dataset.view = S.view;
  layout();
  drawInbox();
  $("#needsv").hidden = S.view !== "needs";
  $("#dash").hidden = S.view !== "dash";
  $("#tv").hidden = S.view !== "ticket";
  if (S.view === "needs" && !U.mobile) drawNeeds();
  if (S.view === "dash") drawDash();
  if (S.view === "ticket") drawTv();
  drawMain();
}

variant({
  render, openTicket, openPart,
  session: T.sessionParts,
  keyTicket: () => S.view === "ticket" ? S.tv : needsSorted()[0]?.tid,
  tiles: () => (S.view === "ticket" && !U.mobile ? TV : null),
  openSession: (tid) => { openTicket(tid); pick(`session/${tid}`, false); },
  onAct(d, t, e) {
    if (d.fold) { T.toggle(d.fold); return true; }
    if (d.vis) { T.setLevel(d.vis); return true; }
    if (d.view) { if (S.view === "ticket") closeTicket(); S.view = d.view; return true; }
    if (d.ifold) { S.folds[d.ifold] = !S.folds[d.ifold]; return true; }
    if (d.settle) { S.settled.add(d.settle); S.read.add(d.settle); return true; }
    if (d.item) { pick(d.item, e.metaKey || e.ctrlKey); return true; }
    switch (d.act) {
      case "tv-back": closeTicket(); return true;
      case "details": S.details = !S.details; return true;
      case "main-min": toggleMain(); return true;
      case "main-strip": store.set(board(), { collapsed: false }); return true;
      case "main-max": S.max = !S.max; if (S.max) store.set(board(), { collapsed: false }); return true;
      case "sheet": S.sheet = S.sheet === "open" ? "peek" : "open"; return true;
      case "send-decision": {
        const b = E.blocks[d.block];
        const key = `direct:${d.tid}`;
        if (G.answerInWords(b, U.drafts[key] ?? "")) { U.drafts[key] = ""; for (const ta of document.querySelectorAll(`[data-draft="${key}"]`)) ta.value = ""; }
        return true;
      }
      default: return false;
    }
  },
  leader(k) {
    if (k === "m") { toggleMain(); return true; }
    if (k === "d") { S.view = "dash"; return true; }
    if (k === "v") { const i = T.LEVELS.findIndex(([v]) => v === T.VIS.level); T.setLevel(T.LEVELS[(i + 1) % T.LEVELS.length][0]); return true; }
    return false;
  },
  escape() {
    if (U.mobile && S.sheet === "open") { S.sheet = "peek"; return true; }
    if (S.max) { S.max = false; return true; }
    if (S.view === "ticket") { closeTicket(); return true; }
    if (S.view === "dash") { S.view = "needs"; return true; }
    return false;
  },
  // ⌘K holds every shortcut (the bottom shortcut bar is gone): each one is a command with its key as the hint.
  commands: () => [
    { label: "go to Needs you", hint: "Esc from a Ticket", run: () => { closeTicket(); S.view = "needs"; } },
    { label: "go to Dashboard", hint: "` d · or click the hosts line", run: () => { closeTicket(); S.view = "dash"; } },
    { label: "show or hide Main", hint: "` m · drag its border", run: toggleMain },
    { label: "maximize Main", hint: "Esc restores", run: () => { S.max = true; } },
    { label: "reset Main's width", hint: "double-click its border", run: () => store.set(board(), { w: MAIN.def, collapsed: false }) },
    { label: "ask Main…", hint: "focus Main's box", run: () => { store.set(board(), { collapsed: false }); S.sheet = "open"; setTimeout(() => $("[data-draft=main]")?.focus()); } },
    ...T.LEVELS.map(([v, label, sub]) => ({ label: `view: ${label}`, hint: `${sub} · \` v cycles`, run: () => T.setLevel(v) })),
    ...Object.keys(TICKETS).filter((id) => G.ended(G.ticket(id)) && !S.settled.has(id)).map((id) => ({ label: `settle ${id}`, hint: "move it to Settled", run: () => { S.settled.add(id); S.read.add(id); } })),
    { label: "keys: answer the decision in view", hint: "Alt+1…9", run: () => {} },
    { label: "keys: maximize, minimize, close the focused pane", hint: "` f · ` z · ` q", run: () => {} },
    { label: "keys: move focus between panes", hint: "` ←→↑↓", run: () => {} },
  ],
  boot() {
    // A link's level applies to this page only; the person's own choice stays saved.
    if (T.LEVELS.some(([v]) => v === params.get("vis"))) T.VIS.level = params.get("vis");
    if (params.get("tv")) openTicket(params.get("tv"));
    if (params.get("item")) pick(params.get("item"), false);
    for (const s of (params.get("split") || "").split(",").filter(Boolean)) TV.add(s);
    for (const k of (params.get("fold") || "").split(",").filter(Boolean)) T.toggle(k);
    if (params.get("main") === "max") S.max = true;
    grip(); sheet();
  },
});
function toggleMain() { const st = mainState(); store.set(board(), { collapsed: !(st.collapsed ?? !geometry().fits) }); }
start();
window.proto = { S, TV, E, U, G, T, MAIN, store, openTicket, render };
