// Variant F, "Story view": prototype v8's frame (top board tabs, Main in the right sidebar), but a Ticket reads top to
// bottom as one story with its decision pinned above, diff and terminal opening as attachments split to the right;
// the Dashboard is a map of the hosts. Content and logic: ../shared/engine.js.

import * as G from "../shared/engine.js";
import { U, $, h, btn, chip, params, region, variant, start, drawTiles, Tiles, hostMap, player, clockText, openPalette, stateDot, decisionBlock, settledLine, storyRows, flash } from "../shared/ui.js";
import { drawMain, hostBoards, syncNeeds, phoneNav, phoneNeeds, footHints } from "../shared/frame.js";
const { E, HOSTS, hhmm } = G;

const S = { cur: params.get("board") || "central", prev: "central", tv: null, side: params.get("side") !== "0", sideMax: false, pv: params.get("pv") || "needs" };
const B = hostBoards();
const ATT = new Tiles("att", "attachments");
const LABEL = { dash: "Dashboard", central: "central", node: "node", needs: "Needs you" };
const curTiles = () => S.cur === "ticket" ? (ATT.order.length ? ATT : null) : B[S.cur] ?? null;

function openTicket(tid) {
  if (!G.ticket(tid)) return;
  if (S.cur !== "ticket") S.prev = S.cur;
  if (S.tv !== tid) { S.tv = tid; ATT.order = []; ATT.min = []; ATT.full = null; ATT.focus = null; }
  S.cur = "ticket"; S.sideMax = false;
  if (U.mobile) S.pv = "ticket";
  setTimeout(() => flash($("#band .blk")));
}
function closeTicket() {
  S.cur = S.prev && S.prev !== "ticket" ? S.prev : "dash"; S.tv = null; ATT.order = [];
  if (U.mobile) S.pv = S.cur === "dash" ? "dash" : S.cur === "needs" ? "needs" : "boards";
}
function goBoard(id) { if (S.cur === "ticket" && id !== "ticket") { S.tv = null; ATT.order = []; } S.cur = id; S.sideMax = false; }
function openPart(spec) {
  if (!G.partExists(spec)) return;
  const tid = G.ticketOfSpec(spec);
  if (S.cur === "ticket" && (!tid || tid === S.tv)) { ATT.add(spec); return; }
  if (tid && (S.cur === "dash" || S.cur === "ticket" || U.mobile)) { openTicket(tid); ATT.add(spec); return; }
  B[S.cur]?.add(spec);
}

