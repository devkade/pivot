// Variant E, "Command-first": no tabs. ⌘K reaches every board, Ticket, answer and pane; Main is an overlay summoned by
// ` m (or the pill), and while it is closed a pill keeps "n answered for you" in view; a Ticket reads as one dense
// vertical timeline with its decision pinned above it, attachments (diff, terminal) splitting to the right.
// Content and logic: ../shared/engine.js.

import * as G from "../shared/engine.js";
import { U, $, h, btn, chip, params, region, variant, start, drawTiles, Tiles, dashTable, player, clockText, openPalette, stateDot, decisionBlock, settledLine, storyRows, flash } from "../shared/ui.js";
import { drawMain, hostBoards, syncNeeds, phoneNeeds, footHints } from "../shared/frame.js";
const { E, HOSTS, hhmm } = G;

const S = { cur: params.get("board") || "central", prev: "central", tv: null, main: params.get("main") === "1", mainMax: false, seen: 0, sel: 0 };
const B = hostBoards();
const ATT = new Tiles("att", "attachments");
const LABEL = { dash: "Dashboard", central: "central", node: "node", needs: "Needs you" };
const curTiles = () => S.cur === "ticket" ? (ATT.order.length ? ATT : null) : B[S.cur] ?? null;

function openTicket(tid) {
  if (!G.ticket(tid)) return;
  if (S.cur !== "ticket") S.prev = S.cur;
  if (S.tv !== tid) { S.tv = tid; ATT.order = []; ATT.min = []; ATT.full = null; ATT.focus = null; }
  S.cur = "ticket";
  // Summoning or hiding Main never changes the board (R19): opening a Ticket from Main leaves Main as it was.
  setTimeout(() => flash($("#band .blk")));
}
function closeTicket() { S.cur = S.prev && S.prev !== "ticket" ? S.prev : "dash"; S.tv = null; ATT.order = []; }
function goBoard(id) { if (S.cur === "ticket") { S.tv = null; ATT.order = []; } S.cur = id; }
function openPart(spec) {
  if (!G.partExists(spec)) return;
  const tid = G.ticketOfSpec(spec);
  if (S.cur === "ticket" && (!tid || tid === S.tv)) { ATT.add(spec); return; }
  if (tid && (S.cur === "dash" || S.cur === "ticket" || U.mobile)) { openTicket(tid); if (!U.mobile) ATT.add(spec); return; }
  B[S.cur]?.add(spec);
}
function nextNeed() {
  const open = G.openBlocks();
  if (!open.length) return;
  const i = open.findIndex((b) => b.tid === S.tv);
  openTicket(open[(i + 1) % open.length].tid);
}
function toggleMain(on = !S.main) { S.main = on; if (!on) S.mainMax = false; if (on) S.seen = G.selfBlocks().length; }

