// Pivot console prototype v12. Show-me reports stay inside the session conversation, and on top of that:
//   · Main is a page of its own (sidebar top) and Main's questions come first in the Inbox, in groups;
//   · every Ticket session is drawn by one of two switchable styles — A · Pi coding agent, B · Pivot's own
//     renderer with folded runs — chosen with ?style=pi|pivot and kept in the URL;
//   · a report's produced files open as a Markdown pane (rendered/source) or a sandboxed HTML preview pane,
//     tiled beside the session by the same auto-tiling rule as diff/editor/terminal.
// Views: home (grouped Inbox), sess, search, main. The scenario in data.js drives the fake clock; the player
// strip under the product frame plays it, and ?step=<id> replays every step up to that one.
(function () {
  const D = window.PV12;
  const T = window.Tiling;
  const $ = (s, r = document) => r.querySelector(s);
  const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
  const clone = (x) => JSON.parse(JSON.stringify(x));
  const pad = (n) => String(n).padStart(2, "0");
  const OUT = "&lt;- outside the brief";
  const STATUS = { running: "실행 중", waiting: "기다림", stalled: "멈춤", ended: "끝남" };
  const KIND = { session: "세션", diff: "DIFF", editor: "편집기", terminal: "터미널", md: "문서", html: "미리보기" };
  const STYLES = ["pi", "pivot"];
  const GROUPS = [
    { id: "main", label: "Main 이 묻는 것", note: "여러 Ticket 에 걸친 결정" },
    { id: "question", label: "Ticket 질문", note: "Executor 의 질문 · 되돌린 답" },
    { id: "ready", label: "Ready · 리뷰", note: "승인 또는 고칠 것" },
    { id: "stall", label: "멈춤", note: "진행이 멈춘 Ticket" },
  ];
  const slug = (k) => ({ 질문: "q", Ready: "ready", 결과: "result", 멈춤: "stall", "Main 답 되돌림": "over", 보냄: "sent" })[k] || "x";

  let S;
  let style = (() => { const v = new URLSearchParams(location.search).get("style"); return STYLES.includes(v) ? v : "pi"; })();
  const filesApi = () => window.PV12Files || null;
  const fill = (s) => String(s ?? "").replace(/\{(retry|worst|delays)\}/g, (_, k) => S.vars[k]);
  const tx = (s) => esc(fill(s));
  const inline = (s) => tx(s).replace(/`([^`]+)`/g, "<code>$1</code>");
  function hhmm(m) {
    const d = Math.floor(m / 1440);
    const r = m - d * 1440;
    const s = `${pad(Math.floor(r / 60))}:${pad(r % 60)}`;
    return d === 0 ? s : d === -1 ? `어제 ${s}` : `${-d}일 전 ${s}`;
  }
  const age = (m) => (m < 1 ? "방금" : m < 60 ? `${m}분` : m < 1440 ? `${Math.floor(m / 60)}시간` : `${Math.floor(m / 1440)}일`);

  // ------------------------------------------------------------------ state
  function freshState() {
    const st = {
      step: 0, now: D.T0, tickets: [], main: [], inbox: [], view: { v: "home" }, prevView: { v: "home" },
      layouts: {}, panes: {}, paneSeq: 1, divider: null, scrollTo: null, scrollEnd: false,
      search: { q: "", sel: null, match: 0 }, drafts: {}, vars: clone(D.vars),
      mainDraft: "", prefMain: -1, prefSay: -1, seq: 0, itemSeq: 0, collapsed: {},
      style, open: {}, dock: true, fileList: null,
    };
    for (const p of clone(D.past)) {
      for (const e of p.log) e.id ||= `e${st.seq++}`;
      st.tickets.push(Object.assign(p, { read: p.log.length, touched: p.log.at(-1).at }));
    }
    return st;
  }

  const tk = (id) => S.tickets.find((t) => t.id === id) || null;
  const wsOf = (id) => D.workspaces.find((w) => w.id === id) || null;
  const hostOf = (t) => (t.ws ? wsOf(t.ws).host : "central");
  const findEntry = (tid, eid) => (tid === "main" ? S.main : (tk(tid) || { log: [] }).log).find((e) => e.id === eid) || null;
  const itemsOf = (tid) => S.inbox.filter((i) => i.t === tid);
  const unread = (t) => t.read < t.log.length;
  function workDir(t) { return t.worktree ? `${wsOf(t.ws).repo}/${t.worktree}` : `~/.pivot/agent/tickets/${t.id}`; }
  const isSess = (tid) => S.view.v === "sess" && S.view.t === tid;

  // ------------------------------------------------------------------ actions on data
  function addEntry(t, e) {
    e.id ||= `e${S.seq++}`;
    t.log.push(e);
    t.touched = Math.max(t.touched || 0, e.at);
    if (isSess(t.id)) t.read = t.log.length; // the person is looking at it
  }
  // Main has no Ticket row, but its questions belong in the same Inbox.
  function pushInbox(tid, eid) {
    if (S.inbox.some((i) => i.t === tid && i.e === eid)) return;
    S.inbox.push({ id: `i${S.itemSeq++}`, t: tid, e: eid, since: S.now });
    const t = tk(tid);
    if (t) t.status = "waiting";
  }
  function answer(tid, eid, how) {
    const e = findEntry(tid, eid);
    if (!e || !e.next || e.next.answered) return false;
    const o = how.opt != null ? e.next.options[how.opt] : null;
    e.next.answered = { opt: how.opt ?? null, reply: how.reply ?? null, by: "사람", at: S.now };
    S.inbox = S.inbox.filter((i) => !(i.t === tid && i.e === eid));
    if (o && o.vars) Object.assign(S.vars, o.vars);
    const said = o ? `→ ${o.label}` : how.reply;
    if (tid === "main") { S.main.push({ id: `m${S.seq++}`, k: "you", at: S.now, text: said }); return true; }
    const t = tk(tid);
    addEntry(t, { k: "you", at: S.now, text: said });
    if (o && o.end) { t.status = "ended"; addEntry(t, { k: "sys", at: S.now, text: o.endText || "끝남" }); }
    else if (e.k === "sys" && o && !o.resume) t.status = "stalled";
    else t.status = itemsOf(tid).length ? "waiting" : "running";
    return true;
  }
  // Writing inside a session goes to that Ticket's Executor; it answers the open question if there is one.
  function say(tid, text) {
    const open = itemsOf(tid).map((i) => findEntry(tid, i.e)).filter((e) => e && e.next && !e.next.answered).pop();
    if (open) return answer(tid, open.id, { reply: text });
    addEntry(tk(tid), { k: "you", at: S.now, text });
    return true;
  }
  function behalf(tid, eid, opt, why, at) {
    const t = tk(tid);
    const e = findEntry(tid, eid);
    const o = e.next.options[opt];
    e.next.answered = { opt, by: "Main", why, at };
    S.main.push({ id: `m${S.seq++}`, k: "behalf", t: tid, e: eid, at });
    if (o.end) { t.status = "ended"; addEntry(t, { k: "sys", at, text: o.endText || "끝남" }); }
  }
  function override(mid) {
    const m = S.main.find((x) => x.id === mid);
    const t = m && tk(m.t);
    const e = m && findEntry(m.t, m.e);
    if (!m || !e) return;
    if (t.status === "ended") { flash(`${t.id} 는 이미 끝났습니다. 되돌릴 것이 없습니다`); return; }
    if (m.overridden || !e.next.answered) return;
    const label = e.next.options[e.next.answered.opt].label;
    m.overridden = S.now;
    e.next.overridden = { at: S.now, opt: e.next.answered.opt, why: e.next.answered.why, was: e.next.answered.at };
    e.next.answered = null;
    addEntry(t, { k: "sys", at: S.now, text: `사람이 Main 의 답(“${label}”)을 되돌렸습니다 → Inbox. Executor 는 답을 기다립니다.` });
    pushInbox(t.id, e.id);
    flash(`${t.id}: Main 의 답이 Inbox 로 돌아왔습니다`);
  }

  // ------------------------------------------------------------------ views and panes
  function ensureLayout(tid) {
    if (!S.layouts[tid]) {
      S.layouts[tid] = T.empty();
      T.open(S.layouts[tid], newPane("session", tid));
    }
    return S.layouts[tid];
  }
  function newPane(kind, tid, opts = {}) {
    const L = S.layouts[tid];
    const t = tk(tid);
    const p = { id: `P${S.paneSeq++}`, kind, t: tid, n: ++L.seq };
    if (kind === "diff") p.sel = opts.file || Object.keys(diffOf(t))[0];
    if (kind === "editor") { p.files = [opts.file || (t.files || [])[0] || "README.md"]; p.file = p.files[0]; p.buf = {}; }
    // One md/html pane per Ticket holds a list of files as tabs, like the editor: the active file fills the body.
    if (kind === "md") { p.files = opts.file ? [opts.file] : []; p.file = p.files[0]; p.mode = "rendered"; }
    if (kind === "html") { p.files = opts.file ? [opts.file] : []; p.file = p.files[0]; }
    if (kind === "terminal") p.hist = `${prompt(t)} git status -s\n${(t.files || []).slice(0, 2).map((f) => ` M ${f}`).join("\n")}`;
    S.panes[p.id] = p;
    return p.id;
  }
  function go(v) {
    if (v.v === "main") {
      if (S.view.v !== "main") S.prevView = { v: S.view.v, t: S.view.t };
      S.view = { v: "main", at: v.at || null };
      closeDrawer();
      return;
    }
    if (v.v === "sess") {
      const t = tk(v.t);
      const same = isSess(v.t);
      if (!same) {
        // A session opened before and changed since gets the divider; one never opened is new as a whole.
        S.divider = t.read > 0 && t.read < t.log.length ? { t: t.id, before: t.log[t.read].id, n: t.log.length - t.read } : null;
        S.scrollTo = null;
        S.scrollEnd = false;
        if (!v.to) { if (S.divider) S.scrollTo = S.divider.before; else S.scrollEnd = true; }
      }
      if (v.to) S.scrollTo = v.to;
      t.read = t.log.length;
      ensureLayout(t.id);
    }
    if (v.v === "search") { S.search.q = v.q ?? S.search.q; S.search.sel = v.sel || null; S.search.match = 0; S.searchScroll = true; }
    S.view = { v: v.v, t: v.t };
    closeDrawer();
  }
  // Open (or focus) a pane in a Ticket's workspace. One pane per kind for md/html/editor: a file of that kind that
  // already has a pane becomes a tab in it (or the active tab) instead of a new tile.
  function openPane(tid, kind, opts = {}) {
    const t = tk(tid);
    if (!t) { flash("Main 의 보고에는 세션 패널이 없습니다"); return; }
    if (!isSess(tid)) go({ v: "sess", t: tid });
    const L = ensureLayout(tid);
    const panes = T.paneIds(L).map((id) => S.panes[id]).filter((p) => p.kind === kind);
    const have = panes[0];
    if (have) {
      const l = T.leafOfPane(L, have.id);
      l.active = l.tabs.indexOf(have.id);
      L.focus = l.id;
      if (kind === "editor" && opts.file) { if (!have.files.includes(opts.file)) have.files.push(opts.file); have.file = opts.file; }
      if ((kind === "md" || kind === "html") && opts.file) {
        if (!have.files.includes(opts.file)) have.files.push(opts.file);
        have.file = opts.file;
      }
      if (kind === "diff" && opts.file) have.sel = opts.file;
      return;
    }
    const r = T.open(L, newPane(kind, tid, opts));
    if (r.how === "tab") flash("네 칸이 다 찼습니다: 포커스된 칸의 탭으로 열었습니다");
  }
  function closePane(pid) {
    const p = S.panes[pid];
    if (!p || p.kind === "session") return;
    T.closePane(S.layouts[p.t], pid);
    delete S.panes[pid];
    if (S.fileList && !Object.values(S.panes).some((x) => x.t === S.fileList)) S.fileList = null;
  }
  // A report's file chip: .md → document pane, .html → sandboxed preview pane, anything else → editor.
  function openFile(tid, path) {
    const F = filesApi();
    const t = tk(tid);
    if (!t) { flash("Main 의 보고에는 파일이 붙어 있지 않습니다"); return; }
    const f = F ? F.get(tid, path, S.now) : null;
    if (!f) { flash(`${path} · ${hhmm(S.now)} 에는 이 Ticket 에 아직 없습니다`); return; }
    openPane(tid, /\.md$/i.test(path) ? "md" : /\.html?$/i.test(path) ? "html" : "editor", { file: path });
  }

  // ------------------------------------------------------------------ the scenario
  function runOp(op, input) {
    switch (op.op) {
      case "you-main": S.main.push({ id: `m${S.seq++}`, k: "you", at: S.now, text: input ?? op.text, tickets: op.tickets }); break;
      case "new": { const t = clone(D.fresh[op.id]); for (const e of t.log) e.id ||= `e${S.seq++}`; Object.assign(t, { status: "running", read: 0, touched: t.log.at(-1).at }); S.tickets.push(t); break; }
      case "main": S.main.push(Object.assign(clone(op.m), { id: op.m.id || `m${S.seq++}` })); break;
      case "add": addEntry(tk(op.t), clone(op.e)); break;
      case "inbox": pushInbox(op.t, op.e); break;
      case "behalf": behalf(op.t, op.e, op.opt, op.why, op.at); break;
      case "status": tk(op.t).status = op.s; break;
      case "answer": answer(op.t, op.e, op.opt != null ? { opt: op.opt } : { reply: input ?? op.reply }); break;
      case "say": say(op.t, input ?? op.text); break;
      case "pane": openPane(op.t, op.kind); break;
      case "file": openFile(op.t, op.file); break;
      case "mdmode": {
        const p = Object.values(S.panes).find((x) => x.t === op.t && x.kind === "md");
        if (p) { if (op.file && p.files.includes(op.file)) p.file = op.file; p.mode = op.mode || "source"; }
        break;
      }
    }
  }
  function applyStep(i, input) {
    const st = D.steps[i];
    S.now = st.at;
    // The view comes first: it is where the person is when the step's events arrive (an Executor's report
    // to a session the person is not looking at stays unread).
    if (st.view) go(st.view);
    for (const op of st.ops) runOp(op, input);
    if (st.key === "say:" + (st.view && st.view.t)) S.drafts[st.view.t] = "";
    S.step = i;
  }
  function replay(k) {
    S = freshState();
    mainLen = -1;
    k = Math.max(0, Math.min(D.steps.length - 1, k));
    for (let i = 1; i <= k; i++) applyStep(i);
    render();
    syncUrl();
  }
  // A UI action that is the scenario's next person step plays that step; any other action just happens.
  function act(key, input, fallback) {
    const nx = D.steps[S.step + 1];
    if (nx && nx.person && nx.key === key) {
      applyStep(S.step + 1, input);
      render();
      syncUrl();
      return true;
    }
    if (fallback) fallback();
    render();
    return false;
  }
  function next() {
    if (S.step >= D.steps.length - 1) return;
    applyStep(S.step + 1);
    render();
    syncUrl();
  }
  function syncUrl() {
    try { history.replaceState(null, "", `?step=${D.steps[S.step].id}&style=${S.style}`); } catch { /* file:// */ }
  }
  const ack = (tid) => { const t = tk(tid); if (t && t.status !== "ended") addEntry(t, { k: "exec", at: S.now, text: "알겠습니다. 이어서 합니다." }); };

  // ------------------------------------------------------------------ pictures (the show-me vocabulary)
  function lineHtml(raw, type) {
    const s = fill(raw);
    let cls = "";
    if (type === "code") cls = /^\$ /.test(s) ? "cmd" : /^\s*✓/.test(s) ? "ok" : /^\s*✗/.test(s) ? "bad" : "";
    else if (type === "diff" || type === "calltree") cls = { "+": "add", "-": "del" }[s[0]] || "";
    else { const m = s.match(/^[\s│├└─]*([+~?-])\s/); if (m) cls = { "+": "add", "-": "del", "~": "mod", "?": "hold" }[m[1]]; }
    let h = esc(s);
    if (h.includes(OUT)) { h = h.replace(OUT, `<span class="out">${OUT}</span>`); cls += " outside"; }
    return `<span class="ln ${cls}">${h || " "}</span>`;
  }
  const CAPS = { files: "file-tree diff", calltree: "call-tree diff", code: "명령과 출력", diff: "diff", seq: "sequence diagram", layers: "구조", shot: "스크린샷" };
  function pic(p) {
    const cap = `<figcaption>${esc(CAPS[p.type])}${p.cap ? ` · ${tx(p.cap)}` : ""}</figcaption>`;
    if (["files", "calltree", "code", "diff"].includes(p.type)) return `<figure class="pic pic-${p.type}" data-pic="${p.type}"><pre>${p.lines.map((l) => lineHtml(l, p.type)).join("")}</pre>${cap}</figure>`;
    if (p.type === "seq") return `<figure class="pic pic-seq" data-pic="seq">${seqSvg(p)}${cap}</figure>`;
    if (p.type === "layers") return `<figure class="pic pic-layers" data-pic="layers"><div class="layers">${p.cols.map((c, i) => `${i ? `<span class="arr" aria-hidden="true">→</span>` : ""}<div class="layer"><b>${tx(c.h)}</b>${c.items.map((x) => `<span>${tx(x)}</span>`).join("")}</div>`).join("")}</div>${cap}</figure>`;
    if (p.type === "shot") return `<figure class="pic pic-shot" data-pic="shot"><div class="shot"><div class="shot-bar"><i></i><i></i><i></i><span>${tx(p.file)}</span></div><div class="shot-body">${p.blocks.map(shotBlock).join("")}</div></div>${cap}</figure>`;
    return "";
  }
  function seqSvg(p) {
    const W = 640, n = p.actors.length, col = W / n, X = (i) => Math.round(col * (i + 0.5));
    let y = 62;
    const rows = [];
    for (const m of p.msgs) {
      if (m.note) {
        const x1 = X(Math.min(...m.note)) - col * 0.46, x2 = X(Math.max(...m.note)) + col * 0.46;
        rows.push(`<rect x="${x1}" y="${y - 15}" width="${x2 - x1}" height="24" rx="3" class="sq-note${m.bad ? " bad" : ""}"/><text x="${(x1 + x2) / 2}" y="${y + 1}" text-anchor="middle" class="sq-nt${m.bad ? " bad" : ""}">${esc(m.l)}</text>`);
      } else {
        const x1 = X(m.f), x2 = X(m.t), dir = x2 > x1 ? 1 : -1;
        rows.push(`<line x1="${x1}" y1="${y}" x2="${x2 - dir * 3}" y2="${y}" class="sq-m${m.dash ? " dash" : ""}${m.bad ? " bad" : ""}" marker-end="url(#ah${m.bad ? "b" : ""})"/><text x="${(x1 + x2) / 2}" y="${y - 6}" text-anchor="middle" class="sq-l${m.bad ? " bad" : ""}">${esc(m.l)}</text>`);
      }
      y += 36;
    }
    const h = y - 10;
    const heads = p.actors.map((a, i) => `<line x1="${X(i)}" y1="34" x2="${X(i)}" y2="${h}" class="sq-life"/><rect x="${X(i) - 70}" y="6" width="140" height="28" rx="3" class="sq-a"/><text x="${X(i)}" y="25" text-anchor="middle" class="sq-at">${esc(a)}</text>`).join("");
    const defs = `<defs><marker id="ah" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" fill="#18181b"/></marker><marker id="ahb" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" fill="#d92d32"/></marker></defs>`;
    return `<svg class="seq" viewBox="0 0 ${W} ${h + 6}" role="img" aria-label="sequence diagram: ${esc(p.actors.join(", "))}">${defs}${heads}${rows.join("")}</svg>`;
  }
  function shotBlock(b) {
    if (b.bars) {
      const max = Math.max(...b.bars.rows.map((r) => r[1]));
      const h = 30 + b.bars.rows.length * 22;
      return `<svg viewBox="0 0 300 ${h}" class="sb"><text x="6" y="16" class="st">${esc(b.bars.title)}</text>${b.bars.rows.map((r, i) => `<text x="6" y="${40 + i * 22}" class="sl">${esc(r[0])}</text><rect x="74" y="${28 + i * 22}" width="${Math.round((r[1] / max) * 190)}" height="15" class="bar"/><text x="${80 + Math.round((r[1] / max) * 190)}" y="${40 + i * 22}" class="sl">${r[1]}</text>`).join("")}</svg>`;
    }
    if (b.dots) {
      const P = b.dots.pts;
      return `<svg viewBox="0 0 300 190" class="sb"><text x="6" y="16" class="st">${esc(b.dots.title)}</text><line x1="30" y1="170" x2="290" y2="170" class="ax"/><line x1="30" y1="30" x2="30" y2="170" class="ax"/>${P.map((q) => `<circle cx="${30 + q[1] * 7}" cy="${170 - q[2] * 5.5}" r="${q[3] ? 6 : 4}" class="${q[3] ? "dot hi" : "dot"}"/><text x="${38 + q[1] * 7}" y="${174 - q[2] * 5.5}" class="sl${q[3] ? " hi" : ""}">${esc(q[0])}</text>`).join("")}</svg>`;
    }
    if (b.doc) {
      const lines = [];
      let y = 44;
      for (let p = 0; p < b.doc.paras; p++) { for (let l = 0; l < 4; l++) { lines.push(`<rect x="12" y="${y}" width="${l === 3 ? 150 + ((p * 37) % 90) : 272}" height="5" class="txt"/>`); y += 9; } y += 8; }
      return `<svg viewBox="0 0 300 ${y + 4}" class="sb"><text x="12" y="24" class="st">${esc(b.doc.title)}</text>${lines.join("")}</svg>`;
    }
    if (b.flow) {
      const n = b.flow.boxes.length, w = 300 / n;
      return `<svg viewBox="0 0 300 54" class="sb">${b.flow.boxes.map((x, i) => `<rect x="${i * w + 4}" y="14" width="${w - 12}" height="26" rx="3" class="fbox"/><text x="${i * w + w / 2 - 2}" y="31" text-anchor="middle" class="sl">${esc(x)}</text>${i < n - 1 ? `<text x="${(i + 1) * w - 4}" y="31" text-anchor="middle" class="sl">›</text>` : ""}`).join("")}</svg>`;
    }
    return "";
  }

  // ------------------------------------------------------------------ reports, options and entries
  const behalfLineOf = (tid, eid) => S.main.find((m) => m.k === "behalf" && m.t === tid && m.e === eid) || null;
  function optionsHtml(tid, e, ctx = {}) {
    const n = e.next;
    const ans = n.answered;
    const ro = ctx.ro || (tid !== "main" && tk(tid).status === "ended" && !ans);
    const opts = n.options.map((o, j) => {
      const chosen = ans && ans.opt === j;
      const who = chosen ? `<span class="who-chose">${ans.by === "Main" ? `Main 이 대신 고름 · ${hhmm(ans.at)}` : `사람이 고름 · ${hhmm(ans.at)}`}</span>` : "";
      const actAttr = o.reply ? `data-act="reply" data-t="${tid}"` : `data-act="answer" data-answer="${tid}:${e.id}:${j}"`;
      return `<div class="opt${chosen ? " chosen" : ""}${ans && !chosen ? " dim" : ""}" data-opt="${j}">
        <button class="opt-b" type="button" ${actAttr}${ans || ro ? " disabled" : ""}>${o.rec ? `<span class="rec">권장</span>` : ""}${tx(o.label)}</button>
        <span class="ores">→ ${tx(o.result)}</span>${who}${o.preview ? `<div class="pv" data-pv>${pic(o.preview)}</div>` : ""}</div>`;
    }).join("");
    let after = "";
    if (ans && ans.reply) after = `<p class="replied">답장 · ${hhmm(ans.at)} · “${tx(ans.reply)}”</p>`;
    if (ans && ans.by === "Main") {
      const m = behalfLineOf(tid, e.id);
      after = `<p class="why">Main 의 이유: ${tx(ans.why)}.${m && !ctx.ro && tk(tid).status !== "ended" ? ` <button class="link" data-act="override" data-m="${m.id}">Override</button>` : ""}</p>`;
    }
    if (n.overridden && !ans) after = `<p class="why">Main 이 ${hhmm(n.overridden.was)} 에 “${tx(n.options[n.overridden.opt].label)}” 로 답했고, ${hhmm(n.overridden.at)} 에 되돌리셨습니다. 다시 골라 주세요.</p>`;
    return `<div class="opts">${opts}</div>${after}`;
  }
  function kindOf(e) {
    if (e.k === "report") return e.kind;
    if (e.k === "sys") return "멈춤";
    return e.next && e.next.overridden ? "Main 답 되돌림" : "질문";
  }
  function part(name, label, body, extra = "") {
    if (!body) return "";
    return `<section class="part" data-part="${name}"><h4>${label}</h4>${body.text ? `<p>${tx(body.text)}</p>` : ""}${body.pic ? pic(body.pic) : ""}${(body.pics || []).map(pic).join("")}${extra}</section>`;
  }
  // A report always ends the same way; ctx.ro (search preview) hides the actions that would change state.
  function reportHtml(tid, e, ctx = {}) {
    const diffBtn = e.changed && e.changed.diffButton && !ctx.ro && tid !== "main"
      ? `<button class="btn small" data-act="pane" data-kind="diff" data-t="${tid}" data-e="${e.id}">diff 열기 →</button> <span class="mute">옆에 열립니다</span>` : "";
    const chips = !ctx.ro && tid !== "main" && e.open && e.open.length
      ? `<span class="opens"><span class="mute">파일</span>${e.open.map((p) => H.fileChip(tid, p)).join("")}</span>` : "";
    const verified = e.verified ? part("verified", "확인한 명령", { pic: { type: "code", lines: e.verified.flatMap((v) => [`$ ${v.cmd}`, ...fill(v.out).split("\n")]) } }) : "";
    return `<article class="rep${ctx.main ? " in-main" : ""}${ctx.hit === e.id ? " hit" : ""}" data-entry="${e.id}" data-kind="${esc(e.kind)}">
      <header class="rep-h"><b>${esc(e.by)}</b><span class="tag k-${slug(e.kind)}">${esc(e.kind)}</span><span class="t">${hhmm(e.at)}</span><span class="mute">show-me 보고</span></header>
      <p class="lead">${tx(e.lead)}</p>
      ${part("how", "① 어떻게 했나", e.how)}${part("changed", "② 바뀐 것", e.changed, `${chips}${diffBtn}`)}${part("diagram", "③ 구조 그림", e.diagram)}${verified}
      <section class="part" data-part="next"><h4>④ 다음 선택 · 고르면 어떻게 되나</h4><p>${tx(e.next.text)}</p>${optionsHtml(tid, e, ctx)}</section>
      <p class="divg" data-divergence>Divergence: ${tx(e.divergence)}</p></article>`;
  }

  // The helper object a session style renders against. Anything the style puts on screen goes through here,
  // so placeholders and the file chips behave the same in both styles.
  const H = {
    esc, tx, inline, hhmm,
    mdBlock: (s) => { const F = filesApi(); return F ? F.md(fill(s)) : `<p>${tx(s)}</p>`; },
    fileChip: (tid, path, label) => `<button class="fchip" type="button" data-act="openfile" data-t="${esc(tid)}" data-file="${esc(path)}" title="${esc(path)}">${esc(label || String(path).split("/").pop())}</button>`,
    isOpen: (key, dflt) => (key in S.open ? !!S.open[key] : !!dflt),
    reportHtml, optionsHtml, workDir,
    branch: (t) => t.branch || "",
    status: (t) => t.status,
  };

  const styleMod = (name = S.style) => (window.SessionStyles || {})[name] || null;
  const styleLabel = (name) => { const m = styleMod(name); return m && m.label ? m.label : name; };
  function convHtml(t, ctx = {}) {
    const m = styleMod();
    const rows = [];
    let day = null;
    for (const e of t.log) {
      const d = Math.floor(e.at / 1440);
      if (d !== day) { rows.push(`<div class="day"><span>${d === 0 ? "오늘" : d === -1 ? "어제" : `${-d}일 전`}</span></div>`); day = d; }
      if (ctx.divider && ctx.divider.before === e.id) rows.push(`<div class="unread-div" data-divider><span>여기부터 안 읽음 · ${ctx.divider.n}개</span></div>`);
      rows.push(m ? m.entry(t, e, ctx, H) : "");
    }
    const body = m ? rows.join("") : `<p class="mute pad">세션 스타일 모듈이 없습니다: session-${esc(S.style)}.js</p>`;
    return `<div class="conv style-${esc(S.style)}" data-style="${esc(S.style)}" data-scroll="conv-${t.id}${ctx.ro ? "-ro" : ""}"><div class="conv-in">${body}</div></div>`;
  }
  // The style's own status line, drawn under the conversation and above the composer.
  function styleFoot(t) {
    const m = styleMod();
    if (!m || !m.footer) return "";
    return `<div class="conv-foot">${m.footer(t, H)}</div>`;
  }

  // ------------------------------------------------------------------ pane content (diff, editor, terminal, md, html)
  function genCode(path, t) {
    if (D.code[path]) return fill(D.code[path].join("\n"));
    const base = path.split("/").pop().replace(/\.[a-z]+$/, "");
    if (/\.md$/.test(path)) return [`# ${base}`, "", `Written by ${t.id} (${t.title}).`, "", "- first point", "- second point"].join("\n");
    if (/\.html$/.test(path)) return ["<!doctype html>", `<title>${base}</title>`, "<!-- inline SVG, no CDN -->", "<svg viewBox=\"0 0 960 180\">…</svg>"].join("\n");
    return [`// ${path} · ${t.id}`, "", "// fake content for the prototype"].join("\n");
  }
  function fileText(t, path) {
    const F = filesApi();
    const f = F && F.get(t.id, path, S.now);
    return f ? f.text : genCode(path, t);
  }
  function diffOf(t) {
    if (D.diffs[t.id]) return D.diffs[t.id];
    const out = {};
    for (const f of t.files || []) out[f] = { add: genCode(f, t).split("\n").length, del: 0, hunks: [{ head: "@@ -0,0 +1 @@", lines: genCode(f, t).split("\n").map((l) => ["+", l]) }] };
    return out;
  }
  const prompt = (t) => `${workDir(t)}${t.branch ? ` (${t.branch})` : ""} $`;
  function shell(t, cmd) {
    const c = cmd.trim();
    if (!c) return "";
    if (c === "pwd") return workDir(t);
    if (c === "git status" || c === "git status -s") return (t.files || []).map((f) => ` M ${f}`).join("\n");
    if (c === "git diff --stat") return Object.entries(diffOf(t)).map(([f, x]) => ` ${f} | ${x.add + x.del}`).join("\n");
    if (/^npm (run )?test/.test(c)) return fill("✓ retries a 503 part with backoff ({worst})\n✓ gives up after {retry} retries and names the part\n3 passed");
    return `zsh: ${c.split(" ")[0]}: 이 시안의 셸은 pwd, git status, git diff --stat, npm test 만 압니다`;
  }
  function listFiles(t) {
    const F = filesApi();
    const out = [];
    const add = (p) => { if (p && !out.includes(p)) out.push(p); };
    if (F) for (const p of F.list(t.id, S.now)) add(p);
    for (const p of t.files || []) add(p);
    return out;
  }
  // The "파일" list in the session header: every file this Ticket has by now, opening by its extension.
  function fileListHtml(t) {
    const files = listFiles(t);
    const body = files.length
      ? files.map((f) => H.fileChip(t.id, f)).join("")
      : `<span class="mute">아직 남긴 파일이 없습니다</span>`;
    return `<div class="filelist" data-filelist="${t.id}"><span class="cap">작업 폴더의 파일</span>${body}<span class="mute">.md 는 문서, .html 은 미리보기, 나머지는 편집기로 열립니다</span></div>`;
  }
  function paneHtml(p, solo) {
    const t = tk(p.t);
    let body = "", foot = "";
    const F = filesApi();
    if (p.kind === "session") {
      const ended = t.status === "ended";
      const div = S.divider && S.divider.t === t.id ? S.divider : null;
      body = convHtml(t, { divider: div }) + styleFoot(t) + (ended
        ? `<div class="composer ended">끝난 Ticket · 읽기 전용. 이어서 하려면 Main 에게 새 일로 말해 주세요.</div>`
        : `<form class="composer" data-form="say" data-t="${t.id}"><div class="cbox"><input data-k="say-${t.id}" data-composer="${t.id}" value="${esc(S.drafts[t.id] || "")}" placeholder="${t.id} Executor 에게 쓰기 (더 물어보기, 요구 더하기, 답장)…" autocomplete="off"><button class="btn" type="submit">보내기</button></div>
          <p class="route">여기서 쓰면 <b>${t.id} 의 Executor</b> 에게 갑니다. 여러 Ticket 에 걸친 일은 오른쪽 Main 에게. <a href="../#q-route" target="_blank">열린 질문</a></p></form>`);
    }
    if (p.kind === "diff") {
      const d = diffOf(t);
      const files = Object.entries(d);
      const sel = d[p.sel] ? p.sel : files.length ? files[0][0] : null;
      const tot = files.reduce((a, [, x]) => [a[0] + x.add, a[1] + x.del], [0, 0]);
      body = sel ? `<div class="diff"><div class="dfiles">${files.map(([f, x]) => `<button class="${f === sel ? "on" : ""}" data-act="dsel" data-pane="${p.id}" data-file="${esc(f)}" title="${esc(f)}"><span class="nm">${esc(f.split("/").pop())}</span><span class="n">+${x.add} −${x.del}</span></button>`).join("")}</div>
        <div class="hunks">${d[sel].hunks.map((h) => `<div class="hh"><span>${esc(h.head)}</span><button class="chip" data-act="file" data-t="${t.id}" data-file="${esc(sel)}">편집기에서 열기</button></div>${h.lines.map(([s, l]) => `<pre class="${s === "+" ? "add" : s === "-" ? "del" : ""}">${s} ${tx(l)}</pre>`).join("")}`).join("")}</div></div>` : `<p class="mute pad">바뀐 파일이 없습니다.</p>`;
      foot = `<span>${files.length} 파일 +${tot[0]} −${tot[1]}</span><span>${t.worktree ? `${t.worktree} vs main` : "작업 폴더"}</span>`;
    }
    if (p.kind === "editor") {
      const txt = p.buf[p.file] ?? fileText(t, p.file);
      const ro = t.status === "ended";
      body = `<div class="edwrap"><div class="ed-tabs">${p.files.map((f) => `<button class="${f === p.file ? "on" : ""}" data-act="etab" data-pane="${p.id}" data-file="${esc(f)}">${esc(f.split("/").pop())}</button>`).join("")}</div>
        <div class="ed"><div class="ln">${txt.split("\n").map((_, i) => i + 1).join("\n")}</div><textarea data-ed="${p.id}" data-k="ed-${p.id}" spellcheck="false"${ro ? " readonly" : ""} aria-label="${esc(p.file)}">${esc(txt)}</textarea></div></div>`;
      foot = `<span>${esc(p.file)}</span><span>${ro ? "읽기 전용 · 끝난 Ticket" : `저장하면 ${esc(t.worktree || "작업 폴더")} 에`}</span>`;
    }
    if (p.kind === "terminal") {
      body = `<div class="term"><pre data-scroll="term-${p.id}">${esc(p.hist)}</pre><label><span>${esc(prompt(t))}</span><input data-term="${p.id}" data-k="term-${p.id}" aria-label="터미널 입력" autocomplete="off" spellcheck="false"></label></div>`;
      foot = `<span>zsh</span><span>cwd ${esc(t.worktree || workDir(t))}</span>`;
    }
    let ftabs = "";
    if (p.kind === "md" || p.kind === "html") {
      if (!p.files.includes(p.file)) p.file = p.files[0];
      const f = p.file && F ? F.get(t.id, p.file, S.now) : null;
      if (!p.file) {
        body = `<p class="mute pad">아직 연 파일이 없습니다. 보고의 파일 칩을 누르면 여기에 탭으로 붙습니다.</p>`;
      } else if (!f) {
        body = `<p class="mute pad">${esc(p.file)} 은(는) ${hhmm(S.now)} 에 이 Ticket 에 아직 없습니다.</p>`;
        foot = `<span>${esc(p.file)}</span><span>없음</span>`;
      } else if (p.kind === "md") {
        body = `<div class="mdwrap">${F.mdView(f.text, p.mode)}</div>`;
        foot = `<span>${esc(p.file)}</span><span>${hhmm(f.from)} 판</span><span>작업 폴더의 파일</span>`;
      } else {
        body = F.htmlView(f.text, p.file);
        foot = `<span>${esc(p.file)}</span><span>sandbox · 스크립트 없음</span>`;
      }
      ftabs = `<div class="ftabs" role="tablist">${p.files.map((f2) => `<button role="tab" class="${f2 === p.file ? "on" : ""}" aria-selected="${f2 === p.file}" data-act="ftab" data-pane="${p.id}" data-file="${esc(f2)}" title="${esc(f2)}">${esc(f2.split("/").pop())}</button>`).join("")}</div>`;
    }
    const mdTog = p.kind === "md" ? `<span class="seg" role="group" aria-label="문서 보기"><button data-act="mdmode" data-pane="${p.id}" data-mode="rendered" aria-pressed="${p.mode !== "source"}">렌더</button><button data-act="mdmode" data-pane="${p.id}" data-mode="source" aria-pressed="${p.mode === "source"}">원본</button></span>` : "";
    const head = solo && p.kind === "session" ? "" : `<div class="pane-h"><span class="num">${p.n}</span><span class="kind">${KIND[p.kind]}</span><span class="bind">${t.id} · ${esc(p.file || t.worktree || workDir(t))}</span>${mdTog}<button class="pb" data-act="close" data-pane="${p.id}" title="닫기" aria-label="닫기">×</button></div>`;
    return `<section class="pane" data-pane="${p.id}" data-kind="${p.kind}">${head}${ftabs}<div class="pane-b">${body}</div>${foot ? `<div class="pane-f">${foot}</div>` : ""}</section>`;
  }
  function nodeHtml(node, L, solo) {
    if (node.t === "leaf") {
      const tabs = node.tabs.length > 1 ? `<div class="tabs">${node.tabs.map((pid, i) => `<button class="${i === node.active ? "on" : ""}" data-act="tab" data-leaf="${node.id}" data-i="${i}">${S.panes[pid].n} ${KIND[S.panes[pid].kind]}</button>`).join("")}</div>` : "";
      return `<div class="slot${L.focus === node.id && !solo ? " focus" : ""}${solo ? " solo" : ""}" data-leaf="${node.id}">${tabs}${paneHtml(S.panes[node.tabs[node.active]], solo)}</div>`;
    }
    return `<div class="split ${node.dir}" data-split="${node.id}"><div class="cell" style="flex:${node.ratio} 1 0px">${nodeHtml(node.a, L)}</div><div class="gut" data-gut="${node.id}" title="끌어서 너비 조절"></div><div class="cell" style="flex:${1 - node.ratio} 1 0px">${nodeHtml(node.b, L)}</div></div>`;
  }

  // ------------------------------------------------------------------ render: sidebar
  function patch(el, html) {
    const a = document.activeElement;
    let key = null, s = 0, e = 0;
    if (a && el.contains(a) && a.dataset && a.dataset.k) { key = a.dataset.k; s = a.selectionStart; e = a.selectionEnd; }
    const scrolls = [...el.querySelectorAll("[data-scroll]")].map((n) => [n.dataset.scroll, n.scrollTop]);
    el.innerHTML = html;
    for (const [k, top] of scrolls) { const n = el.querySelector(`[data-scroll="${k}"]`); if (n) n.scrollTop = top; }
    if (key) { const n = el.querySelector(`[data-k="${key}"]`); if (n) { n.focus(); try { n.setSelectionRange(s, e); } catch { /* not a text field */ } } }
  }
  function dot(t) { return `<span class="dot s-${t.status}" title="${STATUS[t.status]}"></span>`; }
  function sessRow(t, recent) {
    const on = isSess(t.id) ? " on" : "";
    const u = unread(t) && !isSess(t.id);
    return `<button class="srow${recent ? " recent" : ""}${on}${u ? " unread" : ""}" data-act="open" data-t="${t.id}" data-status="${t.status}" data-unread="${u ? 1 : 0}">${dot(t)}<span class="id">${t.id}</span><span class="tt">${esc(t.title)}</span>${itemsOf(t.id).length ? `<span class="ring" title="Inbox 에 있음"></span>` : ""}${u ? `<span class="ud" title="안 읽은 것이 있음"></span>` : ""}<span class="age">${age(S.now - t.touched)}</span></button>`;
  }
  function groupOf(i) {
    if (i.t === "main") return "main";
    const e = findEntry(i.t, i.e);
    const k = e ? kindOf(e) : "질문";
    if (k === "멈춤") return "stall";
    if (k === "Ready" || k === "결과") return "ready";
    return "question";
  }
  function inboxGroups() {
    const items = S.inbox.slice().sort((a, b) => a.since - b.since);
    return GROUPS.map((g) => ({ id: g.id, label: g.label, note: g.note, items: items.filter((i) => groupOf(i) === g.id) })).filter((g) => g.items.length);
  }
  function ibRow(i) {
    if (i.t === "main") {
      const e = findEntry("main", i.e);
      return `<button class="ib main" data-act="openmain" data-t="main" data-e="${i.e}"><span class="top"><span class="ring"></span>Main<span class="kd">질문</span><span class="ws">${hhmm(e.at)}</span></span><span class="ask">${tx(e.next.text)}</span></button>`;
    }
    const t = tk(i.t);
    const e = findEntry(i.t, i.e);
    return `<button class="ib" data-act="open" data-t="${i.t}" data-e="${i.e}"><span class="top"><span class="ring"></span>${i.t}<span class="kd">${esc(kindOf(e))}</span><span class="ws">${t.ws ? esc(wsOf(t.ws).name) : "Recents"}</span></span><span class="ask">${tx(e.next.text)}</span></button>`;
  }
  function renderSidebar() {
    const sorted = (list) => list.slice().sort((a, b) => b.touched - a.touched);
    const groups = inboxGroups();
    const ib = groups.length
      ? groups.map((g) => `<div class="ibgrp" data-group="${g.id}"><h4>${esc(g.label)}</h4>${g.items.map(ibRow).join("")}</div>`).join("")
      : `<p class="ib-empty">결정할 것이 없습니다</p>`;
    const mq = S.inbox.filter((i) => i.t === "main").length;
    const folders = D.workspaces.map((w) => {
      const open = !S.collapsed[w.id];
      const list = sorted(S.tickets.filter((t) => t.ws === w.id));
      return `<div class="folder" data-ws="${w.id}"><div class="fold"><button class="caret" data-act="fold" data-ws="${w.id}" aria-expanded="${open}" aria-label="${esc(w.name)} 펼치기">${open ? "▾" : "▸"}</button>
        <span class="fname"><span class="ficon"></span>${esc(w.name)}</span><span class="host" title="호스트 ${w.host} · 응답함"><i class="live"></i>${w.host}</span></div>
        ${open ? list.map((t) => sessRow(t)).join("") || `<p class="no-sess">세션 없음</p>` : ""}</div>`;
    }).join("");
    const recents = sorted(S.tickets.filter((t) => !t.ws)).map((t) => sessRow(t, true)).join("");
    patch($("#sb"), `
      <div class="sb-main"><button class="mainrow${S.view.v === "main" ? " on" : ""}" data-act="mainpage" aria-pressed="${S.view.v === "main"}"><span class="mi">Main</span><span class="ml">전체 대화 · 모든 Ticket</span><span class="badge${mq ? "" : " zero"}" data-count="mainq" title="Main 이 묻는 것">${mq}</span></button></div>
      <button class="btn sb-new" data-act="tomain">+ 새 일은 Main 에게 <kbd>Alt+M</kbd></button>
      <button class="btn sb-search" data-act="search">세션 검색 <kbd>⌘K</kbd></button>
      <div class="sb-scroll" data-scroll="sb">
        <section><div class="grp-h"><button class="cap${S.view.v === "home" ? " on" : ""}" data-act="home">Inbox <span class="badge${S.inbox.length ? "" : " zero"}" data-count="inbox">${S.inbox.length}</span></button><span class="mono">모든 작업공간</span></div><div id="sb-inbox">${ib}</div></section>
        <section><div class="grp-h"><span class="cap">작업공간</span><span class="mono">저장소 · 호스트</span></div>${folders}</section>
        <section><div class="grp-h"><span class="cap">Recents</span><span class="mono">작업공간 없음 · central</span></div><div id="sb-recents">${recents}</div></section>
      </div>
      <div class="legend"><span><i class="dot s-running"></i>실행 중</span><span><i class="dot s-waiting"></i>기다림</span><span><i class="dot s-stalled"></i>멈춤</span><span><i class="dot s-ended"></i>끝남</span><span><i class="ud"></i>안 읽음</span><span><i class="ring"></i>Inbox</span></div>`);
  }

  // ------------------------------------------------------------------ render: Inbox
  function card(i) {
    const e = findEntry(i.t, i.e);
    // A Main card is always a question into the Inbox: the report's own kind (e.g. 보냄) is what it answered.
    const kind = i.t === "main" ? "질문" : kindOf(e);
    if (i.t === "main") {
      return `<article class="card card-main" data-item="${i.id}" data-t="main" data-e="${i.e}" title="누르면 Main 화면이 이 보고 위치에서 열립니다">
        <div class="card-h"><span class="tag k-${slug(kind)}" data-kind="${esc(kind)}">${esc(kind)}</span><span class="tid">Main</span><span class="ttl">여러 Ticket 에 걸친 결정</span><span class="meta">Main · ${hhmm(e.at)} · 기다림 ${age(S.now - i.since)}</span></div>
        <p class="lead">${tx(e.lead)}</p>
        <div class="cap">결정할 것</div><p class="asked">${tx(e.next.text)}</p>
        ${optionsHtml("main", e)}
        <div class="acts"><button class="link" data-act="openmain" data-e="${i.e}">Main 화면에서 전체 보고 보기 →</button><span class="mute">Main 이 묻는 것</span></div></article>`;
    }
    const t = tk(i.t);
    const w = t.ws ? wsOf(t.ws) : null;
    const lead = e.k === "report" ? e.lead : e.k === "sys" ? e.text : `${e.by || "Executor"} 가 물었고 Main 이 대신 답했던 질문입니다.`;
    return `<article class="card" data-item="${i.id}" data-t="${i.t}" data-e="${i.e}" title="누르면 ${i.t} 세션의 이 보고로">
      <div class="card-h"><span class="tag k-${slug(kind)}" data-kind="${esc(kind)}">${esc(kind)}</span><span class="tid">${i.t}</span><span class="ttl">${esc(t.title)}</span><span class="meta">${w ? esc(w.name) : "Recents"} · ${hostOf(t)} · ${hhmm(e.at)} · 기다림 ${age(S.now - i.since)}</span></div>
      <p class="lead">${tx(lead)}</p>
      <div class="cap">결정할 것</div><p class="asked">${tx(e.next.text)}</p>
      ${optionsHtml(i.t, e)}
      <div class="acts"><button class="link" data-act="open" data-t="${i.t}" data-e="${i.e}">세션에서 전체 보고 보기 →</button><span class="mute">세션 안 보고의 발췌</span></div></article>`;
  }
  function renderHome() {
    const groups = inboxGroups();
    patch($("#view"), `<div class="home" data-scroll="home" data-view="home">
      <div class="home-h"><h1>Inbox (<span data-count="home">${S.inbox.length}</span>)</h1><span class="mute">Main 이 묻는 것이 맨 위, 그다음 Ticket 질문 · Ready · 멈춤. 세션 안 보고에서 결정할 부분만 뽑은 것 · 누르면 그 세션이 그 보고 위치에서 열립니다</span></div>
      ${groups.map((g) => `<section class="grp" data-group="${g.id}"><h2 class="gh">${esc(g.label)}<span class="gn">${g.items.length}</span><span class="gnote">${esc(g.note)}</span></h2>${g.items.map(card).join("")}</section>`).join("") || `<div class="empty">지금 사람이 결정할 것은 없습니다.<br>보고는 각 세션 안에 쌓이고, 결정이 필요한 것만 여기로 옵니다. Main 이 묻는 것도 이 맨 위에 옵니다.</div>`}</div>`);
  }

  // ------------------------------------------------------------------ render: one Ticket's session
  function renderSess() {
    const t = tk(S.view.t);
    const w = t.ws ? wsOf(t.ws) : null;
    const L = ensureLayout(t.id);
    const solo = T.leaves(L.root).length === 1;
    const st = `<span class="tag s-${t.status}">${STATUS[t.status]}</span>`;
    const tools = ["diff", "editor", "terminal"].filter((k) => k !== "editor" || (t.files || []).length).map((k) => `<button class="btn small ghost" data-act="pane" data-kind="${k}" data-t="${t.id}">${KIND[k] === "DIFF" ? "diff" : KIND[k]}</button>`).join("");
    const seg = `<span class="seg" role="group" aria-label="세션 표시 방식">${STYLES.map((k) => `<button data-act="style" data-style="${k}" aria-pressed="${S.style === k}">${esc(styleLabel(k))}</button>`).join("")}</span>`;
    patch($("#view"), `<div class="sv" data-view="sess" data-t="${t.id}">
      <div class="sv-bar"><b class="tid">${t.id}</b><span class="ttl">${esc(t.title)}</span>${st}<span class="k">${w ? esc(w.name) : "Recents · 작업공간 없음"}</span><span class="host"><i class="live"></i>${hostOf(t)}</span>${t.branch ? `<span class="br">${esc(t.branch)}</span><span class="k">${esc(t.worktree)}</span>` : `<span class="k">${esc(workDir(t))}</span>`}
        <span class="tools">${seg}<button class="btn small ghost" data-act="files" data-t="${t.id}" aria-expanded="${S.fileList === t.id}">파일</button>${tools}</span></div>
      ${S.fileList === t.id ? fileListHtml(t) : ""}
      <div id="tiles" class="${solo ? "solo" : ""}">${nodeHtml(L.root, L, solo)}</div></div>`);
  }

  // ------------------------------------------------------------------ render: search
  function hl(text, q) {
    if (!q) return esc(text);
    const lo = text.toLowerCase(), ql = q.toLowerCase();
    let out = "", i = 0, j;
    while ((j = lo.indexOf(ql, i)) >= 0) { out += esc(text.slice(i, j)) + `<mark>${esc(text.slice(j, j + q.length))}</mark>`; i = j + q.length; }
    return out + esc(text.slice(i));
  }
  const TEXT_SKIP = new Set(["id", "k", "kind", "type", "by", "model", "callId"]);
  // Everything a log entry says, including the tool args and outputs inside a run turn.
  function entryText(e) {
    const out = [];
    (function walk(x, key) {
      if (typeof x === "string") { if (!TEXT_SKIP.has(key)) out.push(fill(x)); }
      else if (Array.isArray(x)) x.forEach((y) => walk(y, key));
      else if (x && typeof x === "object") for (const [kk, v] of Object.entries(x)) walk(v, kk);
    })(e, "");
    return out.join(" ");
  }
  function searchResults() {
    const q = S.search.q.trim().toLowerCase();
    if (!q) return [];
    const out = [];
    for (const t of S.tickets) {
      const hits = t.log.filter((e) => entryText(e).toLowerCase().includes(q)).map((e) => e.id);
      const inTitle = t.title.toLowerCase().includes(q);
      if (hits.length || inTitle) out.push({ t, hits, inTitle });
    }
    const order = (r) => (r.t.ws ? D.workspaces.findIndex((w) => w.id === r.t.ws) : 99);
    return out.sort((a, b) => order(a) - order(b) || b.t.touched - a.t.touched);
  }
  function snippet(r, q) {
    const e = r.hits.length ? r.t.log.find((x) => x.id === r.hits[0]) : null;
    const s = e ? entryText(e) : r.t.title;
    const at = s.toLowerCase().indexOf(q.toLowerCase());
    const from = Math.max(0, at - 30);
    return `${from > 0 ? "…" : ""}${hl(s.slice(from, from + 90), q)}${from + 90 < s.length ? "…" : ""}`;
  }
  function renderSearch() {
    const f = S.search;
    const q = f.q.trim();
    const res = searchResults();
    if (!res.find((r) => r.t.id === f.sel)) { f.sel = (res.find((r) => r.t.status === "ended") || res[0] || { t: {} }).t.id || null; f.match = 0; }
    const groups = [];
    for (const r of res) {
      const g = r.t.ws ? wsOf(r.t.ws).name : "Recents";
      let grp = groups.find((x) => x.name === g);
      if (!grp) groups.push((grp = { name: g, list: [] }));
      grp.list.push(r);
    }
    const nMatch = res.reduce((a, r) => a + r.hits.length, 0);
    const sel = res.find((r) => r.t.id === f.sel);
    let preview = `<div class="preview"><p class="empty" style="margin:16px;border:0">${q ? "그 말이 나온 세션이 없습니다." : "Executor 와 Main 이 세션에 쓴 것을 찾습니다. 끝난 Ticket 도 포함합니다."}</p></div>`;
    if (sel) {
      const t = sel.t;
      const m = Math.min(f.match, Math.max(0, sel.hits.length - 1));
      const hit = sel.hits[m];
      preview = `<div class="preview" data-preview="${t.id}"><div class="ph"><b class="mono">${t.id}</b><span>${esc(t.title)}</span><span class="tag s-${t.status}">${STATUS[t.status]}</span><span class="ro">${t.status === "ended" ? "읽기 전용" : "미리 보기"}</span></div>
        <div class="ps"><span>${t.ws ? esc(wsOf(t.ws).name) : "Recents"} · ${hostOf(t)}</span><span class="nav">찾은 곳 <b data-match>${sel.hits.length ? m + 1 : 0}</b> / ${sel.hits.length}<button data-act="mprev" aria-label="이전">↑</button><button data-act="mnext" aria-label="다음">↓</button></span></div>
        <div class="pl">${convHtml(t, { ro: true, hit })}</div>
        <div class="pf"><button class="btn" data-act="open" data-t="${t.id}" data-e="${hit || ""}">이 위치에서 세션 열기${t.status === "ended" ? " (읽기 전용)" : ""}</button></div></div>`;
    }
    patch($("#view"), `<div class="search" data-view="search">
      <label class="sq"><span>세션 검색</span><input data-k="sq" id="sq" value="${esc(f.q)}" placeholder="말한 것, 파일 이름, 명령…" autocomplete="off"><kbd>⌘K</kbd></label>
      <div class="filters"><span class="mute">범위: 모든 세션의 글, 실행 안의 명령·출력, 보고 안의 그림 글자와 파일 이름 · 끝난 Ticket 포함</span><span class="count" data-count="search">${res.length} 세션 · ${nMatch} 군데</span></div>
      <div class="sbody"><div class="results" data-scroll="res">${groups.map((g) => `<h3>${esc(g.name)} · ${g.list.length}</h3>${g.list.map((r) => `<button class="res${r.t.id === f.sel ? " on" : ""}" data-act="rsel" data-t="${r.t.id}"><span class="r1"><span class="tid">${r.t.id}</span><span>${esc(r.t.title)}</span><span class="tag s-${r.t.status}">${STATUS[r.t.status]}</span><span class="when">${hhmm(r.t.touched)}</span></span><span class="snip">${snippet(r, q)}</span></button>`).join("")}`).join("")}</div>${preview}</div></div>`);
    if (q) markIn($("#view .preview .pl"), q);
    const h = $("#view .preview .hit");
    if (h && S.searchScroll) { const pl = $("#view .preview .pl"); pl.scrollTop = h.offsetTop - 10; S.searchScroll = false; }
  }
  function markIn(root, q) {
    if (!root) return;
    const ql = q.toLowerCase();
    const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    const nodes = [];
    while (w.nextNode()) if (w.currentNode.nodeValue.toLowerCase().includes(ql) && !w.currentNode.parentElement.closest("svg")) nodes.push(w.currentNode);
    for (const n of nodes) {
      const span = document.createElement("span");
      span.innerHTML = hl(n.nodeValue, q);
      n.replaceWith(...span.childNodes);
    }
  }

  // ------------------------------------------------------------------ render: Main (dock and page share the rows)
  let mainLen = -1;
  function mainRows() {
    const made = (m) => m.tickets && m.tickets.length ? `<span class="made">${m.tickets.map((x) => `<button class="chip" data-act="open" data-t="${x}">→ ${x}</button>`).join(" ")}</span>` : "";
    const rows = S.main.map((m) => {
      if (m.k === "you") return `<div class="msg-you" data-m="${m.id}"><span class="w">나 → Main · ${hhmm(m.at)}</span>${tx(m.text)}${made(m)}</div>`;
      if (m.k === "text") return `<div class="msg-main" data-m="${m.id}"><span class="w">Main · ${hhmm(m.at)}</span>${tx(m.text)}${made(m)}</div>`;
      if (m.k === "report") return reportHtml("main", m, { main: true });
      if (m.k === "behalf") {
        const e = findEntry(m.t, m.e);
        const t = tk(m.t);
        const opt = e.next.answered ? e.next.answered.opt : e.next.overridden ? e.next.overridden.opt : 0;
        const why = e.next.answered ? e.next.answered.why : e.next.overridden ? e.next.overridden.why : "";
        const tail = m.overridden ? `<span class="over">되돌림 · ${hhmm(m.overridden)} → Inbox</span>` : t.status === "ended" ? `<span class="mute">(${m.t} 끝남)</span>` : `<button class="link" data-act="override" data-m="${m.id}">Override</button>`;
        return `<div class="behalf" data-behalf="${m.t}" data-m="${m.id}"><span class="cap">Main 이 대신 답함 · ${m.t} · ${hhmm(m.at)}</span>“${tx(e.next.text)}” → <b>${tx(e.next.options[opt].label)}</b>. ${tx(why)}. ${tail} <button class="link" data-act="open" data-t="${m.t}" data-e="${m.e}">세션에서 →</button></div>`;
      }
      return "";
    }).join("");
    return rows || `<p class="mute mempty">오늘 Main 에게 한 말과 Main 의 답이 여기에 쌓입니다. Ticket 의 보고는 각 세션 안에 있고, 여기에는 Main 이 한 일(보냄, 되물음, 대신 답함)만 옵니다.</p>`;
  }
  function prefillMain() {
    const nx = D.steps[S.step + 1];
    if (nx && nx.key === "main" && S.prefMain !== S.step) { S.mainDraft = nx.ops[0].text; S.prefMain = S.step; }
  }
  function mainForm() {
    return `<form class="mbox" data-form="main"><label><input data-k="main-in" id="main-in" value="${esc(S.mainDraft)}" placeholder="Main 에게: 새 일, 여러 Ticket 에 걸친 질문…" autocomplete="off"><kbd>Alt+M</kbd></label>
      <p class="route">Main 은 전체 대화입니다. 한 Ticket 에 더 묻는 것은 그 세션 안에서.</p></form>`;
  }
  // New lines in Main: show the first new one from its top (a long report stays readable from its start).
  function scrollMain(root, at) {
    const log = root.querySelector(".mlog");
    if (!log) return;
    if (at) {
      const target = log.querySelector(`[data-entry="${at}"], [data-m="${at}"]`);
      if (target) { log.scrollTop = target.offsetTop - 8; mainLen = S.main.length; return; }
    }
    if (S.main.length > mainLen || mainLen < 0) {
      if (mainLen < 0) mainLen = Math.max(0, S.main.length - 1);
      const m0 = S.main[mainLen];
      const first = m0 && log.querySelector(`[data-m="${m0.id}"], [data-entry="${m0.id}"]`);
      log.scrollTop = first ? first.offsetTop - 8 : log.scrollHeight;
    }
    mainLen = S.main.length;
  }
  function renderMain() {
    const el = $("#main");
    if (S.view.v === "main") { if (el.innerHTML) el.innerHTML = ""; return; }
    prefillMain();
    patch(el, `<div class="mh"><h2>Main</h2><span class="pill"><i></i>듣는 중</span><span class="cap">전체 대화</span></div>
      <div class="mlog" data-scroll="mlog">${mainRows()}</div>${mainForm()}`);
    scrollMain(el, null);
  }
  function renderMainPage() {
    prefillMain();
    patch($("#view"), `<div class="mainpage" data-view="main">
      <div class="mh"><h2>Main</h2><span class="pill"><i></i>듣는 중</span><span class="cap">화면 전체 · 오른쪽 독은 접힘</span></div>
      <div class="mlog" data-scroll="mlog-page">${mainRows()}</div>${mainForm()}</div>`);
    scrollMain($("#view"), S.view.at || null);
    S.view.at = null;
  }
  function renderRail() {
    const b = $("#docktog");
    if (!b) return;
    const inMain = S.view.v === "main";
    b.textContent = inMain ? "↩ Main 을 독으로" : S.dock ? "Main 독 접기 ▸" : "◂ Main 독 펴기";
    b.setAttribute("aria-pressed", String(!inMain && S.dock));
    b.title = inMain ? "Main 을 오른쪽 독으로 되돌립니다 (Esc)" : S.dock ? "오른쪽 Main 독을 접습니다" : "오른쪽 Main 독을 폅니다";
  }

  // ------------------------------------------------------------------ render: the scenario player strip
  function renderScn() {
    const st = D.steps[S.step];
    const nx = D.steps[S.step + 1];
    const parts = [];
    for (const s of D.steps) if (!parts.includes(s.part)) parts.push(s.part);
    const chaps = parts.map((p) => `<button class="chap${p === st.part ? " on" : ""}" data-act="chapter" data-chapter="${esc(p)}" aria-pressed="${p === st.part}">${esc(p)}</button>`).join("");
    const opts = parts.map((p) => `<optgroup label="${esc(p)}">${D.steps.map((s, i) => s.part === p ? `<option value="${i}"${i === S.step ? " selected" : ""}>${i + 1}. ${hhmm(s.at)} ${esc(s.caption)}</option>` : "").join("")}</optgroup>`).join("");
    patch($("#scn"), `<div class="scn-in">
      <span class="scn-lab">시나리오 재생 · 제품 화면 아님</span>
      <b id="clock">${hhmm(S.now)}</b>
      <span class="scn-chaps">${chaps}</span>
      <button class="btn" data-act="prev" ${S.step === 0 ? "disabled" : ""} aria-label="이전 단계">◀</button>
      <span class="scn-n" data-step-id="${st.id}">${S.step + 1}/${D.steps.length}</span>
      <button class="btn next" data-act="next" ${nx ? "" : "disabled"}>▶ 다음</button>
      <select data-k="stepsel" id="stepsel" aria-label="단계 고르기">${opts}</select>
    </div>
    <div class="scn-cap"><span id="caption"><b class="who">${esc(st.who)}</b>${esc(st.caption)}</span></div>
    <div class="scn-next">${nx ? `다음 ${hhmm(nx.at)} · <span class="who">${esc(nx.who)}</span>${esc(nx.caption)}${nx.person ? ` <span class="hint">· 노란 테두리를 직접 누르거나 ▶</span>` : ""}` : "시나리오 끝. ◀ 나 단계 목록으로 아무 단계에나 돌아갈 수 있습니다."}</div>`);
  }
  // The step just played marks what it changed; the next render clears the marks.
  function marks() {
    document.querySelectorAll(".chg").forEach((n) => n.classList.remove("chg"));
    for (const sel of D.steps[S.step].hl || []) for (const n of document.querySelectorAll(sel)) n.classList.add("chg");
  }
  // Each rendered toggle carries the state it drew as data-dflt, so the click handler can flip it without
  // knowing the style's own default; the style may also set data-dflt itself, which is left alone.
  function tagToggles() {
    for (const b of document.querySelectorAll('[data-act="sfold"]')) {
      if (b.dataset.dflt !== undefined) continue;
      const marked = b.closest("[aria-expanded]");
      const folded = b.closest("[data-fold]");
      const open = marked ? marked.getAttribute("aria-expanded") === "true"
        : folded ? folded.dataset.fold === "lines"
          : /접기/.test(b.textContent);
      b.dataset.dflt = open ? "1" : "0";
    }
  }
  function cue() {
    document.querySelectorAll(".cue").forEach((n) => n.classList.remove("cue"));
    const nx = D.steps[S.step + 1];
    if (!nx || !nx.person) return;
    for (const sel of nx.cue || []) { const n = $(sel); if (n) { n.classList.add("cue"); break; } }
    if (nx.draft && nx.key.startsWith("say:")) {
      const tid = nx.key.slice(4);
      const inp = $(`[data-composer="${tid}"]`);
      if (inp && !inp.value && S.prefSay !== S.step) { inp.value = nx.draft; S.drafts[tid] = nx.draft; S.prefSay = S.step; }
    }
  }
  function afterRender() {
    if (S.view.v === "sess") {
      const conv = $('#view .pane[data-kind="session"] .conv');
      if (conv && S.scrollTo) {
        let el = conv.querySelector(`[data-entry="${S.scrollTo}"]`);
        if (el) {
          const prev = el.previousElementSibling;
          if (prev && prev.matches("[data-divider]")) el = prev;
          conv.scrollTop = el.offsetTop - 8;
        }
      } else if (conv && S.scrollEnd) conv.scrollTop = conv.scrollHeight;
      S.scrollTo = null;
      S.scrollEnd = false;
    }
  }
  function render() {
    renderSidebar();
    if (S.view.v === "home") renderHome();
    else if (S.view.v === "search") renderSearch();
    else if (S.view.v === "main") renderMainPage();
    else renderSess();
    renderMain();
    renderRail();
    renderScn();
    afterRender();
    tagToggles();
    marks();
    cue();
    document.title = `${S.inbox.length ? `(${S.inbox.length}) ` : ""}Pivot 콘솔 v12`;
    document.body.dataset.view = S.view.v;
    document.body.dataset.dock = S.dock ? "1" : "0";
  }

  function flash(msg) {
    const f = $("#flash");
    f.textContent = msg;
    f.classList.add("on");
    clearTimeout(flash.t);
    flash.t = setTimeout(() => f.classList.remove("on"), 2600);
  }
  function closeDrawer() { document.body.classList.remove("drawer"); }
  function setStyle(x) {
    if (!STYLES.includes(x) || x === S.style) return;
    S.style = style = x;
    render();
    syncUrl();
  }
  function goMain(at) {
    go({ v: "main", at: at || null });
  }
  function dockToggle() {
    if (S.view.v === "main") { go(S.prevView.v === "main" ? { v: "home" } : S.prevView); render(); return; }
    S.dock = !S.dock;
    render();
  }
  function askMain(text) {
    S.main.push({ id: `m${S.seq++}`, k: "you", at: S.now, text });
    const id = (text.match(/T-\d+/i) || [])[0];
    const t = id && tk(id.toUpperCase());
    let reply;
    if (t) reply = t.status === "ended" ? `${t.id} 는 끝났습니다: ${t.log.at(-1).text || ""}` : itemsOf(t.id).length ? `${t.id} 는 사람을 기다립니다: “${fill(findEntry(t.id, itemsOf(t.id)[0].e).next.text)}” Inbox 에 있습니다.` : `${t.id} 는 실행 중입니다. 마지막 줄 ${hhmm(t.touched)}: ${fill(t.log.at(-1).text || "")}`;
    else reply = S.inbox.length ? `${S.inbox.length}개가 사람을 기다립니다: ${S.inbox.map((i) => i.t).join(", ")}. (이 시안의 Main 답은 정해진 문장입니다)` : "지금 기다리는 것은 없습니다. (이 시안의 Main 답은 정해진 문장입니다)";
    S.main.push({ id: `m${S.seq++}`, k: "text", at: S.now, text: reply });
  }
  function goSearch() {
    go({ v: "search", q: S.search.q });
    render();
    const i = $("#sq");
    i.focus();
    i.setSelectionRange(i.value.length, i.value.length);
  }
  function openFrom(tid, eid) {
    if (!tk(tid)) return;
    const it = eid ? null : itemsOf(tid)[0];
    act(`open:${tid}`, null, () => go({ v: "sess", t: tid, to: eid || (it && it.e) || undefined }));
  }

  // ------------------------------------------------------------------ events
  document.addEventListener("click", (ev) => {
    const b = ev.target.closest("[data-act]");
    if (!b) {
      const c = ev.target.closest(".card[data-item]");
      if (c && !ev.target.closest("a, button, input, textarea, select, .pv")) {
        if (c.dataset.t === "main") act("mainpage", null, () => goMain(c.dataset.e));
        else openFrom(c.dataset.t, c.dataset.e);
      }
      return;
    }
    if (b.disabled) return;
    const a = b.dataset.act, tid = b.dataset.t;
    switch (a) {
      case "drawer": document.body.classList.toggle("drawer"); break;
      case "home": S.view = { v: "home" }; closeDrawer(); render(); break;
      case "search": goSearch(); break;
      case "tomain": {
        if (S.view.v !== "main" && !S.dock) { S.dock = true; render(); }
        const i = $("#main-in");
        if (i) i.focus();
        break;
      }
      case "fold": S.collapsed[b.dataset.ws] = !S.collapsed[b.dataset.ws]; renderSidebar(); cue(); break;
      case "open": openFrom(tid, b.dataset.e || null); break;
      case "openmain": act("openmain", null, () => goMain(b.dataset.e || null)); break;
      case "mainpage": act("mainpage", null, () => goMain(null)); break;
      case "dock": dockToggle(); break;
      case "style": setStyle(b.dataset.style); break;
      case "sfold": {
        const key = b.dataset.key;
        if (!key) break;
        // data-dflt is the state the toggle was drawn in (tagToggles stamps it when the style does not), so
        // !H.isOpen(key, dflt) flips exactly what the person is looking at.
        S.open[key] = !H.isOpen(key, b.dataset.dflt === "1");
        render();
        break;
      }
      case "answer": {
        const [t, e, o] = b.dataset.answer.split(":");
        act(`answer:${t}:${e}:${o}`, null, () => { if (answer(t, e, { opt: +o }) && t !== "main") ack(t); });
        break;
      }
      case "reply": {
        if (tid === "main") { $("#main-in").focus(); break; }
        if (!isSess(tid)) { go({ v: "sess", t: tid }); render(); }
        const inp = $(`[data-composer="${tid}"]`);
        if (inp) inp.focus();
        break;
      }
      case "override": override(b.dataset.m); render(); break;
      case "pane": act(`pane:${tid}:${b.dataset.kind}`, null, () => openPane(tid, b.dataset.kind)); break;
      case "file": openPane(tid, "editor", { file: b.dataset.file }); render(); break;
      case "openfile": act(`file:${tid}:${b.dataset.file}`, null, () => openFile(tid, b.dataset.file)); break;
      case "files": S.fileList = S.fileList === tid ? null : tid; render(); break;
      case "mdmode": {
        const pid = b.dataset.pane, mode = b.dataset.mode;
        act("mdmode", null, () => { const p = S.panes[pid]; if (p && mode) p.mode = mode; });
        break;
      }
      case "close": closePane(b.dataset.pane); render(); break;
      case "tab": { const L = S.layouts[S.view.t]; const l = T.findLeaf(L, b.dataset.leaf); l.active = +b.dataset.i; L.focus = l.id; render(); break; }
      case "dsel": S.panes[b.dataset.pane].sel = b.dataset.file; render(); break;
      case "etab": S.panes[b.dataset.pane].file = b.dataset.file; render(); break;
      case "ftab": {
        const p = S.panes[b.dataset.pane];
        if (!p) break;
        p.file = b.dataset.file;
        const L = S.layouts[p.t];
        if (L) L.focus = (T.leafOfPane(L, p.id) || {}).id || L.focus;
        render();
        break;
      }
      case "chapter": {
        const i = D.steps.findIndex((s) => s.part === b.dataset.chapter);
        if (i >= 0) replay(i);
        break;
      }
      case "next": next(); break;
      case "prev": replay(S.step - 1); break;
      case "rsel": S.search.sel = tid; S.search.match = 0; S.searchScroll = true; render(); break;
      case "mprev": case "mnext": {
        const r = searchResults().find((x) => x.t.id === S.search.sel);
        if (r && r.hits.length) { S.search.match = (S.search.match + (a === "mnext" ? 1 : -1) + r.hits.length) % r.hits.length; S.searchScroll = true; render(); }
        break;
      }
    }
  });
  document.addEventListener("input", (ev) => {
    const n = ev.target;
    if (n.id === "sq") {
      S.search.q = n.value;
      S.search.match = 0;
      S.searchScroll = true;
      act(`search:${n.value.trim()}`, null, null);
      return;
    }
    if (n.id === "main-in") { S.mainDraft = n.value; return; }
    if (n.dataset.composer) { S.drafts[n.dataset.composer] = n.value; return; }
    if (n.dataset.ed) { const p = S.panes[n.dataset.ed]; p.buf[p.file] = n.value; }
  });
  document.addEventListener("change", (ev) => {
    if (ev.target.id === "stepsel") replay(+ev.target.value);
  });
  document.addEventListener("submit", (ev) => {
    const f = ev.target;
    ev.preventDefault();
    if (f.dataset.form === "main") {
      const v = S.mainDraft.trim();
      if (!v) return;
      S.mainDraft = "";
      S.prefMain = S.step;
      act("main", v, () => askMain(v));
    }
    if (f.dataset.form === "say") {
      const tid = f.dataset.t;
      const v = (S.drafts[tid] || "").trim();
      if (!v) { flash("먼저 쓸 말을 적어 주세요"); return; }
      S.drafts[tid] = "";
      S.prefSay = S.step;
      act(`say:${tid}`, v, () => { say(tid, v); ack(tid); });
    }
  });
  document.addEventListener("keydown", (ev) => {
    const code = ev.code;
    if (ev.altKey && code === "ArrowRight") { ev.preventDefault(); next(); return; }
    if (ev.altKey && code === "ArrowLeft") { ev.preventDefault(); replay(S.step - 1); return; }
    if (ev.altKey && code === "KeyM") {
      ev.preventDefault();
      if (S.view.v !== "main" && !S.dock) { S.dock = true; render(); }
      const i = $("#main-in");
      if (i) i.focus();
      return;
    }
    if ((ev.metaKey || ev.ctrlKey) && code === "KeyK") { ev.preventDefault(); goSearch(); return; }
    if (code === "Escape" && S.view.v === "main") { dockToggle(); return; }
    if (code === "Escape" && document.body.classList.contains("drawer")) closeDrawer();
    if (code === "Enter" && ev.target.dataset.term) {
      const p = S.panes[ev.target.dataset.term];
      const t = tk(p.t);
      const cmd = ev.target.value;
      ev.target.value = "";
      p.hist += `\n${prompt(t)} ${cmd}${shell(t, cmd) ? `\n${shell(t, cmd)}` : ""}`;
      const pre = ev.target.closest(".term").querySelector("pre");
      pre.textContent = p.hist;
      pre.scrollTop = pre.scrollHeight;
    }
  });
  // gutter drag: the ratio is kept for this Ticket's panes
  let drag = null;
  document.addEventListener("pointerdown", (ev) => {
    const g = ev.target.closest(".gut");
    if (!g || ev.button !== 0) return;
    ev.preventDefault();
    const find = (n) => (!n || n.t === "leaf" ? null : n.id === g.dataset.gut ? n : find(n.a) || find(n.b));
    drag = { g, sp: g.parentElement, node: find(S.layouts[S.view.t].root) };
    g.classList.add("drag");
  });
  document.addEventListener("pointermove", (ev) => {
    if (!drag) return;
    const r = drag.sp.getBoundingClientRect();
    const v = drag.node.dir === "v";
    drag.node.ratio = Math.round(Math.min(0.85, Math.max(0.15, v ? (ev.clientY - r.top) / r.height : (ev.clientX - r.left) / r.width)) * 1000) / 1000;
    const [a, , b] = drag.sp.children;
    a.style.flex = `${drag.node.ratio} 1 0px`;
    b.style.flex = `${1 - drag.node.ratio} 1 0px`;
  });
  document.addEventListener("pointerup", () => { if (drag) { drag.g.classList.remove("drag"); drag = null; } });

  // ------------------------------------------------------------------ boot: ?step=<id or number>&style=pi|pivot
  const want = new URLSearchParams(location.search).get("step");
  let k = 0;
  if (want) { const i = D.steps.findIndex((s) => s.id === want); k = i >= 0 ? i : Math.max(0, Math.min(D.steps.length - 1, (+want || 1) - 1)); }
  replay(k);
})();
