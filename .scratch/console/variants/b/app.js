// Variant B, "Rail inbox": boards on a left rail; a Ticket opens as a mail client does, its parts listed on the left
// (Review, Session, Diff, Terminal, NOTES, Talk to Executor, which opens the Session with its composer) and one in
// focus, ⌘-click splitting a second one to the right; Main stays in the right sidebar; the Dashboard is one grouped
// table. Content and logic: ../shared/engine.js.

import * as G from "../shared/engine.js";
import { U, $, h, btn, chip, kbd, params, region, touch, variant, start, drawTiles, Tiles, dashTable, paneParts, paneSig, player, clockText, openPalette, stateDot, partLabel, abbreviate, decisionBlock, settledLine, flash } from "../shared/ui.js";
import { drawMain, hostBoards, syncNeeds, phoneNav, phoneNeeds, footHints } from "../shared/frame.js";
const { E, HOSTS, hhmm } = G;

const S = { cur: params.get("board") || "central", prev: "central", tv: null, side: params.get("side") !== "0", sideMax: false, pv: params.get("pv") || "needs", ptv: null, sel: 0 };
const B = hostBoards();
const TV = new Tiles("ticket", "ticket");
const tilesOf = (id) => id === "ticket" ? TV : B[id];
const curTiles = () => S.cur === "ticket" ? TV : B[S.cur] ?? null;

// ---------------------------------------------------------------------------------------------------------------------
// the Ticket view: a list of the Ticket's parts, one in focus
function decisionSpec(b) { return b.type === "review" ? `review/${b.tid}` : `card/${b.id}`; }
function items(tid) {
  const t = G.ticket(tid);
  const out = [];
  const b = G.decisionOf(tid);
  if (b) out.push({ spec: decisionSpec(b), label: b.type === "review" ? "Review" : "Question", sub: b.state === "open" ? "needs you" : G.settledText(b).replace(/^You /, "you "), needs: b.state === "open" });
  if (!E.tickets[tid]) return out;
  for (const s of G.partsOf(tid)) {
    const [kind] = s.split("/");
    if (kind === "review") continue;
    let sub = "";
    if (kind === "session") { const last = t.entries.at(-1); sub = `${hhmm(t.def.start)}–${last ? G.clockOf(last.at) : hhmm(t.def.start)} · ${abbreviate(G.tokens(t))} tok`; }
    if (kind === "diff") sub = partLabel(s).slice(5);
    if (kind === "term") sub = (t.term.filter((l) => l.text.startsWith("$ ")).at(-1)?.text ?? "").slice(2, 40);
    out.push({ spec: s, label: kind === "session" ? "Session" : kind === "diff" ? "Diff" : kind === "term" ? "Terminal" : partLabel(s), sub });
  }
  if (t.state !== "done") out.push({ spec: `session/${tid}`, label: "Talk to Executor", sub: "last resort", talk: true });
  return out;
}
function firstSpec(tid) {
  const b = G.openOf(tid);
  if (b) return decisionSpec(b);
  return E.tickets[tid] ? `session/${tid}` : null;
}
function openTicket(tid) {
  if (!G.ticket(tid)) return;
  if (S.cur !== "ticket") S.prev = S.cur;
  const spec = firstSpec(tid);
  if (S.tv !== tid || !TV.order.length) { S.tv = tid; TV.order = spec ? [spec] : []; TV.min = []; TV.full = null; TV.focus = spec; }
  else if (spec && G.openOf(tid)) { TV.add(spec); }
  S.cur = "ticket"; S.sideMax = false;
  if (U.mobile) { S.pv = "ticket"; S.ptv = G.openOf(tid) ? spec : null; }
}
function closeTicket() {
  S.cur = S.prev && S.prev !== "ticket" ? S.prev : "dash"; S.tv = null; TV.order = []; TV.min = [];
  if (U.mobile) S.pv = S.cur === "needs" ? "needs" : S.cur === "dash" ? "dash" : "boards";
}
function pick(spec, split) {
  if (U.mobile) { S.ptv = spec; return; }
  if (split) { TV.add(spec); return; }
  TV.order = [spec]; TV.min = []; TV.full = null; TV.focus = spec;
}
// A pane link opens on the board in view; in the Ticket view it splits right; from the Dashboard, on its host board.
function openPart(spec, e) {
  if (!G.partExists(spec)) return;
  const tid = G.ticketOfSpec(spec);
  if (S.cur === "ticket") { if (U.mobile) S.ptv = spec; else TV.add(spec); return; }
  if (S.cur === "dash" || U.mobile) {
    if (tid) { openTicket(tid); pick(spec, !U.mobile); return; }
    S.cur = "central";
  }
  B[S.cur].add(spec);
  if (U.mobile) S.pv = "boards";
}
function goBoard(id) {
  if (id === "ticket" && !S.tv) return;
  if (S.cur === "ticket" && id !== "ticket") { S.tv = null; TV.order = []; }
  S.cur = id; S.sideMax = false;
}