// ---------------------------------------------------------------------------------------------------------------------
function drawTop() {
  const open = G.openBlocks().length;
  region($("#ecrumb"), `${S.cur}|${S.tv}|${S.prev}`, () => {
    const out = [btn("logo", "◆", { act: "cmd" })];
    const board = S.cur === "ticket" ? S.prev : S.cur;
    out.push(btn("", LABEL[board] ?? board, { act: "cmd-go" }));
    if (S.cur === "ticket") out.push(h("span", "sl", "›"), h("b", "", S.tv));
    return out;
  });
  region($("#ehosts"), `${Math.floor(E.sim)}`, () => ["central", "node"].map((host) => { const st = G.hostStats(host); const x = btn("rh", "", { board: host }); x.title = `${HOSTS[host]} · load ${st.load}%`; x.append(h("span", "", host === "central" ? "MM" : "MB"), h("span", "hdot on")); return x; }));
  const pill = $("#needpill");
  pill.className = `needpill${open ? "" : " none"}`;
  region(pill, String(open), () => [h("span", "dot"), open ? `needs you ${open}` : "nothing needs you"]);
}
function mainPill() {
  const unseen = Math.max(0, G.selfBlocks().length - S.seen);
  const p = btn(`mainpill${unseen ? " self" : ""}`, "", { act: "main-toggle" });
  p.title = "Summon Main (` m)";
  p.append("● Main ` m");
  if (unseen) p.append(" · ", h("span", "n", `${unseen} answered for you`));
  return p;
}
function drawTv() {
  const t = G.ticket(S.tv);
  if (!t) return;
  const b = G.decisionOf(t.id);
  region($("#tvbar"), `${t.id}|${t.rev}|${Math.floor(E.sim)}`, () => {
    const row = h("div", "tv-h");
    const back = btn("tv-back", "‹ Esc", { act: "tv-back" });
    row.append(back, chip(t.id), h("span", "tv-t", t.def.title), h("span", "sp"), stateDot(t), h("span", "fm", `${t.def.host} · ${t.state === "queued" ? `starts ${hhmm(Math.ceil(t.def.start))}` : `${G.elapsed(t)} min`}`));
    return row;
  });
  const band = $("#band");
  const show = b && (b.state === "open" || !b.dismissed);
  band.hidden = !show;
  region(band, `${b?.id}|${b?.rev}|${U.rev}|${U.mobile}`, () => {
    if (!show) return [];
    return b.state === "open" ? [decisionBlock(b, "band")] : [h("div", "band-l", "Decision · settled, undo stays here"), settledLine(b)];
  });
  region($("#story"), `${t.id}|${t.rev}|${U.rev}`, () => E.tickets[t.id] ? storyRows(t, { dense: true }) : h("div", "empty-note", `${t.id} is queued on ${t.def.host}: its Executor starts at ${hhmm(Math.ceil(t.def.start))}.`), { stick: true });
  const att = $("#attcol");
  att.hidden = !ATT.order.length;
  if (ATT.order.length) drawTiles(ATT, $("#attws"), $("#attstrip"), { single: U.mobile, back: U.mobile ? "timeline" : undefined });
}
function drawDash() {
  region($("#dash"), `${E.rev}|${U.rev}|${Math.floor(E.sim)}|${U.mobile}`, () => {
    const box = h("div", "dash-in");
    box.append(dashTable({ dense: true }));
    const rows = [...box.querySelectorAll(".dt-r")];
    S.sel = Math.min(S.sel, rows.length - 1);
    rows[S.sel]?.classList.add("sel");
    box.append(h("div", "dt-foot muted", "Enter opens the Ticket view · a needs-you row answers in place (1…3) · ↑↓ select"));
    return box;
  });
}
function render() {
  U.mobile = U.framed || params.get("view") === "phone" || innerWidth < 700;
  const body = document.body;
  body.classList.toggle("mobile", U.mobile);
  body.classList.toggle("framed", U.framed);
  syncNeeds(B.needs);
  if (S.tv && !G.ticket(S.tv)) closeTicket();
  drawTop();
  $("#fplayer").replaceChildren(player("variant E · command-first"));
  $("#fclock").textContent = clockText();
  const phoneNeedsView = U.mobile && S.cur === "needs";
  $("#dash").hidden = S.cur !== "dash";
  $("#hb").hidden = !["central", "node", "needs"].includes(S.cur) || phoneNeedsView;
  $("#pneeds").hidden = !phoneNeedsView;
  $("#etv").hidden = S.cur !== "ticket";
  if (S.cur === "dash") drawDash();
  else if (S.cur === "ticket") drawTv();
  else if (phoneNeedsView) region($("#pneeds"), `${E.rev}|${U.rev}`, () => { const [col, open] = phoneNeeds(); for (const b of open) col.append(h("div", "pn-t", `${b.tid} · ${G.ticket(b.tid).def.title}`), decisionBlock(b, "card"), h("div", "pn-note", `↗ in ${b.tid}'s transcript at ${hhmm(b.at)}. Answering here closes it on every board and in the transcript.`)); return col; });
  else drawTiles(B[S.cur], $("#ws"), $("#minstrip"), { single: U.mobile, empty: S.cur === "needs" ? "Nothing needs you right now." : "No Ticket runs on this host yet." });
  // Main: an overlay over the board; the board under it does not change
  const side = $("#side");
  side.classList.toggle("on", S.main);
  side.classList.toggle("maxed", S.mainMax);
  if (S.main) drawMain(side, { maxed: S.mainMax, sub: "summoned · ` m or Esc hides it", closeTitle: "Hide Main (` m or Esc)" });
  const unseen = Math.max(0, G.selfBlocks().length - S.seen);
  region($("#fab"), `${unseen}|${G.openBlocks().length}`, () => [h("span", "", "M"), ...(unseen ? [h("span", "cnt", String(unseen))] : [])]);
  $("#fab").hidden = S.main;
  const tl = curTiles();
  const focus = S.cur === "ticket" ? [`focus ${S.tv}`, G.openOf(S.tv) ? (G.openOf(S.tv).type === "review" ? "review" : "question") : "timeline"] : S.cur === "dash" ? ["Dashboard"] : [`focus ${G.ticketOfSpec(tl?.focus ?? "") ?? "—"}`, LABEL[S.cur]];
  const hints = [G.openBlocks().length ? "Alt+1…3 answer" : "", "` f max", "` z min", S.cur === "ticket" ? "Esc back" : "", "⌘K"].filter(Boolean);
  footHints($("#fl"), focus, S.main ? ["Main summoned (` m)", "Esc hides", "the board stays as it was"] : tl?.full ? ["▣ pane maximized", "Esc restore", ...hints] : hints, S.main ? [] : [mainPill()]);
}

