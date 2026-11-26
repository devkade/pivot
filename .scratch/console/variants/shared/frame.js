// Frame pieces two or more variants share: Main's panel (sidebar in B and F, overlay in E), the Ticket's column (E and
// F), the host and Needs you boards, the phone's bottom navigation and the global footer line.

import * as G from "./engine.js";
import { U, $, h, btn, kbd, region, mainColumn, mainPins, mainComposer, execColumn, talkFoot, Tiles, toast } from "./ui.js";
const { E } = G;

// Main's panel: header with minimize and maximize (R8), the pinned needs-you links, the conversation, the composer.
export function drawMain(el, { maxed = false, sub = "one conversation, every board", closeTitle = "Minimize Main (` m)" } = {}) {
  if (!el._built) {
    el._built = true;
    el.innerHTML = `<header class="ph"></header><div class="pbar"></div><div class="pb"></div><footer class="pf"></footer>`;
    $(".pf", el).append(mainComposer());
  }
  region($(".ph", el), `${maxed}|${U.mobile}|${sub}`, () => {
    const ctl = h("div", "ph-c");
    if (!U.mobile) {
      const mn = btn("wc min", "", { act: "main-min" }); mn.title = closeTitle;
      const mx = btn(`wc max${maxed ? " on" : ""}`, "", { act: "main-max" }); mx.title = maxed ? "Restore (Esc)" : "Maximize: Main fills the window";
      ctl.append(mn, mx);
    }
    const t = h("div", "crumb side-t");
    t.append(h("span", "logo", "◆"), h("span", "ttl", "Main"), h("span", "cr", sub));
    const out = [ctl];
    if (maxed) { const x = btn("maxtag", "", { act: "main-max" }); x.append(h("span", "", "maximized"), h("kbd", "", "Esc")); out.push(x); }
    out.push(t);
    return out;
  });
  const open = G.openBlocks();
  const pins = $(".pbar", el);
  region(pins, open.map((b) => b.id).join(), () => mainPins());
  pins.hidden = !open.length;
  region($(".pb", el), `${E.mainRev}|${U.rev}`, () => mainColumn(), { stick: true });
}

// E and F: a Ticket's column is its session drawn as Main's conversation, its decision pinned above (in #band), what a
// row touched linked under it, and talking to the Executor at the foot with Main's composer (R11).
export function drawStory(tid) {
  const t = E.tickets[tid];
  const def = G.ticket(tid).def;
  region($("#story"), `${tid}|${t?.rev}|${U.rev}`, () => t ? execColumn(t, { pinned: true, atts: true }) : h("div", "empty-note", `${tid} is queued on ${def.host}: its Executor starts at ${G.hhmm(Math.ceil(def.start))}.`), { stick: true });
  const foot = $("#storyfoot");
  const talkable = !!t && t.state !== "done";
  foot.hidden = !talkable;
  foot.classList.toggle("compose", talkable && !!U.direct[tid]);
  region(foot, `${tid}|${talkable}|${U.direct[tid]}`, () => {
    if (!talkable) return [];
    if (U.direct[tid]) return talkFoot(tid);
    const line = h("div", "pline");
    line.append(h("span", "muted foot-note", "The Executor takes its instructions from Main."), h("span", "sp"), btn("fbtn", "talk to Executor", { act: "talk", tid }));
    return line;
  });
}

// Host boards fill themselves: a Ticket's session joins its host's board when its Executor starts (R6).
export function hostBoards() {
  const B = { central: new Tiles("central", "central"), node: new Tiles("node", "node"), needs: new Tiles("needs", "Needs you") };
  G.on("start", (t) => B[t.def.host]?.add(`session/${t.id}`, !B[t.def.host].focus));
  return B;
}
// The Needs you board holds one card per open decision; a card answered anywhere leaves it (R17).
export function syncNeeds(tiles) {
  const open = G.openBlocks();
  for (const s of [...tiles.order]) if (s.startsWith("card/") && E.blocks[s.slice(5)]?.state !== "open") tiles.close(s);
  for (const b of open) if (!tiles.order.includes(`card/${b.id}`)) tiles.add(`card/${b.id}`, !tiles.focus);
}

// The phone's bottom navigation (B and F): Dashboard, the boards, Needs you, Main.
export function phoneNav(el, cur) {
  const n = G.openBlocks().length;
  region(el, `${cur}|${n}`, () => [["dash", "Dash"], ["boards", "Boards"], ["needs", "Needs you"], ["main", "Main"]].map(([id, label]) => {
    const b = btn(`pn${cur === id ? " on" : ""}`, "", { pnav: id });
    b.append(h("span", "pn-i"), h("span", "pn-l", label));
    if (id === "needs" && n) b.append(h("span", "cnt", String(n)));
    return b;
  }));
}
// The phone's Needs you view: every open decision as a card, answerable where it is (R1, R17).
export function phoneNeeds() {
  const open = G.openBlocks();
  const col = h("div", "col pneeds");
  const hd = h("div", "pn-h"); hd.append(h("b", "", "Needs you"), h("span", "sp")); if (open.length) hd.append(h("span", "cnt", String(open.length)));
  col.append(hd);
  if (!open.length) col.append(h("div", "empty-note", "Nothing needs you."));
  return [col, open];
}

export function footHints(el, focus, hints, extra = []) {
  region(el, `${focus.join("|")}|${hints.join("|")}|${U.leader}|${extra.map((n) => n.textContent).join()}`, () => {
    const f = h("span", "ffocus"); f.append(...focus.map((x, i) => h("span", i ? "fl" : "", x)));
    const hs = h("span", "fhints");
    if (U.leader) hs.append(h("span", "leader", "` …"));
    for (const x of hints) hs.append(h("span", "fh", x));
    return [f, hs, ...extra];
  });
}
export { toast, kbd };