// ---------------------------------------------------------------------------------------------------------------------
function drawTop() {
  const open = G.openBlocks().length;
  region($("#tabs"), `${S.cur}|${S.tv}|${open}`, () => {
    const tab = (id, label, cnt) => { const b = btn(`tab${S.cur === id ? " on" : ""}`, "", { board: id }); b.append(h("span", "", label)); if (cnt) b.append(h("span", "cnt", String(cnt))); return b; };
    const out = [tab("dash", "Dashboard"), tab("central", "central"), tab("node", "node"), tab("needs", "Needs you", open)];
    if (S.tv) { const t = btn(`tab tmp${S.cur === "ticket" ? " on" : ""}`, "", { board: "ticket" }); t.append(h("span", "", S.tv), btn("x", "×", { act: "tv-back" })); out.push(t); }
    out.push(btn("tab plus", "+", { act: "plus" }));
    return out;
  });
  region($("#fhosts"), `${Math.floor(E.sim)}`, () => ["central", "node"].map((host) => { const st = G.hostStats(host); const x = btn("host", "", { board: host }); x.title = `load ${st.load}%`; x.append(h("span", "hdot on"), h("span", "", HOSTS[host])); return x; }));
  const pill = $("#needpill");
  pill.className = `needpill${open ? "" : " none"}`;
  region(pill, String(open), () => [h("span", "dot"), open ? `needs you ${open}` : "nothing needs you"]);
}
function drawTv() {
  const t = G.ticket(S.tv);
  if (!t) return;
  const b = G.decisionOf(t.id);
  region($("#tvbar"), `${t.id}|${t.rev}|${Math.floor(E.sim)}|${U.mobile}`, () => {
    const row = h("div", "tv-h");
    row.append(btn("tv-back", U.mobile ? "‹ Back" : "‹ Esc", { act: "tv-back" }), chip(t.id), h("span", "tv-t", t.def.title), h("span", "sp"), stateDot(t), h("span", "fm", `${t.def.host} · ${t.state === "queued" ? `starts ${hhmm(Math.ceil(t.def.start))}` : `${G.elapsed(t)} min`}`));
    return row;
  });
  const band = $("#band");
  const show = b && (b.state === "open" || !b.dismissed);
  band.hidden = !show;
  region(band, `${b?.id}|${b?.rev}|${U.rev}|${U.mobile}`, () => !show ? [] : b.state === "open" ? [decisionBlock(b, "band")] : [h("div", "band-l", "Decision · settled, undo stays here"), settledLine(b)]);
  region($("#story"), `${t.id}|${t.rev}|${U.rev}`, () => E.tickets[t.id] ? storyRows(t, { dense: false }) : h("div", "empty-note", `${t.id} is queued on ${t.def.host}: its Executor starts at ${hhmm(Math.ceil(t.def.start))}.`), { stick: true });
  const att = $("#attcol");
  att.hidden = !ATT.order.length;
  $(".storycol").hidden = U.mobile && ATT.order.length > 0;
  if (ATT.order.length) drawTiles(ATT, $("#attws"), $("#attstrip"), { single: U.mobile, back: U.mobile ? "story" : undefined });
}
function drawDash() { region($("#dash"), `${E.rev}|${U.rev}|${Math.floor(E.sim)}|${U.mobile}`, () => hostMap()); }
function phoneView() {
  const v = S.pv;
  $("#dash").hidden = v !== "dash";
  $("#hb").hidden = v !== "boards";
  $("#pneeds").hidden = v !== "needs";
  $("#ftv").hidden = v !== "ticket";
  document.body.classList.toggle("pv-main", v === "main");
  region($("#ptop"), `${clockText()}`, () => { const n = h("div", "pt-in"); n.append(h("b", "mono", clockText()), h("span", "sp"), btn("pt-k", "⌘K", { act: "cmd" })); return n; });
  phoneNav($("#pnav"), v === "ticket" ? "needs" : v);
  if (v === "dash") drawDash();
  if (v === "needs") region($("#pneeds"), `${E.rev}|${U.rev}`, () => { const [col, open] = phoneNeeds(); for (const b of open) col.append(h("div", "pn-t", `${b.tid} · ${G.ticket(b.tid).def.title}`), decisionBlock(b, "card"), h("div", "pn-note", `↗ in ${b.tid}'s story at ${hhmm(b.at)}. Answering here closes it on every board and in the story.`)); return col; });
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
  $("#fplayer").replaceChildren(player("variant F · story view"));
  $("#fclock").textContent = clockText();
  if (U.mobile) { phoneView(); return; }
  body.classList.remove("pv-main");
  drawTop();
  body.classList.toggle("side-closed", !S.side);
  body.classList.toggle("side-max", S.side && S.sideMax);
  $("#sidetab").hidden = S.side;
  region($("#sidetab"), `${G.openBlocks().length}`, () => { const n = G.openBlocks().length; return [h("span", "logo", "◆"), h("span", "", "Main"), ...(n ? [h("span", "cnt", String(n))] : [])]; });
  $("#dash").hidden = S.cur !== "dash";
  $("#hb").hidden = !["central", "node", "needs"].includes(S.cur);
  $("#ftv").hidden = S.cur !== "ticket";
  $("#pneeds").hidden = true;
  if (S.cur === "dash") drawDash();
  else if (S.cur === "ticket") drawTv();
  else drawTiles(B[S.cur], $("#ws"), $("#minstrip"), { empty: S.cur === "needs" ? "Nothing needs you right now." : "No Ticket runs on this host yet." });
  if (S.side) drawMain($("#side"), { maxed: S.sideMax, closeTitle: "Minimize: hide the sidebar (` m)" });
  const tl = curTiles();
  const focus = S.cur === "ticket" ? [`focus ${S.tv}`, G.openOf(S.tv) ? (G.openOf(S.tv).type === "review" ? "review" : "question") : "story"] : S.cur === "dash" ? ["Dashboard"] : [`focus ${G.ticketOfSpec(tl?.focus ?? "") ?? "—"}`, LABEL[S.cur]];
  const hints = S.cur === "dash" ? ["click a host for its board", "a ● card answers in place", "⌘K"] : [G.openBlocks().length ? "Alt+1…3 answer" : "", "` f max", "` z min", "` m Main", S.cur === "ticket" ? "Esc back" : "", "⌘K"].filter(Boolean);
  footHints($("#fl"), focus, tl?.full ? ["▣ pane maximized", "Esc restore", ...hints] : hints);
}

variant({
  render, openTicket, openPart,
  keyTicket: () => S.cur === "ticket" ? S.tv : G.ticketOfSpec(curTiles()?.focus ?? ""),
  tiles: (id) => id === "att" ? ATT : id ? B[id] : curTiles(),
  openTalk: (tid) => { openTicket(tid); setTimeout(() => { const s = $("#story"); s.scrollTop = s.scrollHeight; }); },
  showMain: () => { S.side = true; if (U.mobile) S.pv = "main"; },
  onAct(d) {
    if (d.board && !d.act) { if (U.mobile) { S.cur = d.board; S.pv = "boards"; } else goBoard(d.board); return true; }
    if (d.pnav) { S.pv = d.pnav; return true; }
    if (d.front) { B[d.tiles].focus = d.front; return true; }
    switch (d.act) {
      case "tv-back": closeTicket(); return true;
      case "back": ATT.order = []; return true;
      case "main-min": S.side = !S.side; S.sideMax = false; return true;
      case "main-max": S.side = true; S.sideMax = !S.sideMax; return true;
      case "next-need": { const open = G.openBlocks(); if (open.length) { const i = open.findIndex((b) => b.tid === S.tv); openTicket(open[(i + 1) % open.length].tid); } return true; }
      case "plus": import("../shared/ui.js").then((m) => m.toast("A custom board: still an open question (requirements, Open).")); return true;
      default: return false;
    }
  },
  leader(k) { if (k === "m") { S.side = !S.side; S.sideMax = false; return true; } return false; },
  escape() {
    if (S.sideMax) { S.sideMax = false; return true; }
    if (S.cur === "ticket") { closeTicket(); return true; }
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
    for (const s of (params.get("att") || "").split(",").filter(Boolean)) ATT.add(s);
  },
});
start();
window.proto = { S, B, ATT, E, U, G, openTicket, render };