// ---------------------------------------------------------------------------------------------------------------------
// drawing
function drawRail() {
  const open = G.openBlocks().length;
  region($("#rail"), `${S.cur}|${open}|${S.tv}|${Math.floor(E.sim)}`, () => {
    const top = h("div", "rail-top");
    top.append(h("span", "logo", "◆"));
    const item = (id, label, glyph, cnt) => { const b = btn(`ri${S.cur === id ? " on" : ""}`, "", { board: id }); b.append(h("span", "ri-g", glyph), h("span", "ri-l", label)); if (cnt) b.append(h("span", "cnt", String(cnt))); b.title = label; return b; };
    top.append(item("dash", "Dash", "▦"), item("central", "central", "▣"), item("node", "node", "▣"), item("needs", "Needs", "●", open));
    if (S.tv) top.append(item("ticket", S.tv, "◧"));
    top.append(btn("ri plus", "+", { act: "plus" }));
    const bot = h("div", "rail-bot");
    for (const host of ["central", "node"]) { const st = G.hostStats(host); const x = btn("rh", "", { board: host }); x.title = `${HOSTS[host]} · load ${st.load}%`; x.append(h("span", "", host === "central" ? "MM" : "MB"), h("span", "hdot on")); bot.append(x); }
    return [top, bot];
  });
}
function drawTv() {
  const t = G.ticket(S.tv);
  if (!t) return;
  const b = G.decisionOf(t.id);
  region($("#tvbar"), `${t.id}|${t.rev}|${b?.rev}|${Math.floor(E.sim)}|${U.mobile}|${S.ptv}`, () => {
    const back = btn("tv-back", "", { act: U.mobile && S.ptv ? "ptv-back" : "tv-back" });
    back.append(h("span", "", U.mobile && S.ptv ? `‹ ${t.id}` : "‹ Esc"));
    const row = h("div", "tv-h");
    row.append(back, chip(t.id), h("span", "tv-t", t.def.title), h("span", "sp"), stateDot(t), h("span", "fm", `${t.def.host} · ${t.state === "queued" ? `starts ${hhmm(Math.ceil(t.def.start))}` : `${G.elapsed(t)} min`}`));
    return row;
  });
  const list = items(t.id);
  region($("#tvlist"), `${t.id}|${t.rev}|${b?.rev}|${TV.order.join()}|${TV.focus}|${U.mobile}`, () => {
    const out = list.map((it) => {
      const x = it.talk ? btn("li talk", "", { act: "talk", tid: t.id }) : btn(`li${TV.order.includes(it.spec) ? " on" : ""}${TV.focus === it.spec ? " focus" : ""}${it.needs ? " needs" : ""}`, "", { item: it.spec });
      const l = h("span", "li-l"); if (it.needs) l.append(h("span", "dot")); l.append(it.label);
      x.append(l, h("span", "li-s", it.sub));
      x.title = U.mobile ? "" : "Click: show here · ⌘-click: split right";
      return x;
    });
    if (!E.tickets[t.id]) out.push(h("div", "li-note muted", `${t.id} is queued on ${t.def.host}: its Executor starts at ${hhmm(Math.ceil(t.def.start))}.`));
    if (!U.mobile) out.push(h("div", "li-hint", "⌘-click: split right"));
    return out;
  });
  const mob = U.mobile;
  $("#tvlist").hidden = mob && !!S.ptv;
  $("#tvmain").hidden = mob && !S.ptv;
  if (mob && S.ptv) { const one = new Tiles("ticket", ""); one.order = [S.ptv]; one.focus = S.ptv; drawTiles(one, $("#tvws"), null, { single: true }); }
  else if (!mob) drawTiles(TV, $("#tvws"), $("#tvstrip"), { empty: E.tickets[t.id] ? "Pick a part on the left." : "Its session opens here when the Executor starts." });
}
function drawDash() {
  region($("#dash"), `${E.rev}|${U.rev}|${Math.floor(E.sim)}|${U.mobile}`, () => {
    const box = h("div", "dash-in");
    box.append(dashTable());
    const rows = [...box.querySelectorAll(".dt-r")];
    S.sel = Math.min(S.sel, rows.length - 1);
    rows[S.sel]?.classList.add("sel");
    box.append(h("div", "dt-foot muted", "Enter opens the Ticket view · a needs-you row answers in place (1…3) · ↑↓ select"));
    return box;
  });
}
function drawPhone() {
  const v = S.pv;
  $("#dash").hidden = v !== "dash";
  $("#hb").hidden = v !== "boards";
  $("#pneeds").hidden = v !== "needs";
  $("#tv").hidden = v !== "ticket";
  document.body.classList.toggle("pv-main", v === "main");
  region($("#ptop"), `${clockText()}|${v}|${S.tv}`, () => { const n = h("div", "pt-in"); n.append(h("b", "mono", clockText()), h("span", "sp"), btn("pt-k", "⌘K", { act: "cmd" })); return n; });
  phoneNav($("#pnav"), v === "ticket" ? "needs" : v);
  if (v === "dash") drawDash();
  if (v === "needs") region($("#pneeds"), `${E.rev}|${U.rev}`, () => { const [col, open] = phoneNeeds(); for (const b of open) { col.append(h("div", "pn-t", `${b.tid} · ${G.ticket(b.tid).def.title}`), decisionBlock(b, "card"), h("div", "pn-note", `↗ in ${b.tid}'s transcript at ${hhmm(b.at)}. Answering here closes it on every board and in the transcript.`)); } return col; });
  if (v === "boards") {
    const host = S.cur === "node" ? "node" : "central";
    const tl = B[host];
    region($("#pboards"), `${host}|${tl.order.join()}|${tl.focus}`, () => {
      const r = h("div", "pb-row");
      for (const id of ["central", "node"]) r.append(btn(`pbh${id === host ? " on" : ""}`, id, { board: id }));
      r.append(h("span", "sp"));
      for (const s of tl.order) r.append(btn(`pbp${tl.focus === s ? " on" : ""}`, `${G.ticketOfSpec(s) ?? ""} ${s.split("/")[0]}`, { front: s, tiles: host }));
      return r;
    });
    drawTiles(tl, $("#ws"), null, { single: true });
  }
  if (v === "ticket") drawTv();
  if (v === "main") drawMain($("#side"));
}
function render() {
  U.mobile = U.framed || params.get("view") === "phone" || innerWidth < 700;
  const body = document.body;
  body.classList.toggle("mobile", U.mobile);
  body.classList.toggle("framed", U.framed);
  syncNeeds(B.needs);
  if (S.tv && !G.ticket(S.tv)) closeTicket();
  // keep the Ticket view's decision item current: a settled question's card gives way to its newest decision
  if (S.tv) TV.order = TV.order.filter((s) => G.partExists(s));
  $("#fplayer").replaceChildren(player("variant B · rail inbox"));
  $("#fclock").textContent = clockText();
  if (U.mobile) { drawPhone(); return; }
  body.classList.remove("pv-main");
  body.classList.toggle("side-closed", !S.side);
  body.classList.toggle("side-max", S.side && S.sideMax);
  $("#sidetab").hidden = S.side;
  region($("#sidetab"), `${G.openBlocks().length}`, () => { const n = G.openBlocks().length; return [h("span", "logo", "◆"), h("span", "", "Main"), ...(n ? [h("span", "cnt", String(n))] : [])]; });
  drawRail();
  $("#dash").hidden = S.cur !== "dash";
  $("#hb").hidden = !["central", "node", "needs"].includes(S.cur);
  $("#tv").hidden = S.cur !== "ticket";
  $("#pneeds").hidden = true;
  if (S.cur === "dash") drawDash();
  else if (S.cur === "ticket") drawTv();
  else drawTiles(B[S.cur], $("#ws"), $("#minstrip"), { empty: S.cur === "needs" ? "Nothing needs you right now." : "No Ticket runs on this host yet." });
  if (S.side) drawMain($("#side"), { maxed: S.sideMax, closeTitle: "Minimize: hide the sidebar (` m)" });
  const tl = curTiles();
  const focus = S.cur === "ticket" ? [`focus ${S.tv}`, TV.focus?.split("/")[0] ?? ""] : S.cur === "dash" ? ["Dashboard"] : [`focus ${G.ticketOfSpec(tl?.focus ?? "") ?? "—"}`, S.cur];
  const hints = S.cur === "dash" ? ["↑↓ select", "Enter open", "1…3 answer", "⌘K"] : [G.openBlocks().length ? "Alt+1…3 answer" : "", "` f max", "` z min", "` m Main", S.cur === "ticket" ? "Esc back" : "` ←→ focus", "⌘K"].filter(Boolean);
  footHints($("#fl"), focus, tl?.full ? ["▣ pane maximized", "Esc restore", ...hints] : hints);
}

