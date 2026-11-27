// Pivot console prototype v13. v12's sessions, show-me reports, Inbox and panes, laid out the way VS Code partitions
// its window:
//   · a title bar (search in the middle, layout toggles on the right);
//   · an activity bar of five line icons that switches one collapsible primary sidebar
//     (Inbox · Sessions · Files · Schedule & watches · Hosts), movable to the right;
//   · a tabbed body: only what the person opened, each Ticket tab auto-tiles its panes as in v12;
//   · Main in the secondary sidebar (or as a body tab), a bottom panel (Terminal · Queue · Logs · Checks);
//   · a status bar of three segments, plus one per thing that needs attention (queue, a one-time schedule, usage).
// Every fact has one place: the queue lives only in the bottom panel, counts only where they are first shown.
// The scenario in data.js drives the fake clock; the player strip under the product plays it, and
// ?step=<id> replays every step up to that one. runs.js, files.js and the two session styles are v12's.
(function () {
  const D = window.PV12;
  const T = window.Tiling;
  const $ = (s, r = document) => r.querySelector(s);
  const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
  const clone = (x) => JSON.parse(JSON.stringify(x));
  const pad = (n) => String(n).padStart(2, "0");
  const OUT = "&lt;- outside the brief";
  const STATUS = { running: "실행 중", waiting: "기다림", stalled: "멈춤", ended: "끝남", queued: "대기열", blocked: "사람 단계" };
  const KIND = { session: "세션", diff: "diff", editor: "편집기", md: "문서", html: "미리보기", image: "이미지" };
  const STYLES = ["pi", "pivot"];
  const SIDE = [
    { id: "inbox", label: "Inbox", ic: "inbox" },
    { id: "sessions", label: "세션", ic: "sessions" },
    { id: "files", label: "파일", ic: "files" },
    { id: "sched", label: "일정 · 감시", ic: "clock" },
    { id: "hosts", label: "호스트", ic: "hosts" },
  ];
  const PTABS = [{ id: "terminal", label: "터미널" }, { id: "queue", label: "Queue" }, { id: "logs", label: "로그" }, { id: "checks", label: "검사" }];
  const GROUPS = [
    { id: "main", label: "Main 이 묻는 것" },
    { id: "question", label: "Ticket 질문" },
    { id: "ready", label: "Ready · 리뷰" },
    { id: "stall", label: "멈춤" },
  ];
  const slug = (k) => ({ 질문: "q", Ready: "ready", 결과: "result", 멈춤: "stall", "Main 답 되돌림": "over", 보냄: "sent", "사람 단계": "human" })[k] || "x";

  // Line icons, drawn here (no icon font, no CDN). 24-unit grid, stroke only.
  const IC = {
    inbox: '<path d="M4 13l2.5-7h11L20 13v5.5H4z"/><path d="M4 13h4.5l1.2 2.2h4.6l1.2-2.2H20"/>',
    sessions: '<path d="M4.5 5h15v10.5H10l-4.5 3.5v-3.5h-1z"/><path d="M8.5 9h7M8.5 12h4.5"/>',
    files: '<path d="M6.5 3.5h7.5l4 4v13h-11.5z"/><path d="M14 3.5v4h4"/>',
    clock: '<circle cx="12" cy="12" r="8"/><path d="M12 7.5V12l3 2"/>',
    hosts: '<rect x="4" y="4.5" width="16" height="6" rx="1"/><rect x="4" y="13.5" width="16" height="6" rx="1"/><path d="M7.5 7.5h.01M7.5 16.5h.01"/>',
    search: '<circle cx="11" cy="11" r="6"/><path d="M20 20l-4.5-4.5"/>',
    sideL: '<rect x="3.5" y="4.5" width="17" height="15" rx="1.5"/><path d="M9.5 4.5v15"/>',
    sideR: '<rect x="3.5" y="4.5" width="17" height="15" rx="1.5"/><path d="M14.5 4.5v15"/>',
    panel: '<rect x="3.5" y="4.5" width="17" height="15" rx="1.5"/><path d="M3.5 14h17"/>',
    swap: '<path d="M4 8h14.5M15 4.5L18.5 8 15 11.5"/><path d="M20 16H5.5M9 12.5L5.5 16 9 19.5"/>',
    close: '<path d="M7 7l10 10M17 7L7 17"/>',
    chevR: '<path d="M10 7l5 5-5 5"/>',
    chevD: '<path d="M7 10l5 5 5-5"/>',
    folder: '<path d="M3.5 6.5h6l2 2h9v10h-17z"/>',
    file: '<path d="M7 3.5h7l4 4v13H7z"/><path d="M14 3.5v4h4"/>',
    branch: '<circle cx="7" cy="6" r="2"/><circle cx="7" cy="18" r="2"/><circle cx="17" cy="8" r="2"/><path d="M7 8v8M17 10c0 4.5-10 2-10 6"/>',
    play: '<path d="M8.5 6v12l9.5-6z"/>',
    check: '<path d="M5.5 12.5l4 4 9-9"/>',
    pause: '<path d="M9.5 6.5v11M14.5 6.5v11"/>',
    terminal: '<rect x="3.5" y="4.5" width="17" height="15" rx="1.5"/><path d="M7.5 9.5l3 2.5-3 2.5M12.5 15h4"/>',
    tab: '<rect x="3.5" y="5.5" width="17" height="14" rx="1.5"/><path d="M3.5 9.5h17M9 5.5v4"/>',
    grip: '<path d="M9.5 6.5h.01M9.5 12h.01M9.5 17.5h.01M14.5 6.5h.01M14.5 12h.01M14.5 17.5h.01"/>',
    up: '<path d="M12 18.5V6M6.5 11.5L12 6l5.5 5.5"/>',
    queue: '<path d="M4 7h16M4 12h11M4 17h6"/>',
    gauge: '<path d="M4.5 16.5a7.5 7.5 0 1 1 15 0"/><path d="M12 16.5l3.5-4.5"/>',
    repeat: '<path d="M16.5 4l3 3-3 3"/><path d="M4.5 12V10a3 3 0 0 1 3-3h12"/><path d="M7.5 20l-3-3 3-3"/><path d="M19.5 12v2a3 3 0 0 1-3 3h-12"/>',
    once: '<rect x="4" y="5.5" width="16" height="14" rx="1.5"/><path d="M4 10h16M9 3.5v4M15 3.5v4"/>',
    eye: '<path d="M2.5 12s3.5-6 9.5-6 9.5 6 9.5 6-3.5 6-9.5 6-9.5-6-9.5-6z"/><circle cx="12" cy="12" r="2.5"/>',
    main: '<circle cx="12" cy="12" r="3"/><path d="M12 3.5v4M12 16.5v4M3.5 12h4M16.5 12h4"/>',
    image: '<rect x="3.5" y="5" width="17" height="14" rx="1.5"/><circle cx="9" cy="10" r="1.5"/><path d="M20.5 16l-5-5-8 8"/>',
  };
  const icon = (name, cls = "") => `<svg class="ic${cls ? ` ${cls}` : ""}" viewBox="0 0 24 24" aria-hidden="true">${IC[name] || ""}</svg>`;

  let S;
  let style = (() => { const v = new URLSearchParams(location.search).get("style"); return STYLES.includes(v) ? v : "pi"; })();
  const filesApi = () => window.PV12Files || null;
  const fill = (s) => String(s ?? "").replace(/\{(retry|worst|delays)\}/g, (_, k) => S.vars[k]);
  const tx = (s) => esc(fill(s));
  const inline = (s) => tx(s).replace(/`([^`]+)`/g, "<code>$1</code>");
  const narrow = () => matchMedia("(max-width: 720px)").matches;
  function hhmm(m) {
    const d = Math.floor(m / 1440);
    const r = m - d * 1440;
    const s = `${pad(Math.floor(r / 60))}:${pad(r % 60)}`;
    return d === 0 ? s : d === -1 ? `어제 ${s}` : d === 1 ? `내일 ${s}` : d > 1 ? `${d}일 뒤 ${s}` : `${-d}일 전 ${s}`;
  }
  const age = (m) => (m < 1 ? "방금" : m < 60 ? `${m}분` : m < 1440 ? `${Math.floor(m / 60)}시간` : `${Math.floor(m / 1440)}일`);

  // ------------------------------------------------------------------ state
  function freshState() {
    const st = {
      step: 0, now: D.T0, tickets: [], main: [], inbox: [], vars: clone(D.vars), seq: 0, itemSeq: 0,
      // the frame: what is open, never opened by Pivot itself
      side: { open: true, view: "inbox" }, pos: "left", aux: false, panel: { open: false, tab: "terminal" },
      tabs: [], active: null, away: true, focusT: null,
      layouts: {}, panes: {}, paneSeq: 1, divider: null, scrollTo: null, scrollEnd: false, mainAt: null,
      search: { q: "", sel: null, match: 0 }, drafts: {}, asks: {}, askDrafts: {},
      mainDraft: "", prefMain: -1, prefSay: -1, prefAsk: -1, collapsed: {}, style, open: {},
      files: { ws: null, root: "ticket", only: false, shut: {}, sec: {} },
      queues: {}, scheds: clone(D.schedules), usage: D.usage0, logs: clone(D.bootLogs), term: {}, termKey: null,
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
  function workDir(t) { return t.ws ? (t.worktree ? `${wsOf(t.ws).repo}/${t.worktree}` : wsOf(t.ws).repo) : `~/.pivot/agent/tickets/${t.id}`; }
  const tabOf = (id) => S.tabs.find((x) => x.id === id) || null;
  const activeTab = () => tabOf(S.active);
  const isSess = (tid) => !S.away && S.active === `t:${tid}`;
  const log = (host, text) => S.logs.push({ at: S.now, host, text });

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
    log(t ? hostOf(t) : "central", `Inbox ← ${tid === "main" ? "Main" : tid}`);
  }
  function answer(tid, eid, how) {
    const e = findEntry(tid, eid);
    if (!e || !e.next || e.next.answered) return false;
    const o = how.opt != null ? e.next.options[how.opt] : null;
    e.next.answered = { opt: how.opt ?? null, reply: how.reply ?? null, by: "사람", at: S.now };
    S.inbox = S.inbox.filter((i) => !(i.t === tid && i.e === eid));
    if (o && o.vars) Object.assign(S.vars, o.vars);
    const said = o ? `→ ${o.label}` : how.reply;
    log(tid === "main" ? "central" : hostOf(tk(tid)), `${tid === "main" ? "Main" : tid} ← 사람의 답`);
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

  // ------------------------------------------------------------------ a shared resource's queue (bench)
  // order lists the chain; a Ticket waits while its status is "queued". Finished ones stay in front as history.
  const qOf = (res) => S.queues[res] || null;
  const waitingOf = (q) => q.order.filter((id) => tk(id).status === "queued");
  const runningOf = (q) => q.order.find((id) => ["running", "blocked", "waiting"].includes(tk(id).status)) || null;
  function startQueued(res, id, why) {
    const t = tk(id);
    const q = qOf(res);
    q.order = [...q.order.filter((x) => x !== id && tk(x).status !== "queued"), id, ...waitingOf(q).filter((x) => x !== id)];
    t.status = "running";
    addEntry(t, { k: "exec", at: S.now, text: t.startText });
    log(hostOf(t), `${res}: ${id} 시작 (${why})`);
  }
  // The resource is free when nothing in its chain runs; the next waiting Ticket then starts by itself.
  function advance(res) {
    const q = qOf(res);
    if (!q || q.paused || runningOf(q)) return;
    const nx = waitingOf(q)[0];
    if (nx) startQueued(res, nx, "자원이 비어 차례대로");
  }
  function setWaiting(res, waiting) {
    const q = qOf(res);
    q.order = [...q.order.filter((id) => tk(id).status !== "queued"), ...waiting];
    log(D.resources[res].host, `${res}: 순서 ${waiting.map((id) => tk(id).short).join(" → ")} (사람이 바꿈)`);
  }
  function cancelQueued(res, id) {
    const t = tk(id);
    t.status = "ended";
    addEntry(t, { k: "sys", at: S.now, text: `끝남 · 대기열에서 취소됨 (${res})` });
    log(hostOf(t), `${res}: ${id} 취소`);
  }

  // ------------------------------------------------------------------ the body: tabs, a Ticket's panes
  function openTab(tab) {
    if (!tabOf(tab.id)) S.tabs.push(tab);
    S.active = tab.id;
    S.away = false;
    if (narrow()) S.side.open = false;
  }
  function closeTab(id) {
    const i = S.tabs.findIndex((x) => x.id === id);
    if (i < 0) return;
    S.tabs.splice(i, 1);
    if (S.active === id) S.active = (S.tabs[i] || S.tabs[i - 1] || { id: null }).id;
  }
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
    // One md/html/image pane per Ticket holds a list of files as tabs, like the editor: the active file fills the body.
    if (kind === "md" || kind === "html" || kind === "image") { p.files = opts.file ? [opts.file] : []; p.file = p.files[0]; p.mode = "rendered"; }
    S.panes[p.id] = p;
    return p.id;
  }
  function go(v) {
    switch (v.v) {
      case "home": S.away = true; S.side.open = true; S.side.view = "inbox"; return;
      case "side": S.side.open = true; S.side.view = v.view; return;
      case "files": S.side.open = true; S.side.view = "files"; if (v.ws) { S.files.ws = v.ws; S.files.root = "ticket"; } return;
      case "panel": S.panel.open = true; S.panel.tab = v.tab; return;
      case "main": openTab({ id: "main", kind: "main" }); S.aux = false; S.mainAt = v.at || null; return;
      case "search": S.search.q = v.q ?? S.search.q; S.search.sel = v.sel || null; S.search.match = 0; S.searchScroll = true; openTab({ id: "search", kind: "search" }); return;
      case "file": openTab({ id: `f:${v.ws}:${v.path}`, kind: "file", ws: v.ws, path: v.path, mode: "rendered" }); return;
      case "sess": {
        const t = tk(v.t);
        if (!isSess(v.t)) {
          // A session opened before and changed since gets the divider; one never opened is new as a whole.
          S.divider = t.read > 0 && t.read < t.log.length ? { t: t.id, before: t.log[t.read].id, n: t.log.length - t.read } : null;
          S.scrollTo = null;
          S.scrollEnd = false;
          if (!v.to) { if (S.divider) S.scrollTo = S.divider.before; else S.scrollEnd = true; }
        }
        if (v.to) S.scrollTo = v.to;
        t.read = t.log.length;
        ensureLayout(t.id);
        openTab({ id: `t:${t.id}`, kind: "sess", t: t.id });
        S.focusT = t.id;
      }
    }
  }
  // Open (or focus) a pane in a Ticket's tab. One pane per kind for md/html/image/editor: a file of that kind that
  // already has a pane becomes a tab in it (or the active tab) instead of a new tile.
  function openPane(tid, kind, opts = {}) {
    const t = tk(tid);
    if (!t) { flash("Main 의 보고에는 세션 패널이 없습니다"); return; }
    if (!isSess(tid)) go({ v: "sess", t: tid });
    const L = ensureLayout(tid);
    const have = T.paneIds(L).map((id) => S.panes[id]).find((p) => p.kind === kind);
    if (have) {
      const l = T.leafOfPane(L, have.id);
      l.active = l.tabs.indexOf(have.id);
      L.focus = l.id;
      if (have.files && opts.file) { if (!have.files.includes(opts.file)) have.files.push(opts.file); have.file = opts.file; }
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
  }
  const kindOfPath = (p) => (/\.md$/i.test(p) ? "md" : /\.html?$/i.test(p) ? "html" : /\.(svg|png|jpe?g)$/i.test(p) ? "image" : "editor");
  // A report's file chip, or a file in a Ticket's tree: .md → document pane, .html → sandboxed preview,
  // images → image pane, anything else → editor. A chip needs the file to exist by now; the tree only lists what does.
  function openFile(tid, path, fromTree) {
    const F = filesApi();
    const t = tk(tid);
    if (!t) { flash("Main 의 보고에는 파일이 붙어 있지 않습니다"); return; }
    if (!fromTree && !(F && F.get(tid, path, S.now))) { flash(`${path} · ${hhmm(S.now)} 에는 이 Ticket 에 아직 없습니다`); return; }
    openPane(tid, kindOfPath(path), { file: path });
  }
  function openTerm(key, cmd) {
    S.panel.open = true;
    S.panel.tab = "terminal";
    S.termKey = key;
    const tm = termOf(key);
    if (cmd) tm.draft = cmd;
  }

  // ------------------------------------------------------------------ the scenario
  function runOp(op, input) {
    switch (op.op) {
      case "you-main": {
        const said = input ?? op.text;
        const m = { id: `m${S.seq++}`, k: "you", at: S.now, text: op.ctx ? `${op.ctx} — ${said}` : said, tickets: op.tickets };
        S.main.push(m);
        // Typing to Main means Main is on screen: its tab if it has one, else the secondary sidebar.
        if (op.file) S.asks[`f:${op.file.ws}:${op.file.path}`] = m.id;
        else showMain();
        break;
      }
      case "new": {
        const t = clone(D.fresh[op.id]);
        for (const e of t.log) e.id ||= `e${S.seq++}`;
        Object.assign(t, { status: t.status || "running", read: 0, touched: t.log.at(-1).at });
        S.tickets.push(t);
        log(hostOf(t), `${t.id} 생성 · ${t.ws ? wsOf(t.ws).name : "Recents"} · ${STATUS[t.status]}`);
        break;
      }
      case "main": S.main.push(Object.assign(clone(op.m), { id: op.m.id || `m${S.seq++}` })); break;
      case "add": addEntry(tk(op.t), clone(op.e)); break;
      case "inbox": pushInbox(op.t, op.e); break;
      case "behalf": behalf(op.t, op.e, op.opt, op.why, op.at); break;
      case "status": {
        const t = tk(op.t);
        t.status = op.s;
        if (op.fail) t.fail = true;
        log(hostOf(t), `${t.id} → ${STATUS[op.s]}${op.fail ? " (실패)" : ""}`);
        break;
      }
      case "answer": answer(op.t, op.e, op.opt != null ? { opt: op.opt } : { reply: input ?? op.reply }); break;
      case "say": say(op.t, input ?? op.text); break;
      case "pane": openPane(op.t, op.kind); break;
      case "file": openFile(op.t, op.file); break;
      case "mdmode": {
        const p = Object.values(S.panes).find((x) => x.t === op.t && x.kind === "md");
        if (p) { if (op.file && p.files.includes(op.file)) p.file = op.file; p.mode = op.mode || "source"; }
        break;
      }
      case "queue": S.queues[op.res] = { order: op.order.slice(), paused: false }; log(D.resources[op.res].host, `${op.res}: 대기열 ${op.order.join(" → ")}`); break;
      case "qorder": setWaiting(op.res, op.waiting); break;
      case "qpause": S.queues[op.res].paused = true; log(D.resources[op.res].host, `${op.res}: 멈춤 (Main 이 묻는 중)`); break;
      case "qgo": S.queues[op.res].paused = false; advance(op.res); break;
      case "qadvance": advance(op.res); break;
      case "qclear": delete S.queues[op.res]; break;
      case "usage": S.usage = op.v; break;
      case "sched": S.scheds.push(clone(op.s)); log("central", `일정 · ${op.s.what} · ${hhmm(op.s.at)}`); break;
      case "term": openTerm(op.t, op.cmd); break;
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
    logLen = -1;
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
  // An option either answers, sends the person to the composer (reply), or opens the terminal for a step only the
  // person can do (term) — that one answers nothing.
  function optAttr(tid, e, o, j) {
    if (o.term) return `data-act="term" data-t="${tid}" data-cmd="${esc(o.term)}"`;
    if (o.reply) return `data-act="reply" data-t="${tid}"`;
    return `data-act="answer" data-answer="${tid}:${e.id}:${j}"`;
  }
  function optionsHtml(tid, e, ctx = {}) {
    const n = e.next;
    const ans = n.answered;
    const ro = ctx.ro || (tid !== "main" && tk(tid).status === "ended" && !ans);
    const opts = n.options.map((o, j) => {
      const chosen = ans && ans.opt === j;
      const who = chosen ? `<span class="who-chose">${ans.by === "Main" ? `Main 이 대신 고름 · ${hhmm(ans.at)}` : `사람이 고름 · ${hhmm(ans.at)}`}</span>` : "";
      return `<div class="opt${chosen ? " chosen" : ""}${ans && !chosen ? " dim" : ""}" data-opt="${j}">
        <button class="opt-b" type="button" ${optAttr(tid, e, o, j)}${ans || ro ? " disabled" : ""}>${o.rec ? `<span class="rec">권장</span>` : ""}${tx(o.label)}</button>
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
    if (e.k === "sys") return e.kind || "멈춤";
    return e.next && e.next.overridden ? "Main 답 되돌림" : "질문";
  }
  function part(name, label, body, extra = "") {
    if (!body) return "";
    return `<section class="part" data-part="${name}"><h4>${label}</h4>${body.text ? `<p>${tx(body.text)}</p>` : ""}${body.pic ? pic(body.pic) : ""}${(body.pics || []).map(pic).join("")}${extra}</section>`;
  }
  // A report always ends the same way; ctx.ro (search preview) hides the actions that would change state.
  function reportHtml(tid, e, ctx = {}) {
    const diffBtn = e.changed && e.changed.diffButton && !ctx.ro && tid !== "main"
      ? `<button class="btn small" data-act="pane" data-kind="diff" data-t="${tid}" data-e="${e.id}">diff 열기</button>` : "";
    const chips = !ctx.ro && tid !== "main" && e.open && e.open.length
      ? `<span class="opens">${e.open.map((p) => H.fileChip(tid, p)).join("")}</span>` : "";
    const verified = e.verified ? part("verified", "확인한 명령", { pic: { type: "code", lines: e.verified.flatMap((v) => [`$ ${v.cmd}`, ...fill(v.out).split("\n")]) } }) : "";
    return `<article class="rep${ctx.main ? " in-main" : ""}${ctx.hit === e.id ? " hit" : ""}" data-entry="${e.id}" data-kind="${esc(e.kind)}">
      <header class="rep-h"><b>${esc(e.by)}</b><span class="tag k-${slug(e.kind)}">${esc(e.kind)}</span><span class="t">${hhmm(e.at)}</span></header>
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
    fileChip: (tid, path, label) => `<button class="fchip" type="button" data-act="openfile" data-t="${esc(tid)}" data-file="${esc(path)}" title="${esc(path)}">${icon("file")}${esc(label || String(path).split("/").pop())}</button>`,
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

  // ------------------------------------------------------------------ file contents (repo trees, Ticket files)
  function genCode(path, who) {
    if (D.code[path]) return fill(D.code[path].join("\n"));
    const base = path.split("/").pop().replace(/\.[a-z]+$/, "");
    if (/\.md$/.test(path)) return [`# ${base}`, "", `Written in ${who}.`, "", "- first point", "- second point"].join("\n");
    if (/\.html$/.test(path)) return ["<!doctype html>", `<title>${base}</title>`, "<!-- inline SVG, no CDN -->", "<svg viewBox=\"0 0 960 180\">…</svg>"].join("\n");
    return [`// ${path} · ${who}`, "", "// fake content for the prototype"].join("\n");
  }
  // A file on a repository's main branch.
  function repoText(ws, path) {
    const r = D.repo[ws] && D.repo[ws][path];
    if (Array.isArray(r)) return fill(r.join("\n"));
    if (r && r.from) { const F = filesApi(); const f = F && F.get(r.from, path, S.now); if (f) return f.text; }
    return genCode(path, ws);
  }
  function fileText(t, path) {
    const F = filesApi();
    const f = F && F.get(t.id, path, S.now);
    if (f) return f.text;
    if (D.code[path]) return genCode(path, t.id);
    if (t.ws && D.repo[t.ws] && path in D.repo[t.ws]) return repoText(t.ws, path);
    return genCode(path, t.id);
  }
  function diffOf(t) {
    if (D.diffs[t.id]) return D.diffs[t.id];
    const out = {};
    for (const f of t.files || []) out[f] = { add: fileText(t, f).split("\n").length, del: 0, hunks: [{ head: "@@ -0,0 +1 @@", lines: fileText(t, f).split("\n").map((l) => ["+", l]) }] };
    return out;
  }
  const prompt = (t) => (t ? `${workDir(t)}${t.branch ? ` (${t.branch})` : ""} $` : "~ $");
  function shell(t, cmd) {
    const c = cmd.trim();
    if (!c) return "";
    if (c === "pwd") return t ? workDir(t) : "/Users/devkade";
    if (c === "hf auth login") return "Open https://huggingface.co/login/device and enter KQ7M-2XHD\nWaiting for approval…\n✓ Logged in as devkade · token saved to ~/.cache/huggingface/token";
    if (!t) return `zsh: ${c.split(" ")[0]}: 이 시안의 셸은 pwd, hf auth login 만 압니다 (Ticket 을 고르면 git 도)`;
    if (c === "git status" || c === "git status -s") return (t.files || []).map((f) => ` M ${f}`).join("\n");
    if (c === "git diff --stat") return Object.entries(diffOf(t)).map(([f, x]) => ` ${f} | ${x.add + x.del}`).join("\n");
    if (/^npm (run )?test/.test(c)) return fill("✓ retries a 503 part with backoff ({worst})\n✓ gives up after {retry} retries and names the part\n3 passed");
    return `zsh: ${c.split(" ")[0]}: 이 시안의 셸은 pwd, git status, git diff --stat, npm test, hf auth login 만 압니다`;
  }
  // Every file a Ticket has by now: its folder (Recents) or its worktree (the repo plus what it added).
  function ticketPaths(t) {
    const F = filesApi();
    const out = new Set(t.ws ? Object.keys(D.repo[t.ws] || {}) : []);
    for (const p of F ? F.list(t.id, S.now) : []) out.add(p);
    for (const p of t.files || []) if (!(F && F.get(t.id, p, Infinity)) || F.get(t.id, p, S.now)) out.add(p);
    return [...out];
  }
  function markOf(t, path) {
    if (!t) return "";
    if (!t.ws || !(path in (D.repo[t.ws] || {}))) return (t.files || []).includes(path) || (filesApi() && filesApi().get(t.id, path, S.now)) ? "A" : "";
    return (t.files || []).includes(path) || (D.diffs[t.id] && D.diffs[t.id][path]) ? "M" : "";
  }

  // ------------------------------------------------------------------ pane content (diff, editor, md, html, image)
  const imgView = (text, path) => `<div class="imgv"><img alt="${esc(path)}" src="data:image/svg+xml;charset=utf-8,${encodeURIComponent(text)}"></div>`;
  function paneHtml(p, solo) {
    const t = tk(p.t);
    let body = "", foot = "";
    const F = filesApi();
    if (p.kind === "session") {
      const ended = t.status === "ended";
      const div = S.divider && S.divider.t === t.id ? S.divider : null;
      body = convHtml(t, { divider: div }) + styleFoot(t) + (ended
        ? `<div class="composer ended">끝난 Ticket · 읽기 전용. 이어서 하려면 Main 에게 새 일로 말해 주세요.</div>`
        : `<form class="composer" data-form="say" data-t="${t.id}"><div class="cbox"><input data-k="say-${t.id}" data-composer="${t.id}" value="${esc(S.drafts[t.id] || "")}" placeholder="${t.id} 의 Executor 에게…" autocomplete="off"><button class="btn" type="submit">보내기</button></div></form>`);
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
    let ftabs = "";
    if (p.kind === "md" || p.kind === "html" || p.kind === "image") {
      if (!p.files.includes(p.file)) p.file = p.files[0];
      const f = p.file && F ? F.get(t.id, p.file, S.now) : null;
      const text = f ? f.text : p.file ? fileText(t, p.file) : "";
      if (!p.file) body = `<p class="mute pad">아직 연 파일이 없습니다.</p>`;
      else if (p.kind === "md") { body = `<div class="mdwrap">${F.mdView(text, p.mode)}</div>`; foot = `<span>${esc(p.file)}</span>${f ? `<span>${hhmm(f.from)} 판</span>` : ""}`; }
      else if (p.kind === "html") { body = F.htmlView(text, p.file); foot = `<span>${esc(p.file)}</span><span>sandbox · 스크립트 없음</span>`; }
      else { body = imgView(text, p.file); foot = `<span>${esc(p.file)}</span>`; }
      if (p.files.length > 1) ftabs = `<div class="ftabs" role="tablist">${p.files.map((f2) => `<button role="tab" class="${f2 === p.file ? "on" : ""}" aria-selected="${f2 === p.file}" data-act="ftab" data-pane="${p.id}" data-file="${esc(f2)}" title="${esc(f2)}">${esc(f2.split("/").pop())}</button>`).join("")}</div>`;
    }
    const mdTog = p.kind === "md" ? mdToggle("mdmode", `data-pane="${p.id}"`, p.mode) : "";
    const head = solo && p.kind === "session" ? "" : `<div class="pane-h"><span class="kind">${KIND[p.kind]}</span><span class="bind">${esc(p.file || (p.kind === "session" ? t.id : t.worktree || workDir(t)))}</span>${mdTog}<button class="pb" data-act="close" data-pane="${p.id}" title="닫기" aria-label="닫기"${p.kind === "session" ? " hidden" : ""}>${icon("close")}</button></div>`;
    return `<section class="pane" data-pane="${p.id}" data-kind="${p.kind}">${head}${ftabs}<div class="pane-b">${body}</div>${foot ? `<div class="pane-f">${foot}</div>` : ""}</section>`;
  }
  const mdToggle = (actName, attrs, mode) => `<span class="seg" role="group" aria-label="문서 보기"><button data-act="${actName}" ${attrs} data-mode="rendered" aria-pressed="${mode !== "source"}">렌더</button><button data-act="${actName}" ${attrs} data-mode="source" aria-pressed="${mode === "source"}">원본</button></span>`;
  function nodeHtml(node, L, solo) {
    if (node.t === "leaf") {
      const tabs = node.tabs.length > 1 ? `<div class="tabs">${node.tabs.map((pid, i) => `<button class="${i === node.active ? "on" : ""}" data-act="tab" data-leaf="${node.id}" data-i="${i}">${KIND[S.panes[pid].kind]}</button>`).join("")}</div>` : "";
      return `<div class="slot${L.focus === node.id && !solo ? " focus" : ""}${solo ? " solo" : ""}" data-leaf="${node.id}">${tabs}${paneHtml(S.panes[node.tabs[node.active]], solo)}</div>`;
    }
    return `<div class="split ${node.dir}" data-split="${node.id}"><div class="cell" style="flex:${node.ratio} 1 0px">${nodeHtml(node.a, L)}</div><div class="gut" data-gut="${node.id}" title="끌어서 너비 조절"></div><div class="cell" style="flex:${1 - node.ratio} 1 0px">${nodeHtml(node.b, L)}</div></div>`;
  }

  // ------------------------------------------------------------------ render helpers
  function patch(el, html) {
    const a = document.activeElement;
    let key = null, s = 0, e = 0;
    if (a && el.contains(a) && a.dataset && a.dataset.k) { key = a.dataset.k; s = a.selectionStart; e = a.selectionEnd; }
    const scrolls = [...el.querySelectorAll("[data-scroll]")].map((n) => [n.dataset.scroll, n.scrollTop]);
    el.innerHTML = html;
    for (const [k, top] of scrolls) { const n = el.querySelector(`[data-scroll="${k}"]`); if (n) n.scrollTop = top; }
    if (key) { const n = el.querySelector(`[data-k="${key}"]`); if (n) { n.focus(); try { n.setSelectionRange(s, e); } catch { /* not a text field */ } } }
  }
  const dot = (t) => `<span class="dot s-${t.status}" title="${STATUS[t.status]}"></span>`;
  const statusTag = (t) => `<span class="tag s-${t.status}">${STATUS[t.status]}${t.fail ? " · 실패" : ""}</span>`;
  // The focused context the status bar describes: the active tab's Ticket or file, else the last Ticket looked at.
  function context() {
    const tab = activeTab();
    let t = tab && tab.kind === "sess" ? tk(tab.t) : null;
    const ws = tab && tab.kind === "file" ? tab.ws : null;
    if (!t && !ws && S.focusT) t = tk(S.focusT);
    if (t) return { t, host: hostOf(t), branch: t.branch || (t.ws ? wsOf(t.ws).base : "작업 폴더"), where: t.ws ? wsOf(t.ws).name : `Recents · ${t.id}` };
    if (ws) return { host: wsOf(ws).host, branch: wsOf(ws).base, where: wsOf(ws).name };
    return { host: "central", branch: "—", where: "Main" };
  }

  // ------------------------------------------------------------------ title bar and activity bar
  function renderTitle() {
    const mainTab = !!tabOf("main");
    const tog = (actName, ic, on, label, extra = "") => `<button class="tb${on ? " on" : ""}" data-act="${actName}" aria-pressed="${on}" title="${esc(label)}" aria-label="${esc(label)}"${extra}>${icon(ic)}</button>`;
    patch($("#title"), `<span class="brand">${icon("main")}<b>Pivot</b></span>
      <button class="tcmd" data-act="search" title="세션과 파일 검색 (⌘K)">${icon("search")}<span>세션 · 파일 검색</span><kbd>⌘K</kbd></button>
      <span class="tbs">
        ${tog("sidetog", S.pos === "left" ? "sideL" : "sideR", S.side.open, "기본 사이드바 보이기 · 숨기기")}
        ${tog("paneltog", "panel", S.panel.open, "아래 패널 보이기 · 숨기기")}
        <button class="tb main${S.aux || mainTab ? " on" : ""}" data-act="mainside" aria-pressed="${S.aux}" title="${mainTab ? "Main 을 본문 탭에서 오른쪽 사이드바로" : "Main 사이드바 보이기 · 숨기기 (Alt+M)"}">${icon(S.pos === "left" ? "sideR" : "sideL")}<span>Main</span></button>
        ${tog("swap", "swap", S.pos === "right", S.pos === "left" ? "기본 사이드바를 오른쪽으로" : "기본 사이드바를 왼쪽으로", ' data-swap')}
      </span>`);
  }
  function renderAct() {
    patch($("#act"), SIDE.map((v) => {
      const on = S.side.open && S.side.view === v.id;
      const badge = v.id === "inbox" && S.inbox.length ? `<span class="badge" data-count="inbox">${S.inbox.length}</span>` : "";
      return `<button class="act${on ? " on" : ""}" data-act="side" data-side="${v.id}" aria-pressed="${on}" title="${esc(v.label)}" aria-label="${esc(v.label)}">${icon(v.ic)}${badge}</button>`;
    }).join(""));
  }

  // ------------------------------------------------------------------ primary sidebar views
  function groupOf(i) {
    if (i.t === "main") return "main";
    const k = kindOf(findEntry(i.t, i.e) || {});
    if (k === "멈춤") return "stall";
    if (k === "Ready" || k === "결과") return "ready";
    return "question";
  }
  function inboxGroups() {
    const items = S.inbox.slice().sort((a, b) => a.since - b.since);
    return GROUPS.map((g) => ({ id: g.id, label: g.label, items: items.filter((i) => groupOf(i) === g.id) })).filter((g) => g.items.length);
  }
  // An Inbox item is an excerpt of the report (or stall) inside the session: clicking it opens that session there.
  function ibItem(i) {
    const main = i.t === "main";
    const e = findEntry(i.t, i.e);
    const t = main ? null : tk(i.t);
    const kind = main ? "질문" : kindOf(e);
    const lead = e.k === "report" ? e.lead : e.k === "sys" ? e.text : `${e.by || "Executor"} 가 물었고 Main 이 대신 답했던 질문입니다.`;
    const opts = e.next.options.map((o, j) => `<button class="ibo${o.rec ? " rec" : ""}" type="button" ${optAttr(i.t, e, o, j)} title="→ ${esc(fill(o.result))}">${tx(o.label)}</button>`).join("");
    return `<article class="ib${main ? " main" : ""}" data-item="${i.id}" data-t="${i.t}" data-e="${i.e}" title="누르면 ${main ? "Main" : `${i.t} 세션`}의 이 보고로">
      <div class="ib-h"><span class="tag k-${slug(kind)}">${esc(kind)}</span><b>${main ? "Main" : i.t}</b><span class="ib-t">${main ? "" : esc(t.title)}</span><span class="age">${age(S.now - i.since)}</span></div>
      <p class="ib-lead">${tx(lead)}</p><p class="ib-q">${tx(e.next.text)}</p><div class="ibos">${opts}</div></article>`;
  }
  function viewInbox() {
    const groups = inboxGroups();
    return groups.length
      ? groups.map((g) => `<section class="ibgrp" data-group="${g.id}"><h3>${esc(g.label)}</h3>${g.items.map(ibItem).join("")}</section>`).join("")
      : `<p class="side-empty">결정할 것이 없습니다</p>`;
  }
  function sessRow(t, recent) {
    const on = isSess(t.id) ? " on" : "";
    const u = unread(t) && !isSess(t.id);
    return `<button class="srow${recent ? " recent" : ""}${on}${u ? " unread" : ""}" data-act="open" data-t="${t.id}" data-status="${t.status}" data-unread="${u ? 1 : 0}">${dot(t)}<span class="id">${t.id}</span><span class="tt">${esc(t.title)}</span>${u ? `<span class="ud" title="안 읽은 것이 있음"></span>` : ""}<span class="age">${age(S.now - t.touched)}</span></button>`;
  }
  // ChatGPT-style list: workspace folders (= repositories) most recent first, then Recents (no repository).
  function viewSessions() {
    const sorted = (list) => list.slice().sort((a, b) => b.touched - a.touched);
    const last = (w) => Math.max(-1e9, ...S.tickets.filter((t) => t.ws === w.id).map((t) => t.touched));
    const folders = D.workspaces.slice().sort((a, b) => last(b) - last(a)).map((w) => {
      const open = !S.collapsed[w.id];
      const list = sorted(S.tickets.filter((t) => t.ws === w.id));
      return `<div class="folder" data-ws="${w.id}"><button class="fold" data-act="fold" data-ws="${w.id}" aria-expanded="${open}">${icon(open ? "chevD" : "chevR", "sm")}${icon("folder", "sm")}<span class="fname">${esc(w.name)}</span><span class="host" title="호스트 ${w.host} · 응답함"><i class="live"></i>${w.host}</span></button>
        ${open ? list.map((t) => sessRow(t)).join("") || `<p class="no-sess">세션 없음</p>` : ""}</div>`;
    }).join("");
    const recents = sorted(S.tickets.filter((t) => !t.ws)).map((t) => sessRow(t, true)).join("");
    return `<section class="sgrp"><h3>작업공간</h3>${folders}</section><section class="sgrp"><h3>Recents</h3><div id="sb-recents">${recents}</div></section>`;
  }
  // ---- Files: the repository's main tree or the focused Ticket's worktree, with what changed marked
  function filesSel() {
    if (S.files.ws) return S.files.ws;
    const ft = S.focusT && tk(S.focusT);
    if (ft) return ft.ws || `t:${ft.id}`;
    return D.workspaces[0].id;
  }
  function filesRoot() {
    const sel = filesSel();
    if (sel.startsWith("t:")) { const t = tk(sel.slice(2)); return { id: t.id, t, ws: null, kind: "ticket" }; }
    const ft = S.focusT && tk(S.focusT) && tk(S.focusT).ws === sel ? tk(S.focusT) : null;
    if (ft && S.files.root === "ticket") return { id: ft.id, t: ft, ws: sel, kind: "ticket", ft };
    return { id: sel, t: null, ws: sel, kind: "main", ft };
  }
  function treeOf(paths) {
    const root = { dirs: {}, files: [] };
    for (const p of paths) {
      const parts = p.split("/");
      let n = root;
      for (const d of parts.slice(0, -1)) n = n.dirs[d] ||= { dirs: {}, files: [] };
      n.files.push(p);
    }
    return root;
  }
  function treeHtml(n, depth, prefix, root) {
    const out = [];
    for (const d of Object.keys(n.dirs).sort()) {
      const key = `${root.id}:${prefix}${d}`;
      const open = !S.files.shut[key];
      out.push(`<button class="ft-row dir" data-act="fdir" data-dir="${esc(key)}" style="--d:${depth}" aria-expanded="${open}">${icon(open ? "chevD" : "chevR", "sm")}<span class="fn">${esc(d)}</span></button>`);
      if (open) out.push(treeHtml(n.dirs[d], depth + 1, `${prefix}${d}/`, root));
    }
    for (const p of n.files.sort()) {
      const m = markOf(root.t, p);
      out.push(`<button class="ft-row" data-act="fopen" data-root="${esc(root.id)}" data-path="${esc(p)}" style="--d:${depth}" title="${esc(p)}">${icon(kindOfPath(p) === "image" ? "image" : "file", "sm")}<span class="fn">${esc(p.split("/").pop())}</span>${m ? `<span class="fm m-${m}" title="${m === "A" ? "새 파일" : "바뀜"}">${m}</span>` : ""}</button>`);
    }
    return out.join("");
  }
  function viewFiles() {
    const r = filesRoot();
    const sel = filesSel();
    const ft = r.t || r.ft;
    const opts = D.workspaces.map((w) => `<option value="${w.id}"${sel === w.id ? " selected" : ""}>${esc(w.name)} · ${w.host}</option>`).join("")
      + (S.focusT && tk(S.focusT) && !tk(S.focusT).ws ? `<option value="t:${S.focusT}"${sel === `t:${S.focusT}` ? " selected" : ""}>${S.focusT} 작업 폴더 · central</option>` : "");
    const rootSeg = r.ws && r.ft ? `<span class="seg" role="group" aria-label="트리의 뿌리"><button data-act="froot" data-root="main" aria-pressed="${r.kind === "main"}">main</button><button data-act="froot" data-root="ticket" aria-pressed="${r.kind === "ticket"}">${r.ft.id} worktree</button></span>` : "";
    let paths = r.t ? ticketPaths(r.t) : Object.keys(D.repo[r.ws] || {});
    if (S.files.only && r.t) paths = paths.filter((p) => markOf(r.t, p));
    const tree = paths.length ? treeHtml(treeOf(paths), 0, "", r) : `<p class="side-empty">${S.files.only ? "바뀐 파일이 없습니다" : "파일이 없습니다"}</p>`;
    const sec = (id, label, body) => {
      const open = S.files.sec[id] !== false;
      return `<section class="fsec" data-fsec="${id}"><button class="fsec-h" data-act="fsec" data-sec="${id}" aria-expanded="${open}">${icon(open ? "chevD" : "chevR", "sm")}<span>${label}</span></button>${open ? `<div class="fsec-b">${body}</div>` : ""}</section>`;
    };
    let extra = "";
    if (ft) {
      const d = Object.entries(diffOf(ft));
      const changed = d.length ? d.map(([f, x]) => `<button class="fc-row" data-act="pane" data-kind="diff" data-t="${ft.id}" data-file="${esc(f)}" title="${esc(f)}"><span class="fn">${esc(f.split("/").pop())}</span><span class="dirn">${esc(f.split("/").slice(0, -1).join("/"))}</span><span class="n">+${x.add} −${x.del}</span></button>`).join("") : `<p class="side-empty">없음</p>`;
      const tl = ft.log.map((e) => `<button class="tl-row" data-act="open" data-t="${ft.id}" data-e="${e.id}"><span class="t">${hhmm(e.at)}</span><span class="k">${esc(tlKind(e))}</span><span class="x">${tx(tlText(e))}</span></button>`).join("");
      extra = sec("changed", `바뀐 파일 · ${ft.id}`, changed) + sec("timeline", `이 Ticket 의 타임라인 · ${ft.id}`, tl);
    }
    return `<div class="files" data-root="${esc(r.id)}"><div class="files-h"><select id="files-ws" data-k="files-ws" aria-label="작업공간">${opts}</select>${rootSeg}
      ${r.t ? `<button class="chipbtn" data-act="fonly" aria-pressed="${S.files.only}">바뀐 것만</button>` : ""}</div>
      <div class="ftree" data-scroll="ftree">${tree}</div>${extra}</div>`;
  }
  const tlKind = (e) => (e.k === "report" ? e.kind : { main: "Main", you: "나", exec: "Executor", run: "실행", sys: "시스템", ask: "질문" }[e.k] || e.k);
  function tlText(e) {
    if (e.k === "report") return e.lead;
    if (e.k === "run") { const a = (e.steps || []).filter((s) => s.kind === "assistant").pop(); return a ? a.text : `도구 ${(e.steps || []).filter((s) => s.kind === "tool_call").length}번`; }
    return e.text || (e.next && e.next.text) || "";
  }
  // ---- Schedule & watches
  function viewSched() {
    const once = S.scheds.filter((s) => s.kind === "once" && s.at > S.now).sort((a, b) => a.at - b.at);
    const rep = S.scheds.filter((s) => s.kind === "repeat");
    const row = (s, ic, main, sub) => `<div class="srow2" data-sched="${s.id}">${icon(ic, "sm")}<div><b>${tx(main)}</b><span>${sub}</span></div></div>`;
    const last = (l) => (l ? `지난번 ${hhmm(l.at)} · ${l.ok ? "✓" : "✗"} ${tx(l.text)}` : "아직 돈 적 없음");
    return `<section class="sgrp"><h3>한 번</h3>${once.map((s) => row(s, "once", s.what, `${hhmm(s.at)} · ${tx(s.by)}`)).join("") || `<p class="side-empty">없음</p>`}</section>
      <section class="sgrp"><h3>되풀이</h3>${rep.map((s) => row(s, "repeat", s.what, `${tx(s.rule)} · 다음 ${hhmm(s.next)}<br>${last(s.last)}`)).join("")}</section>
      <section class="sgrp"><h3>감시</h3>${D.watches.map((w) => { const at = S.now - (S.now % w.every); return row(w, "eye", w.what, `${tx(w.how)}<br>지난 확인 ${hhmm(at)} · ${tx(w.last)}`); }).join("")}</section>`;
  }
  // ---- Hosts
  function viewHosts() {
    const hosts = D.hosts.map((h) => {
      const run = S.tickets.filter((t) => hostOf(t) === h.id && ["running", "blocked", "waiting"].includes(t.status));
      const busy = run.filter((t) => t.status === "running").length;
      return `<div class="hostcard" data-host="${h.id}"><div class="hc-h"><i class="live"></i><b>${h.id}</b><span>${esc(h.where)}</span></div>
        <p class="hc-load">부하 ${(h.load[0] + h.load[1] * busy).toFixed(2)} · 메모리 ${h.mem + busy * 6}%</p>
        ${run.map((t) => sessRow(t, true)).join("") || `<p class="side-empty">돌고 있는 Ticket 없음</p>`}</div>`;
    }).join("");
    const drops = D.drops.map((d) => `<div class="drop"><span class="t">${hhmm(d.from)}–${hhmm(d.to).replace(/^.* /, "")}</span><b>${d.host}</b><span>${esc(d.why)}</span></div>`).join("");
    return `<section class="sgrp">${hosts}</section><section class="sgrp" data-usage><h3>모델 사용량</h3><p class="hc-load">5시간 창 ${S.usage}% · 알림 기준 ${D.usageWarn}%</p></section><section class="sgrp"><h3>끊김 기록</h3>${drops}</section>`;
  }
  function renderSide() {
    if (!S.side.open) { if ($("#side").innerHTML) $("#side").innerHTML = ""; return; }
    const v = SIDE.find((x) => x.id === S.side.view);
    const body = { inbox: viewInbox, sessions: viewSessions, files: viewFiles, sched: viewSched, hosts: viewHosts }[v.id]();
    patch($("#side"), `<div class="side-h"><h2>${esc(v.label)}</h2></div><div class="side-b" data-scroll="side-${v.id}" data-side-view="${v.id}">${body}</div>`);
  }

  // ------------------------------------------------------------------ body: tabs and the active one
  function tabLabel(tab) {
    if (tab.kind === "sess") { const t = tk(tab.t); return `${dot(t)}<span class="tl-id">${t.id}</span><span class="tl-t">${esc(t.title)}</span>`; }
    if (tab.kind === "main") return `${icon("main", "sm")}<span class="tl-id">Main</span>`;
    if (tab.kind === "search") return `${icon("search", "sm")}<span class="tl-id">검색</span>`;
    return `${icon(kindOfPath(tab.path) === "image" ? "image" : "file", "sm")}<span class="tl-id">${esc(tab.path.split("/").pop())}</span><span class="tl-t">${esc(wsOf(tab.ws).name)}</span>`;
  }
  function renderTabs() {
    patch($("#tabs"), S.tabs.map((tab) => `<div class="btab${tab.id === S.active ? " on" : ""}" data-tab="${esc(tab.id)}" role="tab" aria-selected="${tab.id === S.active}"><button class="btab-go" data-act="tabgo" data-tab="${esc(tab.id)}">${tabLabel(tab)}</button><button class="btab-x" data-act="tabx" data-tab="${esc(tab.id)}" aria-label="탭 닫기">${icon("close")}</button></div>`).join(""));
  }
  function renderBody() {
    renderTabs();
    const tab = activeTab();
    if (!tab) {
      patch($("#view"), `<div class="empty-body" data-view="none">${icon("main", "big")}<p><kbd>⌘K</kbd> 검색 · <kbd>Alt+M</kbd> Main</p></div>`);
      return;
    }
    if (tab.kind === "sess") renderSess(tk(tab.t));
    else if (tab.kind === "main") renderMainPage();
    else if (tab.kind === "search") renderSearch();
    else renderFileTab(tab);
  }
  function renderSess(t) {
    const L = ensureLayout(t.id);
    const solo = T.leaves(L.root).length === 1;
    const tools = ["diff", "editor"].filter((k) => k !== "editor" || (t.files || []).length).map((k) => `<button class="btn small ghost" data-act="pane" data-kind="${k}" data-t="${t.id}">${KIND[k]}</button>`).join("");
    const seg = `<span class="seg" role="group" aria-label="세션 표시 방식">${STYLES.map((k) => `<button data-act="style" data-style="${k}" aria-pressed="${S.style === k}">${esc(styleLabel(k))}</button>`).join("")}</span>`;
    patch($("#view"), `<div class="sv" data-view="sess" data-t="${t.id}">
      <div class="sv-bar"><b class="tid">${t.id}</b><span class="ttl">${esc(t.title)}</span>${statusTag(t)}<span class="k">${t.ws ? esc(wsOf(t.ws).name) : "Recents"}</span>
        <span class="tools">${seg}<button class="btn small ghost" data-act="filesfor" data-t="${t.id}">파일</button>${tools}<button class="btn small ghost" data-act="termfor" data-t="${t.id}">터미널</button></span></div>
      <div id="tiles" class="${solo ? "solo" : ""}">${nodeHtml(L.root, L, solo)}</div></div>`);
  }
  // A file from a repository's main branch: read-only, opened by type, and the place to ask about it.
  function renderFileTab(tab) {
    const F = filesApi();
    const text = repoText(tab.ws, tab.path);
    const k = kindOfPath(tab.path);
    const ctx = D.repoCtx[`${tab.ws}:${tab.path}`] || null;
    let body;
    if (k === "md") body = `<div class="mdwrap">${F.mdView(text, tab.mode)}</div>`;
    else if (k === "html") body = F.htmlView(text, tab.path);
    else if (k === "image") body = imgView(text, tab.path);
    else body = `<pre class="code" data-scroll="code-${esc(tab.id)}">${text.split("\n").map((l, i) => `<span class="cl${ctx && i + 1 >= ctx.from && i + 1 <= ctx.to ? " sel" : ""}"><i>${i + 1}</i>${esc(l) || " "}</span>`).join("")}</pre>`;
    const crumbs = [wsOf(tab.ws).name, ...tab.path.split("/")].map(esc).join(`<span class="sep">/</span>`);
    const sentId = S.asks[tab.id];
    const sent = sentId ? S.main.find((m) => m.id === sentId) : null;
    const after = sent ? `<p class="ask-sent">Main 에게 보냄 · ${hhmm(sent.at)}${(sent.tickets || []).map((x) => ` <button class="chip" data-act="open" data-t="${x}">${x}</button>`).join("")}</p>` : "";
    const where = ctx ? `${tab.path} · ${ctx.label}` : tab.path;
    patch($("#view"), `<div class="ftab" data-view="file" data-ws="${tab.ws}" data-path="${esc(tab.path)}">
      <div class="fbar"><span class="crumbs">${crumbs}</span><span class="ro">main · 읽기 전용</span>${k === "md" ? mdToggle("fmode", `data-tab="${esc(tab.id)}"`, tab.mode) : ""}</div>
      <div class="fbody k-${k}">${body}</div>
      <form class="askbar" data-form="ask" data-ws="${tab.ws}" data-tab="${esc(tab.id)}"><span class="ctx" title="Main 이 함께 받는 위치">${esc(where)}</span><div class="cbox"><input data-ask="${tab.ws}" data-k="ask-${esc(tab.id)}" value="${esc(S.askDrafts[tab.id] || "")}" placeholder="이 파일로 Main 에게…" autocomplete="off"><button class="btn" type="submit">보내기</button></div>${after}</form></div>`);
  }

  // ------------------------------------------------------------------ search (a body tab)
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
    let preview = `<div class="preview"><p class="mute pad">${q ? "그 말이 나온 세션이 없습니다." : "세션에 쓴 말, 실행 안의 명령과 출력, 끝난 Ticket 까지 찾습니다."}</p></div>`;
    if (sel) {
      const t = sel.t;
      const m = Math.min(f.match, Math.max(0, sel.hits.length - 1));
      const hit = sel.hits[m];
      preview = `<div class="preview" data-preview="${t.id}"><div class="ph"><b class="mono">${t.id}</b><span>${esc(t.title)}</span>${statusTag(t)}<span class="nav">찾은 곳 <b data-match>${sel.hits.length ? m + 1 : 0}</b> / ${sel.hits.length}<button data-act="mprev" aria-label="이전">↑</button><button data-act="mnext" aria-label="다음">↓</button></span></div>
        <div class="pl">${convHtml(t, { ro: true, hit })}</div>
        <div class="pf"><button class="btn" data-act="open" data-t="${t.id}" data-e="${hit || ""}">이 위치에서 세션 열기${t.status === "ended" ? " (읽기 전용)" : ""}</button></div></div>`;
    }
    patch($("#view"), `<div class="search" data-view="search">
      <label class="sq">${icon("search")}<input data-k="sq" id="sq" value="${esc(f.q)}" placeholder="말한 것, 파일 이름, 명령…" autocomplete="off"><span class="count" data-count="search">${res.length} 세션 · ${nMatch} 군데</span></label>
      <div class="sbody"><div class="results" data-scroll="res">${groups.map((g) => `<h3>${esc(g.name)}</h3>${g.list.map((r) => `<button class="res${r.t.id === f.sel ? " on" : ""}" data-act="rsel" data-t="${r.t.id}"><span class="r1"><span class="tid">${r.t.id}</span><span>${esc(r.t.title)}</span><span class="when">${hhmm(r.t.touched)}</span></span><span class="snip">${snippet(r, q)}</span></button>`).join("")}`).join("")}</div>${preview}</div></div>`);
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

  // ------------------------------------------------------------------ Main (secondary sidebar or a body tab)
  let mainLen = -1;
  function mainRows() {
    const made = (m) => m.tickets && m.tickets.length ? `<span class="made">${m.tickets.map((x) => `<button class="chip" data-act="open" data-t="${x}">${x}</button>`).join(" ")}</span>` : "";
    const rows = S.main.map((m) => {
      if (m.k === "you") return `<div class="msg-you" data-m="${m.id}"><span class="w">나 · ${hhmm(m.at)}</span>${tx(m.text)}${made(m)}</div>`;
      if (m.k === "text") return `<div class="msg-main" data-m="${m.id}"><span class="w">Main · ${hhmm(m.at)}</span>${tx(m.text)}${made(m)}</div>`;
      if (m.k === "report") return reportHtml("main", m, { main: true });
      if (m.k === "behalf") {
        const e = findEntry(m.t, m.e);
        const t = tk(m.t);
        const opt = e.next.answered ? e.next.answered.opt : e.next.overridden ? e.next.overridden.opt : 0;
        const why = e.next.answered ? e.next.answered.why : e.next.overridden ? e.next.overridden.why : "";
        const tail = m.overridden ? `<span class="over">되돌림 · ${hhmm(m.overridden)} → Inbox</span>` : t.status === "ended" ? `<span class="mute">(${m.t} 끝남)</span>` : `<button class="link" data-act="override" data-m="${m.id}">Override</button>`;
        return `<div class="behalf" data-behalf="${m.t}" data-m="${m.id}"><span class="cap">Main 이 대신 답함 · ${m.t} · ${hhmm(m.at)}</span>“${tx(e.next.text)}” → <b>${tx(e.next.options[opt].label)}</b>. ${tx(why)}. ${tail} <button class="link" data-act="open" data-t="${m.t}" data-e="${m.e}">세션에서</button></div>`;
      }
      return "";
    }).join("");
    return rows || `<p class="mute mempty">아직 Main 에게 한 말이 없습니다.</p>`;
  }
  const mainForm = () => `<form class="mbox" data-form="main"><label><input data-k="main-in" id="main-in" value="${esc(S.mainDraft)}" placeholder="Main 에게: 새 일, 여러 Ticket 에 걸친 질문…" autocomplete="off"><kbd>Alt+M</kbd></label></form>`;
  // New lines in Main: show the first new one from its top (a long report stays readable from its start).
  function scrollMain(root) {
    const lg = root && root.querySelector(".mlog");
    if (!lg) return;
    if (S.mainAt) {
      const target = lg.querySelector(`[data-entry="${S.mainAt}"], [data-m="${S.mainAt}"]`);
      S.mainAt = null;
      if (target) { lg.scrollTop = target.offsetTop - 8; mainLen = S.main.length; return; }
    }
    if (S.main.length > mainLen || mainLen < 0) {
      if (mainLen < 0) mainLen = Math.max(0, S.main.length - 1);
      const m0 = S.main[mainLen];
      const first = m0 && lg.querySelector(`[data-m="${m0.id}"], [data-entry="${m0.id}"]`);
      lg.scrollTop = first ? first.offsetTop - 8 : lg.scrollHeight;
    }
    mainLen = S.main.length;
  }
  function renderAux() {
    const el = $("#aux");
    if (!S.aux) { if (el.innerHTML) el.innerHTML = ""; return; }
    patch(el, `<div class="mh"><h2>Main</h2><span class="pill"><i></i>듣는 중</span><span class="mh-tools"><button class="tb" data-act="mainpage" title="본문 탭으로 열기" aria-label="본문 탭으로 열기">${icon("tab")}</button><button class="tb" data-act="auxx" title="접기" aria-label="Main 접기">${icon("close")}</button></span></div>
      <div class="mlog" data-scroll="mlog">${mainRows()}</div>${mainForm()}`);
    scrollMain(el);
  }
  function renderMainPage() {
    patch($("#view"), `<div class="mainpage" data-view="main">
      <div class="mh"><h2>Main</h2><span class="pill"><i></i>듣는 중</span></div>
      <div class="mlog" data-scroll="mlog-page">${mainRows()}</div>${mainForm()}</div>`);
    scrollMain($("#view"));
  }

  // ------------------------------------------------------------------ bottom panel: Terminal · Queue · Logs · Checks
  let logLen = -1;
  function termOf(key) {
    if (!S.term[key]) {
      const t = tk(key);
      S.term[key] = { hist: t ? `${prompt(t)} git status -s\n${(t.files || []).slice(0, 2).map((f) => ` M ${f}`).join("\n")}` : "", draft: "" };
    }
    return S.term[key];
  }
  function panelTerminal() {
    const ctx = context();
    const key = S.termKey && (S.termKey === "central" || tk(S.termKey)) ? S.termKey : ctx.t ? ctx.t.id : "central";
    const t = tk(key);
    const tm = termOf(key);
    return `<div class="term" data-term-key="${key}"><div class="term-h">${icon("terminal", "sm")}<b>${t ? `${t.id} · ${hostOf(t)}` : "central"}</b><span>${esc(t ? workDir(t) : "~")}</span></div><pre data-scroll="term-${key}">${esc(tm.hist)}</pre><label><span>${esc(prompt(t))}</span><input data-term="${key}" data-k="term-${key}" value="${esc(tm.draft)}" aria-label="터미널 입력" autocomplete="off" spellcheck="false"></label></div>`;
  }
  function qItem(res, q, id, i) {
    const t = tk(id);
    const prev = q.order[i - 1] ? tk(q.order[i - 1]) : null;
    const st = t.status === "queued" ? "wait" : t.status === "ended" ? (t.fail ? "fail" : "done") : "run";
    const state = { wait: `${prev ? `${prev.short} 다음` : "맨 앞"}`, fail: "실패", done: "통과", run: STATUS[t.status] }[st];
    const ic = { wait: "grip", fail: "close", done: "check", run: "play" }[st];
    const acts = st === "wait" ? `<span class="qacts"><button data-act="qup" data-res="${res}" data-t="${id}" title="우선 (맨 앞으로)" aria-label="우선">${icon("up")}</button><button data-act="qnow" data-res="${res}" data-t="${id}" title="지금 시작" aria-label="지금 시작">${icon("play")}</button><button data-act="qcancel" data-res="${res}" data-t="${id}" title="취소" aria-label="취소">${icon("close")}</button></span>` : "";
    return `<li class="qitem st-${st}" data-t="${id}" data-res="${res}">${st === "wait" ? `<span class="qgrip" title="끌어서 순서 바꾸기">${icon("grip")}</span>` : `<span class="qic">${icon(ic)}</span>`}<button class="qname" data-act="open" data-t="${id}"><b>${esc(t.short)}</b><span class="id">${id}</span></button><span class="qst">${esc(state)}</span>${acts}</li>`;
  }
  function panelQueue() {
    const list = Object.entries(S.queues);
    if (!list.length) return `<p class="pempty">대기열이 없습니다</p>`;
    return list.map(([res, q]) => {
      const r = D.resources[res];
      const paused = q.paused && !runningOf(q);
      return `<div class="qres" data-res="${res}"><div class="qhead"><b>${res}</b><span>${r.host} · ${esc(r.note)}</span>${paused ? `<span class="tag k-stall">${icon("pause", "sm")}멈춤 · Main 이 묻는 중</span>` : ""}</div>
        <ol class="qline">${q.order.map((id, i) => qItem(res, q, id, i)).join("")}</ol></div>`;
    }).join("");
  }
  function panelLogs() {
    return `<pre class="logs" data-scroll="logs">${S.logs.map((l) => `<span class="lg"><i>${hhmm(l.at)}</i><b>${esc(l.host)}</b>${esc(l.text)}</span>`).join("")}</pre>`;
  }
  // Failing done checks: a Ticket's own check that does not pass at this minute.
  function panelChecks() {
    const live = D.checks.filter((c) => tk(c.t) && c.from <= S.now && (c.until == null || S.now < c.until));
    if (!live.length) return `<p class="pempty">실패한 완료 검사가 없습니다</p>`;
    return `<div class="checks">${live.map((c) => `<div class="ck" data-check="${c.t}"><span class="qic">${icon("close")}</span><button class="chip" data-act="open" data-t="${c.t}">${c.t}</button><code>${esc(c.cmd)}</code><span class="ck-out">${esc(c.out)}</span><span class="t">${hhmm(c.from)} 부터</span></div>`).join("")}</div>`;
  }
  function renderPanel() {
    const el = $("#panel");
    if (!S.panel.open) { if (el.innerHTML) el.innerHTML = ""; return; }
    const body = { terminal: panelTerminal, queue: panelQueue, logs: panelLogs, checks: panelChecks }[S.panel.tab]();
    patch(el, `<div class="ptabs" role="tablist">${PTABS.map((p) => `<button role="tab" data-act="ptab" data-ptab="${p.id}" aria-selected="${S.panel.tab === p.id}" class="${S.panel.tab === p.id ? "on" : ""}">${p.label}</button>`).join("")}<button class="tb px" data-act="paneltog" aria-label="패널 닫기" title="패널 닫기">${icon("close")}</button></div><div class="pbody" data-ptab-body="${S.panel.tab}">${body}</div>`);
    const lg = el.querySelector(".logs");
    if (lg && S.logs.length !== logLen) { lg.scrollTop = lg.scrollHeight; logLen = S.logs.length; }
    const pre = el.querySelector(".term pre");
    if (pre) pre.scrollTop = pre.scrollHeight;
  }

  // ------------------------------------------------------------------ status bar
  // Three segments always (host, branch, running); one more only for something that needs attention.
  function segments() {
    const c = context();
    const running = S.tickets.filter((t) => t.status === "running").length;
    const segs = [
      { id: "host", ic: "hosts", text: c.host, title: `호스트 ${c.host} · ${c.where}` },
      { id: "branch", ic: "branch", text: c.branch, title: `${c.where} · ${c.branch}` },
      { id: "running", ic: "play", text: `실행 ${running}`, title: "실행 중인 Ticket" },
    ];
    for (const [res, q] of Object.entries(S.queues)) {
      if (!waitingOf(q).length) continue;
      const pos = q.order.length - waitingOf(q).length;
      segs.push({ id: "queue", ic: "queue", text: `${res} ${pos}/${q.order.length}${q.paused && !runningOf(q) ? " · 멈춤" : ""}`, title: `${res} 대기열`, res });
    }
    const once = S.scheds.filter((s) => s.kind === "once" && s.at > S.now).sort((a, b) => a.at - b.at)[0];
    if (once) segs.push({ id: "sched", ic: "clock", text: `${hhmm(once.at)} ${once.short}`, title: `다음 예약 · ${fill(once.what)}` });
    if (S.usage >= D.usageWarn) segs.push({ id: "usage", ic: "gauge", text: `사용량 ${S.usage}%`, title: "모델 사용량 (5시간 창)" });
    return segs;
  }
  function renderStatus() {
    patch($("#status"), segments().map((s) => `<button class="seg-b" data-act="seg" data-seg="${s.id}"${s.res ? ` data-res="${s.res}"` : ""} title="${esc(s.title)}">${icon(s.ic, "sm")}<span>${esc(s.text)}</span></button>`).join(""));
  }
  const SEG_GO = {
    host: () => go({ v: "side", view: "hosts" }), usage: () => go({ v: "side", view: "hosts" }),
    branch: () => { S.files.ws = null; S.files.root = "ticket"; go({ v: "side", view: "files" }); },
    running: () => go({ v: "side", view: "sessions" }), queue: () => go({ v: "panel", tab: "queue" }),
    sched: () => go({ v: "side", view: "sched" }),
  };

  // ------------------------------------------------------------------ the scenario player strip (not product UI)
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
      <button class="btn" data-act="prev" ${S.step === 0 ? "disabled" : ""} aria-label="이전 단계">‹</button>
      <span class="scn-n" data-step-id="${st.id}">${S.step + 1}/${D.steps.length}</span>
      <button class="btn next" data-act="next" ${nx ? "" : "disabled"}>다음 ›</button>
      <select data-k="stepsel" id="stepsel" aria-label="단계 고르기">${opts}</select>
    </div>
    <div class="scn-cap"><span id="caption"><b class="who">${esc(st.who)}</b>${esc(st.caption)}</span></div>
    <div class="scn-next">${nx ? `다음 ${hhmm(nx.at)} · <span class="who">${esc(nx.who)}</span>${esc(nx.caption)}${nx.person ? ` <span class="hint">· 노란 테두리를 직접 누르거나 다음</span>` : ""}` : "시나리오 끝. ‹ 나 단계 목록으로 아무 단계에나 돌아갈 수 있습니다."}</div>`);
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
  }
  // The next person step's words wait in the box they will be typed into.
  function prefill() {
    const nx = D.steps[S.step + 1];
    if (!nx || !nx.person) return;
    if (nx.key === "main" && S.prefMain !== S.step) { S.mainDraft = nx.ops[0].text; S.prefMain = S.step; }
    if (nx.draft && nx.key.startsWith("say:") && S.prefSay !== S.step) { const tid = nx.key.slice(4); if (!S.drafts[tid]) S.drafts[tid] = nx.draft; S.prefSay = S.step; }
    if (nx.draft && nx.key.startsWith("ask:") && S.prefAsk !== S.step) { const f = nx.ops[0].file; S.askDrafts[`f:${f.ws}:${f.path}`] = nx.draft; S.prefAsk = S.step; }
  }
  function afterRender() {
    const tab = activeTab();
    if (tab && tab.kind === "sess") {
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
    prefill();
    renderTitle();
    renderAct();
    renderSide();
    renderBody();
    renderPanel();
    renderAux();
    renderStatus();
    renderScn();
    afterRender();
    tagToggles();
    marks();
    cue();
    document.title = `${S.inbox.length ? `(${S.inbox.length}) ` : ""}Pivot 콘솔 v13`;
    const b = document.body.dataset;
    const tab = activeTab();
    b.view = tab ? tab.kind : "none";
    b.side = S.side.open ? "1" : "0";
    b.aux = S.aux ? "1" : "0";
    b.panel = S.panel.open ? "1" : "0";
    b.pos = S.pos;
  }

  function flash(msg) {
    const f = $("#flash");
    f.textContent = msg;
    f.classList.add("on");
    clearTimeout(flash.t);
    flash.t = setTimeout(() => f.classList.remove("on"), 2600);
  }
  function setStyle(x) {
    if (!STYLES.includes(x) || x === S.style) return;
    S.style = style = x;
    render();
    syncUrl();
  }
  // Main lives in the secondary sidebar unless the person opened it as a body tab; never in both.
  function showMain() {
    if (tabOf("main")) { S.active = "main"; S.away = false; }
    else S.aux = true;
    if (S.aux && narrow()) S.side.open = false;
  }
  // The title bar's Main: shows Main where it lives; pressed again, the tab goes back to the sidebar or the sidebar folds.
  function toggleMainSide() {
    if (tabOf("main")) {
      if (S.active === "main" && !S.away) { closeTab("main"); S.aux = true; }
      else showMain();
    } else S.aux = !S.aux;
    if (S.aux && narrow()) S.side.open = false;
    render();
    const i = $("#main-in");
    if (i && (S.aux || S.active === "main")) i.focus();
  }
  function focusMain() {
    showMain();
    render();
    const i = $("#main-in");
    if (i) i.focus();
  }
  function openMainAt(eid) {
    if (tabOf("main")) go({ v: "main", at: eid });
    else { showMain(); S.mainAt = eid; }
  }
  function askMain(text) {
    S.main.push({ id: `m${S.seq++}`, k: "you", at: S.now, text });
    const id = (text.match(/T-\d+/i) || [])[0];
    const t = id && tk(id.toUpperCase());
    let reply;
    if (t) reply = t.status === "ended" ? `${t.id} 는 끝났습니다: ${t.log.at(-1).text || ""}` : itemsOf(t.id).length ? `${t.id} 는 사람을 기다립니다: “${fill(findEntry(t.id, itemsOf(t.id)[0].e).next.text)}” Inbox 에 있습니다.` : `${t.id} 는 ${STATUS[t.status]}입니다. 마지막 줄 ${hhmm(t.touched)}.`;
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
  function sideClick(v) {
    if (S.side.open && S.side.view === v) { S.side.open = false; render(); return; }
    act(`side:${v}`, null, () => { S.side.open = true; S.side.view = v; if (narrow()) S.aux = false; });
  }
  // The new order of a resource's waiting Tickets, from the person's drag or a button.
  function reorder(res, waiting) {
    act(`qorder:${res}:${waiting.join(",")}`, null, () => setWaiting(res, waiting));
  }

  // ------------------------------------------------------------------ events
  document.addEventListener("click", (ev) => {
    if (qdrag && qdrag.moved) return; // a drag that ends on a button is not a click
    const b = ev.target.closest("[data-act]");
    if (!b) {
      const c = ev.target.closest(".ib[data-item]");
      if (c) {
        if (c.dataset.t === "main") act("openmain", null, () => openMainAt(c.dataset.e));
        else openFrom(c.dataset.t, c.dataset.e);
      }
      return;
    }
    if (b.disabled) return;
    const a = b.dataset.act, tid = b.dataset.t;
    switch (a) {
      case "side": sideClick(b.dataset.side); break;
      case "sidetog": S.side.open = !S.side.open; if (S.side.open && narrow()) S.aux = false; render(); break;
      case "paneltog": act(`panel:${S.panel.open ? "close" : "open"}`, null, () => { S.panel.open = !S.panel.open; }); break;
      case "mainside": toggleMainSide(); break;
      case "auxx": S.aux = false; render(); break;
      case "swap": S.pos = S.pos === "left" ? "right" : "left"; render(); break;
      case "search": goSearch(); break;
      case "seg": act(`status:${b.dataset.seg}`, null, SEG_GO[b.dataset.seg]); break;
      case "ptab": act(`panel:${b.dataset.ptab}`, null, () => { S.panel.tab = b.dataset.ptab; }); break;
      case "tabgo": {
        const tab = tabOf(b.dataset.tab);
        if (!tab) break;
        if (tab.kind === "sess") openFrom(tab.t, null);
        else { S.active = tab.id; S.away = false; render(); }
        break;
      }
      case "tabx": closeTab(b.dataset.tab); render(); break;
      case "fold": S.collapsed[b.dataset.ws] = !S.collapsed[b.dataset.ws]; render(); break;
      case "open": openFrom(tid, b.dataset.e || null); break;
      case "openmain": act("openmain", null, () => openMainAt(b.dataset.e || null)); break;
      case "mainpage": act("mainpage", null, () => go({ v: "main" })); break;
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
        if (tid === "main") { focusMain(); break; }
        if (!isSess(tid)) { go({ v: "sess", t: tid }); render(); }
        const inp = $(`[data-composer="${tid}"]`);
        if (inp) inp.focus();
        break;
      }
      case "term": act(`term:${tid}`, null, () => openTerm(tid, b.dataset.cmd)); break;
      case "termfor": openTerm(tid, null); render(); break;
      case "filesfor": { const t = tk(tid); S.files.ws = t.ws || `t:${tid}`; S.files.root = "ticket"; S.focusT = tid; act("side:files", null, () => go({ v: "side", view: "files" })); break; }
      case "override": override(b.dataset.m); render(); break;
      case "pane": act(`pane:${tid}:${b.dataset.kind}`, null, () => openPane(tid, b.dataset.kind, b.dataset.file ? { file: b.dataset.file } : {})); break;
      case "file": openPane(tid, "editor", { file: b.dataset.file }); render(); break;
      case "openfile": act(`file:${tid}:${b.dataset.file}`, null, () => openFile(tid, b.dataset.file)); break;
      case "fopen": {
        const root = b.dataset.root, path = b.dataset.path;
        act(`fopen:${root}:${path}`, null, () => (tk(root) ? openFile(root, path, true) : go({ v: "file", ws: root, path })));
        break;
      }
      case "fdir": S.files.shut[b.dataset.dir] = !S.files.shut[b.dataset.dir]; render(); break;
      case "froot": S.files.root = b.dataset.root; render(); break;
      case "fonly": S.files.only = !S.files.only; render(); break;
      case "fsec": S.files.sec[b.dataset.sec] = S.files.sec[b.dataset.sec] === false; render(); break;
      case "fmode": { const tab = tabOf(b.dataset.tab); if (tab) tab.mode = b.dataset.mode; render(); break; }
      case "mdmode": {
        const pid = b.dataset.pane, mode = b.dataset.mode;
        act("mdmode", null, () => { const p = S.panes[pid]; if (p && mode) p.mode = mode; });
        break;
      }
      case "qup": { const q = qOf(b.dataset.res); const w = waitingOf(q).filter((x) => x !== tid); reorder(b.dataset.res, [tid, ...w]); break; }
      case "qnow": {
        const res = b.dataset.res;
        if (runningOf(qOf(res))) flash(`${res} 를 쓰는 Ticket 과 함께 돕니다: 결과가 서로 영향을 줄 수 있습니다`);
        startQueued(res, tid, "사람이 지금 시작");
        render();
        break;
      }
      case "qcancel": cancelQueued(b.dataset.res, tid); render(); break;
      case "close": closePane(b.dataset.pane); render(); break;
      case "tab": { const tab = activeTab(); const L = S.layouts[tab.t]; const l = T.findLeaf(L, b.dataset.leaf); l.active = +b.dataset.i; L.focus = l.id; render(); break; }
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
    if (n.dataset.ask) { S.askDrafts[n.closest("form").dataset.tab] = n.value; return; }
    if (n.dataset.term) { termOf(n.dataset.term).draft = n.value; return; }
    if (n.dataset.ed) { const p = S.panes[n.dataset.ed]; p.buf[p.file] = n.value; }
  });
  document.addEventListener("change", (ev) => {
    if (ev.target.id === "stepsel") replay(+ev.target.value);
    if (ev.target.id === "files-ws") { const v = ev.target.value; act(`files:ws:${v}`, null, () => { S.files.ws = v; S.files.root = "ticket"; }); }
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
    if (f.dataset.form === "ask") {
      const key = f.dataset.tab;
      const v = (S.askDrafts[key] || "").trim();
      if (!v) { flash("먼저 쓸 말을 적어 주세요"); return; }
      S.askDrafts[key] = "";
      S.prefAsk = S.step;
      const tab = tabOf(key);
      const ctx = D.repoCtx[`${tab.ws}:${tab.path}`];
      act(`ask:${f.dataset.ws}`, v, () => { askMain(`${tab.path}${ctx ? ` · ${ctx.label}` : ""} — ${v}`); S.asks[key] = S.main.at(-2).id; });
    }
  });
  document.addEventListener("keydown", (ev) => {
    const code = ev.code;
    if (ev.altKey && code === "ArrowRight") { ev.preventDefault(); next(); return; }
    if (ev.altKey && code === "ArrowLeft") { ev.preventDefault(); replay(S.step - 1); return; }
    if (ev.altKey && code === "KeyM") { ev.preventDefault(); focusMain(); return; }
    if ((ev.metaKey || ev.ctrlKey) && code === "KeyK") { ev.preventDefault(); goSearch(); return; }
    if (code === "Escape" && narrow() && (S.side.open || S.aux)) { S.side.open = false; S.aux = false; render(); return; }
    if (code === "Enter" && ev.target.dataset.term) {
      const key = ev.target.dataset.term;
      const t = tk(key);
      const tm = termOf(key);
      const cmd = ev.target.value;
      tm.draft = "";
      tm.hist += `${tm.hist ? "\n" : ""}${prompt(t)} ${cmd}${shell(t, cmd) ? `\n${shell(t, cmd)}` : ""}`;
      log(t ? hostOf(t) : "central", `터미널 · ${cmd}`);
      render();
    }
  });
  // Pointer drags: a split's gutter (the ratio is kept for this Ticket's panes) and a waiting Queue item.
  let drag = null;
  let qdrag = null;
  document.addEventListener("pointerdown", (ev) => {
    if (ev.button !== 0) return;
    const qi = ev.target.closest(".qitem.st-wait");
    if (qi && !ev.target.closest("button")) {
      ev.preventDefault();
      qdrag = { el: qi, res: qi.dataset.res, t: qi.dataset.t, x: ev.clientX, y: ev.clientY, moved: false, over: null };
      return;
    }
    const g = ev.target.closest(".gut");
    if (!g) return;
    ev.preventDefault();
    const find = (n) => (!n || n.t === "leaf" ? null : n.id === g.dataset.gut ? n : find(n.a) || find(n.b));
    drag = { g, sp: g.parentElement, node: find(S.layouts[activeTab().t].root) };
    g.classList.add("drag");
  });
  document.addEventListener("pointermove", (ev) => {
    if (qdrag) {
      if (Math.abs(ev.clientX - qdrag.x) + Math.abs(ev.clientY - qdrag.y) > 4) { qdrag.moved = true; qdrag.el.classList.add("dragging"); }
      document.querySelectorAll(".qitem.drop").forEach((n) => n.classList.remove("drop"));
      const over = document.elementFromPoint(ev.clientX, ev.clientY);
      const it = over && over.closest(`.qitem.st-wait[data-res="${qdrag.res}"]`);
      qdrag.over = it && it !== qdrag.el ? it : null;
      if (qdrag.over) qdrag.over.classList.add("drop");
      return;
    }
    if (!drag) return;
    const r = drag.sp.getBoundingClientRect();
    const v = drag.node.dir === "v";
    drag.node.ratio = Math.round(Math.min(0.85, Math.max(0.15, v ? (ev.clientY - r.top) / r.height : (ev.clientX - r.left) / r.width)) * 1000) / 1000;
    const [a, , b] = drag.sp.children;
    a.style.flex = `${drag.node.ratio} 1 0px`;
    b.style.flex = `${1 - drag.node.ratio} 1 0px`;
  });
  document.addEventListener("pointerup", (ev) => {
    if (qdrag) {
      const d = qdrag;
      setTimeout(() => { qdrag = null; }, 0);
      d.el.classList.remove("dragging");
      if (!d.moved || !d.over) return;
      // Dropped on another waiting item: before it, or after it when released past its middle.
      const r = d.over.getBoundingClientRect();
      const after = r.width > r.height * 2.2 ? ev.clientX > r.left + r.width / 2 : ev.clientY > r.top + r.height / 2;
      const w = waitingOf(qOf(d.res)).filter((x) => x !== d.t);
      const at = w.indexOf(d.over.dataset.t) + (after ? 1 : 0);
      w.splice(at, 0, d.t);
      reorder(d.res, w);
      return;
    }
    if (drag) { drag.g.classList.remove("drag"); drag = null; }
  });

  // ------------------------------------------------------------------ boot: ?step=<id or number>&style=pi|pivot
  const want = new URLSearchParams(location.search).get("step");
  let k = 0;
  if (want) { const i = D.steps.findIndex((s) => s.id === want); k = i >= 0 ? i : Math.max(0, Math.min(D.steps.length - 1, (+want || 1) - 1)); }
  replay(k);
})();