variant({
  render, openTicket, openPart,
  keyTicket: () => S.cur === "ticket" ? S.tv : G.ticketOfSpec(curTiles()?.focus ?? ""),
  tiles: (id) => id === "att" ? ATT : id ? B[id] : curTiles(),
  openTalk: (tid) => { openTicket(tid); setTimeout(() => { const s = $("#story"); s.scrollTop = s.scrollHeight; }); },
  showMain: () => toggleMain(true),
  onAct(d) {
    if (d.board && !d.act) { goBoard(d.board); return true; }
    switch (d.act) {
      case "tv-back": closeTicket(); return true;
      case "back": ATT.order = []; return true;
      case "main-toggle": toggleMain(); return true;
      case "main-min": toggleMain(false); return true;
      case "main-max": S.main = true; S.mainMax = !S.mainMax; return true;
      case "next-need": nextNeed(); return true;
      case "cmd-go": openPalette("go to "); return true;
      default: return false;
    }
  },
  leader(k) {
    if (k === "m") { toggleMain(); return true; }
    return false;
  },
  escape() {
    if (S.mainMax) { S.mainMax = false; return true; }
    if (S.main) { toggleMain(false); return true; }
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
    { label: "go to Needs you", hint: `board · ${G.openBlocks().length} open`, run: () => goBoard("needs") },
    { label: "ask Main…", hint: "summon Main, focus its box", run: () => { toggleMain(true); setTimeout(() => $("[data-draft=main]")?.focus(), 240); } },
    { label: S.main ? "hide Main" : "summon Main", hint: "` m", run: () => toggleMain() },
    { label: "next needs you", hint: "open the next Ticket waiting for you", run: nextNeed },
  ],
  boot() {
    if (U.framed || params.get("view") === "phone" || innerWidth < 700) S.cur = params.get("board") || "needs";
    if (params.get("tv")) openTicket(params.get("tv"));
    for (const s of (params.get("att") || "").split(",").filter(Boolean)) ATT.add(s);
    if (params.get("main") === "1") toggleMain(true);
  },
});
start();
window.proto = { S, B, ATT, E, U, G, openTicket, render };