// ---------------------------------------------------------------------------------------------------------------------
variant({
  render, openTicket, openPart,
  keyTicket: () => S.cur === "ticket" ? S.tv : G.ticketOfSpec(curTiles()?.focus ?? ""),
  tiles: (id) => id ? (id === "ticket" && U.mobile ? null : tilesOf(id)) : curTiles(),
  openTalk: (tid) => { openTicket(tid); pick(`session/${tid}`, false); },
  showMain: () => { S.side = true; if (U.mobile) S.pv = "main"; },
  onAct(d, t, e) {
    if (d.board && !d.act) { if (U.mobile) { S.cur = d.board; S.pv = "boards"; } else goBoard(d.board); return true; }
    if (d.item) { pick(d.item, e.metaKey || e.ctrlKey); return true; }
    if (d.pnav) { S.pv = d.pnav; if (d.pnav !== "ticket") S.ptv = null; return true; }
    if (d.front) { B[d.tiles].focus = d.front; return true; }
    switch (d.act) {
      case "tv-back": closeTicket(); return true;
      case "ptv-back": S.ptv = null; return true;
      case "back": if (S.pv === "ticket") S.ptv = null; else S.pv = "needs"; return true;
      case "main-min": S.side = !S.side; S.sideMax = false; return true;
      case "main-max": S.side = true; S.sideMax = !S.sideMax; return true;
      case "plus": import("../shared/ui.js").then((m) => m.toast("A custom board: still an open question (requirements, Open).")); return true;
      default: return false;
    }
  },
  leader(k) {
    if (k === "m") { S.side = !S.side; S.sideMax = false; return true; }
    if (k === "d") { goBoard("dash"); return true; }
    return false;
  },
  escape() {
    if (S.sideMax) { S.sideMax = false; return true; }
    if (S.cur === "ticket") { closeTicket(); return true; }
    return false;
  },
  key(e) {
    if (S.cur !== "dash") return false;
    const rows = [...document.querySelectorAll("#dash .dt-r")];
    if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); S.sel = Math.max(0, Math.min(rows.length - 1, S.sel + (e.key === "ArrowDown" ? 1 : -1))); $("#dash")._key = ""; return true; }
    if (e.key === "Enter" && rows[S.sel]) { openTicket(rows[S.sel].dataset.ticket); return true; }
    return false;
  },
  commands: () => [
    { label: "go to Dashboard", hint: "board", run: () => goBoard("dash") },
    { label: "go to central · Mac mini", hint: "board", run: () => goBoard("central") },
    { label: "go to node · MacBook", hint: "board", run: () => goBoard("node") },
    { label: "go to Needs you", hint: "board", run: () => goBoard("needs") },
    { label: "ask Main…", hint: "focus Main's box", run: () => { S.side = true; setTimeout(() => $("[data-draft=main]")?.focus()); } },
    { label: S.side ? "minimize Main" : "show Main", hint: "` m", run: () => { S.side = !S.side; } },
    { label: "maximize Main", hint: "Main fills the window", run: () => { S.side = true; S.sideMax = true; } },
  ],
  boot() {
    if (params.get("tv")) openTicket(params.get("tv"));
    if (params.get("item")) pick(params.get("item"), false);
    for (const s of (params.get("split") || "").split(",").filter(Boolean)) TV.add(s);
    if (params.get("open")) for (const s of params.get("open").split(",")) openPart(s);
    if (params.get("max")) curTiles()?.toggleMax(params.get("max"));
  },
});
start();
window.proto = { S, B, TV, E, U, G, openTicket, render };
