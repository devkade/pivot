// Pivot console prototype v10: the round-2 wireframes made clickable, on fake data and a fake clock.
// Views: home (Inbox cards), ws (a workspace's auto-tiled panes), search (session contents).
// Pane elements are kept across renders so an editor buffer, a terminal and scroll positions survive
// the clock; only a layout change (open, close, swap, maximise, workspace switch) rebuilds the tiles.
(function () {
  const D = window.PV_DATA;
  const T = window.Tiling;
  const $ = (s, r = document) => r.querySelector(s);
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
  const clone = (x) => JSON.parse(JSON.stringify(x));
  const hhmm = (m) => { const d = ((m % 1440) + 1440) % 1440; return `${String(Math.floor(d / 60)).padStart(2, "0")}:${String(d % 60).padStart(2, "0")}`; };
  const age = (m) => m < 1 ? "now" : m < 60 ? `${m}m` : m < 1440 ? `${Math.floor(m / 60)}h` : m < 14 * 1440 ? `${Math.floor(m / 1440)}d` : `${Math.floor(m / 10080)}w`;
  const ago = (m) => m < 1 ? "just now" : m < 60 ? `${m}m ago` : m < 1440 ? `today ${hhmm(S.now - m)}` : m < 14 * 1440 ? `${Math.floor(m / 1440)} days ago` : `${Math.floor(m / 10080)} weeks ago`;
  const MINUTE_MS = { 1: 2000, 4: 500 };

  // ------------------------------------------------------------------ state
  const S = {
    view: "home", ctx: null, expanded: { pivot: false, cataly: false, "khu-xai": true },
    layouts: {}, panes: {}, paneSeq: 1,
    homeFocus: null, sel: {}, reply: null, replyDraft: "",
    search: { q: "", ws: "all", status: "all", host: "any", date: "any", sel: null, match: 0 },
    mainDraft: "", playing: false, speed: 1, nextTicket: 160, flashT: 0,
  };
  function loadData() {
    S.now = D.T0;
    S.tickets = clone(D.tickets);
    S.inbox = clone(D.inbox).map((it, n) => Object.assign(it, { id: `i${n}` }));
    S.itemSeq = S.inbox.length;
    S.main = clone(D.main).map((m, i) => Object.assign(m, { id: `m${i}` }));
    S.hosts = Object.fromEntries(D.workspaces.map((w) => [w.id, w.reachable]));
    S.timelineAt = 0;
    S.queue = [];
    S.msgSeq = S.main.length;
  }
  loadData();

  const tk = (id) => S.tickets.find((t) => t.id === id);
  const wsOf = (id) => D.workspaces.find((w) => w.id === id) || null;
  // A Ticket can hold more than one Inbox item (its own ask plus an overridden answer of Main's);
  // the ring, the session's ASK row and Alt+digit outside Home use the oldest.
  const itemOf = (tid) => S.inbox.filter((i) => i.ticket === tid).sort((a, b) => a.since - b.since)[0] || null;
  const itemById = (id) => S.inbox.find((i) => i.id === id) || null;
  const pushItem = (it) => S.inbox.push(Object.assign(it, { id: `i${S.itemSeq++}` }));
  const ctxOf = (t) => (t.ws ? t.ws : `recent:${t.id}`);
  const layout = (ctx = S.ctx) => (S.layouts[ctx] ||= T.empty());
  const behalfCount = () => S.main.filter((m) => m.kind === "behalf").length;
  const workDir = (t) => (t.worktree ? `${wsOf(t.ws).path}/${t.worktree}` : `~/.pivot/agent/tickets/${t.id}`);

  // ------------------------------------------------------------------ actions on data
  function addLine(t, k, text, files) {
    t.log.push({ at: S.now, k, text, files });
    t.touched = S.now;
  }

  function answer(iid, how) {
    const it = itemById(iid);
    const t = it && tk(it.ticket);
    if (!it || !t) return;
    S.inbox = S.inbox.filter((i) => i !== it);
    t.status = itemOf(t.id) ? "waiting" : "running";
    const text = how.reply != null ? `replied: “${how.reply}”` : `chose: ${it.options[how.opt].label}`;
    addLine(t, "YOU", `${it.asked} → ${text}`);
    if (!S.hosts[t.ws] && t.ws) addLine(t, "NOTE", "answer kept; the host is unreachable and gets it when it is back");
    // An overridden answer of Main's only redirects; the Ticket's own course follows its own ask.
    if (!it.extra) {
      for (const [dt, k, txt, files] of D.after[t.id] || [[2, "TEST", "checks pass after your answer"], [4, "END", "done"]]) {
        S.queue.push({ at: S.now + dt, ticket: t.id, k, text: txt, files });
      }
    }
    if (S.homeFocus === iid) S.homeFocus = null;
    if (S.reply === iid) { S.reply = null; S.replyDraft = ""; }
    flash(`${t.id} answered · ${how.reply != null ? "reply sent" : it.options[how.opt].label}`);
  }

  function override(mid) {
    const m = S.main.find((x) => x.id === mid);
    const t = m && tk(m.ticket);
    if (!m || !t || m.overridden || t.status === "ended") {
      flash(t && t.status === "ended" ? `${m.ticket} has ended; nothing to override` : "That answer is already back with you");
      return;
    }
    m.overridden = S.now;
    t.status = "waiting";
    pushItem({
      ticket: t.id, type: "QUESTION", since: S.now, asked: m.q, extra: true,
      context: [`Main answered “${m.a}”, ${m.why}`, `you overrode it at ${hhmm(S.now)}; the Executor waits`],
      chips: [], options: [{ label: m.alt, effect: "the Executor changes course" }, { label: m.a, effect: "Main's answer stands", rec: true }],
    });
    addLine(t, "NOTE", `the person reopened Main's answer to “${m.q}”`);
    flash(`${t.id}: Main's answer is back in your Inbox`);
  }

  function newTicket(title, ws) {
    const id = `T-${S.nextTicket++}`;
    S.tickets.push({
      id, ws, title, status: "running", touched: S.now,
      branch: ws ? `t/${id}-${title.toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 18).replace(/-$/, "")}` : null,
      worktree: ws ? `.worktrees/${id}` : null, executors: ["Executor"],
      log: [{ at: S.now, k: "PLAN", text: `start: ${title}` }], files: ["notes.md"],
    });
    return id;
  }

  // ------------------------------------------------------------------ clock
  function step() {
    S.now += 1;
    while (S.timelineAt < D.timeline.length && D.timeline[S.timelineAt].at <= S.now) runEvent(D.timeline[S.timelineAt++]);
    const due = S.queue.filter((q) => q.at <= S.now);
    S.queue = S.queue.filter((q) => q.at > S.now);
    for (const q of due) {
      const t = tk(q.ticket);
      if (!t || t.status === "ended") continue;
      // The Executor waits while it is unreachable or while anything of it is still in the Inbox.
      if ((t.ws && !S.hosts[t.ws]) || itemOf(t.id)) { q.at = S.now + 1; S.queue.push(q); continue; }
      addLine(t, q.k, q.text, q.files);
      if (q.k === "END") t.status = "ended";
    }
  }
  function runEvent(e) {
    if (e.do === "log") { const t = tk(e.ticket); if (t && t.status !== "ended") addLine(t, e.line.k, e.line.text, e.line.files); }
    if (e.do === "behalf") {
      const t = tk(e.ticket);
      if (!t || t.status === "ended") return;
      addLine(t, "ASK", `${e.q} → answered by Main: ${e.a}`);
      S.main.push({ id: `m${S.msgSeq++}`, kind: "behalf", at: S.now, ticket: e.ticket, q: e.q, a: e.a, why: e.why, alt: e.alt, fresh: true });
    }
    if (e.do === "ask") {
      const t = tk(e.item.ticket);
      if (!t || t.status === "ended") return;
      pushItem(Object.assign(clone(e.item), { since: S.now }));
      t.status = "waiting";
      addLine(t, "ASK", e.item.asked);
    }
    if (e.do === "host") S.hosts[e.ws] = e.reachable;
    if (e.do === "new" && !tk(e.ticket.id)) {
      const t = clone(e.ticket);
      t.touched = S.now;
      t.log = t.log.map((l) => Object.assign({ at: S.now }, l));
      S.tickets.push(t);
    }
  }
  let timer = null;
  function setClock(play, speed) {
    if (speed) S.speed = speed;
    S.playing = play;
    clearInterval(timer);
    if (play) timer = setInterval(() => { step(); render(); }, MINUTE_MS[S.speed]);
    render();
  }
  function resetClock() {
    setClock(false);
    loadData();
    paneEls.clear();
    // Panes of Tickets the reset removed (T-158, follow-ups) close; every other layout stays.
    for (const [ctx, L] of Object.entries(S.layouts)) {
      for (const pid of T.paneIds(L)) if (!tk(S.panes[pid].ticket)) { T.closePane(L, pid); dropPane(pid); }
      if (ctx.startsWith("recent:") && !tk(ctx.slice(7))) delete S.layouts[ctx];
    }
    if (S.ctx && !S.layouts[S.ctx] && S.ctx.startsWith("recent:")) { S.view = "home"; S.ctx = null; }
    S.dirty = true;
    render();
    flash("Clock reset to 11:21");
  }

  // ------------------------------------------------------------------ panes and layout
  const paneEls = new Map();
  function dropPane(pid) { paneEls.delete(pid); delete S.panes[pid]; }
  const focusedPane = () => {
    if (S.view !== "ws") return null;
    const L = layout();
    const l = T.findLeaf(L, L.focus);
    return l ? S.panes[l.tabs[l.active]] : null;
  };
  // The Inbox item Alt+digit acts on: the focused card on Home, else the focused Ticket's oldest item.
  const focusedItem = () => {
    if (S.view === "home") return itemById(S.homeFocus) || S.inbox.slice().sort((a, b) => a.since - b.since)[0] || null;
    const tid = focusedTicket();
    return tid ? itemOf(tid) : null;
  };
  const focusedTicket = () => {
    if (S.view === "home") { const it = focusedItem(); return it && it.ticket; }
    if (S.view === "search") return S.search.sel;
    const p = focusedPane();
    return p && p.ticket;
  };

  function openPane(kind, tid, opts = {}) {
    const t = tk(tid);
    if (!t) return;
    const ctx = ctxOf(t);
    const L = layout(ctx);
    S.ctx = ctx; S.view = "ws";
    if (t.ws) S.expanded[t.ws] = true;
    const existing = T.paneIds(L).map((id) => S.panes[id]).find((p) => p.kind === kind && p.ticket === tid);
    if (existing) {
      const l = T.leafOfPane(L, existing.id);
      l.active = l.tabs.indexOf(existing.id);
      L.focus = l.id;
      if (L.max && L.max !== l.id) L.max = null;
      if (kind === "editor" && opts.file) { if (!existing.files.includes(opts.file)) existing.files.push(opts.file); existing.file = opts.file; paneEls.delete(existing.id); }
      if (kind === "diff" && opts.file) { existing.sel = opts.file; paneEls.delete(existing.id); }
      if (kind === "session" && opts.match != null) { existing.match = opts.match; paneEls.delete(existing.id); }
      S.dirty = true;
      render();
      return existing;
    }
    const pid = `P${S.paneSeq++}`;
    const p = { id: pid, kind, ticket: tid, n: ++L.seq };
    if (kind === "editor") { p.files = [opts.file || t.files[0]]; p.file = p.files[0]; p.buf = {}; p.dirty = {}; }
    if (kind === "diff") p.sel = opts.file || Object.keys(diffOf(t))[0];
    if (kind === "terminal") p.hist = termIntro(t);
    if (kind === "session" && opts.match != null) p.match = opts.match;
    S.panes[pid] = p;
    L.max = null;
    const r = T.open(L, pid);
    S.dirty = true;
    render();
    if (r.how === "tab") flash(`Four slots are full: ${kind} opened as a tab in the focused slot`);
    return p;
  }

  function closeFocused() {
    const L = layout();
    if (!L.focus) return;
    const l = T.findLeaf(L, L.focus);
    const pid = T.closeActive(L, L.focus);
    if (pid) dropPane(pid);
    S.dirty = true;
    render();
    return l;
  }
  function toggleMax() {
    const L = layout();
    if (!L.focus) return;
    L.max = L.max ? null : L.focus;
    S.dirty = true;
    render();
  }
  function setFocus(leafId) {
    const L = layout();
    if (L.focus === leafId) return;
    L.focus = leafId;
    document.querySelectorAll(".slot").forEach((s) => s.classList.toggle("focus", s.dataset.leaf === leafId));
    renderSidebar();
    renderBar();
  }

  function openTicket(tid, opts = {}) {
    const t = tk(tid);
    if (!t) return;
    S.view = "ws";
    S.ctx = ctxOf(t);
    closeDrawer();
    return openPane("session", tid, opts);
  }
  function openWorkspace(wsId) {
    S.view = "ws"; S.ctx = wsId; S.expanded[wsId] = true; S.dirty = true;
    closeDrawer();
    render();
  }

  // ------------------------------------------------------------------ pane content
  function genCode(path, t) {
    if (D.code[path]) return D.code[path].join("\n");
    const base = path.split("/").pop().replace(/\.[a-z]+$/, "");
    if (/\.md$/.test(path)) return [`# ${base}`, "", `Written by ${t.id} (${t.title}).`, "", "- first point", "- second point", "- third point"].join("\n");
    if (/\.json$/.test(path)) return ["{", `  "name": "${base}",`, '  "items": []', "}"].join("\n");
    if (/\.log$/.test(path)) return ["10:47:02 try 1 failed: ECONNRESET", "10:47:05 try 2 failed: ETIMEDOUT", "10:47:09 try 3 ok in 4.1 s"].join("\n");
    const fn = base.replace(/[^a-zA-Z]/g, "");
    return [`// ${path} · ${t.id}`, "", `export function ${fn}(input: unknown) {`, "  // fake code for the prototype", "  return input;", "}", ""].join("\n");
  }
  function hash(s) { let h = 7; for (const c of s) h = (h * 31 + c.charCodeAt(0)) % 997; return h; }
  function diffOf(t) {
    if (D.diffs[t.id]) return D.diffs[t.id];
    const out = {};
    for (const f of t.files) {
      const lines = genCode(f, t).split("\n");
      const add = 3 + (hash(f) % 18), del = hash(f + "d") % 9;
      out[f] = { add, del, hunks: [{ head: `@@ -1,${lines.length - 2} +1,${lines.length} @@`, lines: lines.map((l, i) => [i > 1 && i < 4 ? "+" : i === 4 && del ? "-" : " ", l]) }] };
    }
    return out;
  }
  const prompt = (t) => `${workDir(t)}${t.branch ? ` (${t.branch})` : ""} $`;
  const termIntro = (t) => [`${prompt(t)} git status -s`, ...t.files.slice(0, 2).map((f) => ` M ${f}`)].join("\n");
  function shell(t, cmd) {
    const c = cmd.trim();
    if (!c) return "";
    if (c === "pwd") return workDir(t);
    if (c === "ls") return [...new Set(t.files.map((f) => f.split("/")[0]))].join("  ");
    if (c === "git status" || c === "git status -s") return t.files.map((f) => ` M ${f}`).join("\n");
    if (c === "git diff --stat") { const d = diffOf(t); return Object.entries(d).map(([f, x]) => ` ${f} | ${x.add + x.del} ${"+".repeat(Math.min(x.add, 20))}${"-".repeat(Math.min(x.del, 10))}`).join("\n"); }
    if (/^(pnpm|npm) (run )?test/.test(c)) return "✓ 112 passed · 0 failed · 8.4s";
    if (c === "git branch --show-current") return t.branch || "(no repository: this session has no workspace)";
    return `zsh: ${c.split(" ")[0]}: the prototype shell knows pwd, ls, git status, git diff --stat, git branch --show-current, pnpm test, clear`;
  }

  const kindName = { session: "SESSION", diff: "DIFF", editor: "EDITOR", terminal: "TERMINAL" };
  function paneHead(p, t) {
    const bind = p.kind === "diff" ? `${t.id} · ${t.worktree ? "worktree vs main" : "work dir"}` : `${t.id} · ${t.worktree || workDir(t)}`;
    const ro = t.status === "ended" && (p.kind === "session" || p.kind === "editor") ? `<span class="ro">READ-ONLY</span>` : "";
    return `<div class="pane-h" data-drag="${p.id}" title="Drag onto another pane to swap them">
      <span class="num">${p.n}</span><span class="kind">${kindName[p.kind]}</span><span class="bind">${esc(bind)}</span>${ro}
      <button class="pb" data-act="max" title="Maximise (Alt+Enter); Esc restores" aria-label="Maximise">▢</button>
      <button class="pb" data-act="close" data-pane="${p.id}" title="Close (Alt+W)" aria-label="Close">×</button></div>`;
  }

  function logRows(t, opts = {}) {
    const multi = t.executors.length > 1;
    const it = itemOf(t.id);
    const lastAsk = t.log.map((l) => l.k).lastIndexOf("ASK");
    return t.log.map((l, i) => {
      const files = (l.files || []).map((f) => `<button class="chip" data-act="file" data-t="${t.id}" data-file="${esc(f)}" title="Open in the editor">${esc(f)}</button>`).join(" ");
      const text = opts.q ? hl(l.text, opts.q) : esc(l.text);
      if (it && i === lastAsk && !opts.readonly) {
        return `<li class="askrow" data-i="${i}"><div><b class="mono">ASK · ${hhmm(l.at)}</b> ${esc(it.asked)} · <button class="chip" data-act="inbox" data-i="${it.id}">in Inbox</button></div>
          <div class="opts">${it.options.map((o, j) => `<button class="btn${o.rec ? "" : " ghost"}" data-act="answer" data-i="${it.id}" data-opt="${j}">${o.rec ? "★ " : ""}${esc(o.label)} <kbd>Alt+${j + 1}</kbd></button>`).join("")}</div></li>`;
      }
      const ex = multi ? `<span class="x" title="${esc(`Executor ${l.ex} · ${t.worktrees ? t.worktrees[l.ex === "b" ? 1 : 0] : ""}`)}">${l.ex || ""}</span>` : "";
      return `<li class="${multi ? "ex " : ""}${l.k === "YOU" ? "you " : ""}${opts.hit === i ? "hit" : ""}" data-i="${i}"><span class="t">${hhmm(l.at)}</span>${ex}<span class="k">${l.k}</span><span>${text} ${files}</span></li>`;
    }).join("");
  }
  function sessionFoot(t) {
    const it = itemOf(t.id);
    if (t.status === "ended") return `<span>○ ended ${ago(S.now - t.touched)}</span><span>read-only · the Executor does not resume</span>`;
    if (it) return `<span>◉ waiting on you ${age(S.now - it.since)}</span><span>64k tok</span><span>ctx 41%</span>`;
    return `<span>● running · last step ${S.now - t.touched < 1 ? "just now" : `${age(S.now - t.touched)} ago`}</span><span>ctx 38%</span>`;
  }

  function fillPane(el, p) {
    const t = tk(p.ticket);
    const body = el.querySelector(".pane-b");
    if (p.kind === "session") {
      const ended = t.status === "ended";
      body.innerHTML = `<div class="sess-tools"><span class="mute">Open from this session:</span>
          <button class="btn small" data-act="open" data-kind="diff" data-t="${t.id}">Diff</button>
          <button class="btn small" data-act="open" data-kind="editor" data-t="${t.id}">Editor</button>
          <button class="btn small" data-act="open" data-kind="terminal" data-t="${t.id}">Terminal</button>
          <span class="mute">or a file chip</span>${ended ? `<span class="tag ended">ENDED</span>` : ""}</div>
        <ul class="log">${logRows(t, { hit: p.match, readonly: ended })}</ul>`;
      el.querySelector(".pane-f").innerHTML = sessionFoot(t);
      const hit = body.querySelector("li.hit");
      if (hit) requestAnimationFrame(() => hit.scrollIntoView({ block: "center" }));
      else body.scrollTop = body.scrollHeight;
    }
    if (p.kind === "diff") {
      const d = diffOf(t);
      const files = Object.entries(d);
      const sel = d[p.sel] ? p.sel : files[0][0];
      const tot = files.reduce((a, [, x]) => [a[0] + x.add, a[1] + x.del], [0, 0]);
      body.innerHTML = `<div class="diff"><div class="dfiles">${files.map(([f, x]) => `<button class="${f === sel ? "on" : ""}" data-act="dsel" data-pane="${p.id}" data-file="${esc(f)}" title="${esc(f)}"><span class="nm">${esc(f.split("/").pop())}</span><span class="n">+${x.add} −${x.del}</span></button>`).join("")}</div>
        <div class="hunks">${d[sel].hunks.map((h) => `<div class="hh"><span>${esc(h.head)}</span><button class="chip" data-act="file" data-t="${t.id}" data-file="${esc(sel)}">open in editor</button></div>${h.lines.map(([s, l]) => `<pre class="${s === "+" ? "add" : s === "-" ? "del" : ""}">${s} ${esc(l)}</pre>`).join("")}`).join("")}</div></div>`;
      el.querySelector(".pane-f").innerHTML = `<span>${files.length} files +${tot[0]} −${tot[1]}</span><span>vs ${t.worktree ? "main @ 9c1e2a" : "start of session"}</span>`;
    }
    if (p.kind === "editor") {
      const ro = t.status === "ended";
      const txt = p.buf[p.file] ?? genCode(p.file, t);
      const n = txt.split("\n").length;
      body.innerHTML = `<div class="edwrap"><div class="ed-tabs">${p.files.map((f) => `<button class="${f === p.file ? "on" : ""}" data-act="etab" data-pane="${p.id}" data-file="${esc(f)}">${esc(f.split("/").pop())}${p.dirty[f] ? " ●" : ""}</button>`).join("")}</div>
        <div class="ed"><div class="ln">${Array.from({ length: n }, (_, i) => i + 1).join("\n")}</div><textarea data-ed="${p.id}" spellcheck="false" ${ro ? "readonly" : ""} aria-label="${esc(p.file)}">${esc(txt)}</textarea></div></div>`;
      el.querySelector(".pane-f").innerHTML = edFoot(p, t);
    }
    if (p.kind === "terminal") {
      body.innerHTML = `<div class="term"><pre>${esc(p.hist)}</pre><label><span>${esc(prompt(t))}</span><input data-term="${p.id}" aria-label="Terminal input" autocomplete="off" spellcheck="false"></label></div>`;
      el.querySelector(".pane-f").innerHTML = `<span>zsh</span><span>cwd ${esc(t.worktree || workDir(t))}</span>`;
      const pre = body.querySelector("pre");
      pre.scrollTop = pre.scrollHeight;
    }
  }
  function edFoot(p, t) {
    if (t.status === "ended") return `<span>${esc(p.file)}</span><span>read-only · the Ticket ended</span>`;
    const st = p.dirty[p.file] ? "modified · Ctrl+S saves to the worktree" : p.saved && p.saved[p.file] ? `saved to ${t.worktree || "work dir"} at ${hhmm(p.saved[p.file])}` : "saves to worktree";
    return `<span>${esc(p.file)}</span><span data-edst>${st}</span>`;
  }
  function paneEl(p) {
    let el = paneEls.get(p.id);
    const t = tk(p.ticket);
    if (!el) {
      el = document.createElement("section");
      el.className = "pane";
      el.dataset.pane = p.id;
      el.dataset.kind = p.kind;
      el.innerHTML = `${paneHead(p, t)}<div class="pane-b"></div><div class="pane-f"></div>`;
      fillPane(el, p);
      el._sig = sig(p, t);
      paneEls.set(p.id, el);
    }
    return el;
  }
  // A pane re-renders on the clock only when its Ticket changed; a session's footer follows the clock.
  const sig = (p, t) => `${t.status}|${t.log.length}|${itemOf(t.id) ? 1 : 0}`;
  function refreshPanes() {
    for (const el of document.querySelectorAll("#tiles .pane")) {
      const p = S.panes[el.dataset.pane];
      const t = p && tk(p.ticket);
      if (!t) continue;
      const s = sig(p, t);
      if (s === el._sig) {
        if (p.kind === "session") el.querySelector(".pane-f").innerHTML = sessionFoot(t);
        continue;
      }
      const statusChanged = el._sig.split("|")[0] !== t.status;
      el._sig = s;
      if (p.kind === "session" || statusChanged) {
        el.querySelector(".pane-h").outerHTML = paneHead(p, t);
        if (p.kind !== "terminal") fillPane(el, p);
      }
    }
  }

  // ------------------------------------------------------------------ render
  function patch(el, html) {
    const a = document.activeElement;
    let key = null, s = 0, e = 0;
    if (a && el.contains(a) && a.dataset && a.dataset.k) { key = a.dataset.k; s = a.selectionStart; e = a.selectionEnd; }
    const scrolls = [...el.querySelectorAll("[data-scroll]")].map((n) => [n.dataset.scroll, n.scrollTop]);
    el.innerHTML = html;
    for (const [k, top] of scrolls) { const n = el.querySelector(`[data-scroll="${k}"]`); if (n) n.scrollTop = top; }
    if (key) { const n = el.querySelector(`[data-k="${key}"]`); if (n) { n.focus(); try { n.setSelectionRange(s, e); } catch { /* not a text field */ } } }
  }

  function dotFor(t) {
    return `<span class="dot ${t.status === "ended" ? "ended" : t.status === "running" ? "running" : ""}" title="${t.status}"></span>`;
  }
  function sessRow(t, recent) {
    const on = S.view === "ws" && focusedTicket() === t.id ? " on" : "";
    const ring = itemOf(t.id) ? `<span class="ring" title="In your Inbox"></span>` : "";
    return `<button class="srow${recent ? " recent" : ""}${on}" data-act="ticket" data-t="${t.id}" data-status="${t.status}" data-inbox="${ring ? 1 : 0}">${dotFor(t)}<span class="id">${t.id}</span><span class="tt">${esc(t.title)}</span>${ring}<span class="age">${age(S.now - t.touched)}</span></button>`;
  }
  function renderSidebar() {
    const sorted = (list) => list.slice().sort((a, b) => b.touched - a.touched);
    const inbox = S.inbox.slice().sort((a, b) => a.since - b.since);
    const ibRows = inbox.map((i) => {
      const t = tk(i.ticket);
      const ws = t.ws ? wsOf(t.ws).name : "no workspace";
      const on = S.view === "home" && focusedItem() === i ? " on" : "";
      return `<button class="ib${on}" data-act="inbox" data-i="${i.id}" data-t="${i.ticket}"><span class="top"><span class="ring"></span>${i.ticket}<span class="ws">${esc(ws)}</span></span><span class="ask">${esc(i.asked)}</span></button>`;
    }).join("") || `<p class="ib-empty">Nothing needs you.</p>`;
    const folders = D.workspaces.map((w) => {
      const open = S.expanded[w.id];
      const list = sorted(S.tickets.filter((t) => t.ws === w.id));
      const on = S.view === "ws" && S.ctx === w.id ? " on" : "";
      return `<div class="folder" data-ws="${w.id}"><div class="fold"><button class="caret" data-act="fold" data-ws="${w.id}" aria-expanded="${open}" aria-label="Expand ${esc(w.name)}">${open ? "▾" : "▸"}</button>
        <button class="fname${on}" data-act="ws" data-ws="${w.id}"><span class="ficon"></span>${esc(w.name)}</button>
        <span class="host${S.hosts[w.id] ? "" : " off"}" title="${S.hosts[w.id] ? "reachable" : "unreachable"}">${w.host} <i></i></span></div>
        ${open ? `<div class="sorts" title="Sorting by status or name comes later"><span>Recent ▾</span><span>Status</span><span>Name</span></div>${list.map((t) => sessRow(t)).join("") || `<p class="no-sess">No sessions</p>`}` : ""}</div>`;
    }).join("");
    const recents = sorted(S.tickets.filter((t) => !t.ws)).map((t) => sessRow(t, true)).join("");
    patch($("#sb"), `
      <button class="btn sb-new" data-act="new">+ New ticket <kbd>Alt+N</kbd></button>
      <div class="sb-row"><button class="btn" data-act="search">Search sessions <kbd>⌘K</kbd></button><button class="btn" data-act="home" title="Inbox">Alerts <span class="badge${S.inbox.length ? "" : " zero"}" data-count="inbox">${S.inbox.length}</span></button></div>
      <div class="sb-scroll" data-scroll="sb">
        <section><div class="grp-h"><button class="cap" data-act="home">Inbox ${S.inbox.length}</button><span class="mono">all workspaces</span></div><div id="sb-inbox">${ibRows}</div></section>
        <section><div class="grp-h"><span class="cap">Workspaces</span></div>${folders}</section>
        <section><div class="grp-h"><span class="cap">Recents</span><span class="mono">no workspace</span></div><div id="sb-recents">${recents}</div></section>
      </div>
      <div class="sb-foot">
        <div class="clock" aria-label="Prototype clock"><span class="cap">Prototype clock · fake time</span><b id="clock">${hhmm(S.now)}</b>
          <button class="btn" data-act="play" aria-pressed="${S.playing}" title="Play / pause">${S.playing ? "❚❚" : "▶"}</button>
          <button class="btn" data-act="speed" data-speed="1" aria-pressed="${S.speed === 1}">1x</button>
          <button class="btn" data-act="speed" data-speed="4" aria-pressed="${S.speed === 4}">4x</button>
          <button class="btn" data-act="tick" title="One fake minute">+1m</button>
          <button class="btn" data-act="reset" title="Back to 11:21">↺</button></div>
        <div class="legend"><span><i class="dot"></i>running</span><span><i class="ring"></i>waiting · Inbox</span><span><i class="dot ended"></i>ended</span><span><span class="host off" style="padding:0 3px"><i></i></span>host unreachable</span></div>
      </div>`);
  }

  function card(i) {
    const t = tk(i.ticket);
    const w = t.ws ? wsOf(t.ws) : null;
    const on = focusedItem() === i ? " on" : "";
    const sel = S.sel[i.id] ?? Math.max(0, i.options.findIndex((o) => o.rec));
    const meta = `${w ? esc(w.name) : "no workspace"} · ${w ? w.host : "central"} · waiting ${age(S.now - i.since)}`;
    const reply = S.reply === i.id ? `<div class="reply"><textarea data-k="reply-${i.id}" data-reply="${i.id}" placeholder="Answer in your own words; the Executor reads it as the answer">${esc(S.replyDraft)}</textarea>
      <div style="display:flex;flex-direction:column;gap:6px"><button class="btn" data-act="send" data-i="${i.id}">Send</button><button class="btn ghost" data-act="cancel">Cancel</button></div></div>` : "";
    return `<article class="card${on}" data-card="${i.ticket}" data-item="${i.id}">
      <div class="card-h"><span class="tag">${i.type}</span><span class="tid">${i.ticket}</span><span class="ttl">${esc(t.title)}</span><span class="meta">${meta}</span></div>
      <div class="cols"><div><div class="cap">Asked</div><p class="asked">${esc(i.asked)}</p>
        ${i.context.length ? `<div class="cap">Context to decide</div><ul class="ctx">${i.context.map((c) => `<li>${esc(c)}</li>`).join("")}</ul>` : ""}
        <div class="chips">${i.chips.map((c) => `<span class="chip">${esc(c)}</span>`).join("")}</div></div>
      <div><div class="cap">Options</div>${i.options.map((o, j) => `<button class="opt${j === sel ? " sel" : ""}" data-act="pick" data-i="${i.id}" data-opt="${j}">${o.rec ? `<span class="rec">RECOMMENDED</span>` : ""}<b>${esc(o.label)}</b><span class="eff">→ ${esc(o.effect)}</span><kbd>Alt+${j + 1}</kbd></button>`).join("")}
        <div class="acts"><button class="btn" data-act="approve" data-i="${i.id}">Approve</button><button class="btn ghost" data-act="reply" data-i="${i.id}">Reply…</button><button class="link" data-act="ticket" data-t="${i.ticket}">Open ticket →</button></div></div></div>
      ${reply}</article>`;
  }
  function renderHome() {
    const items = S.inbox.slice().sort((a, b) => a.since - b.since);
    patch($("#center"), `<div class="home" data-scroll="home" data-view="home">
      <div class="home-h"><h1>Inbox (<span data-count="home">${items.length}</span>)</h1><span class="mute">one list across all workspaces</span><span class="sort">sort: <b>oldest first</b></span></div>
      ${items.map(card).join("") || `<div class="empty">Nothing needs you right now.<br>Main answers what it can and lists it on the right; new asks land here.</div>`}
      <p class="home-foot">Answered by Main for you today: <b>${behalfCount()}</b> — <button data-act="seemain">see Main →</button></p></div>`);
  }

  function renderBar() {
    const bar = $(".ws-bar");
    if (!bar) return;
    const p = focusedPane();
    const t = p && tk(p.ticket);
    if (S.ctx.startsWith("recent:")) {
      const r = tk(S.ctx.slice(7));
      bar.innerHTML = `<span class="wsn">Recents</span><span class="k">no workspace · ticket</span><b>${r.id}</b><span>${esc(r.title)}</span><span class="k">work dir</span><b>${esc(workDir(r))}</b>`;
      return;
    }
    const w = wsOf(S.ctx);
    bar.innerHTML = `<span class="wsn">${esc(w.name)}</span><span class="k">repo</span><b>${esc(w.repo)}</b>` +
      (t ? `<span class="k">ticket</span><b>${t.id}</b><span class="br">${esc(t.branch)}</span><span class="k">worktree</span><b>${esc(t.worktree)}</b>` : "") +
      `<span class="k">base</span><b>${esc(w.base)}</b><span class="host${S.hosts[w.id] ? "" : " off"}">${w.host} <i></i></span>`;
  }

  function buildNode(node, L) {
    if (node.t === "leaf") {
      const slot = document.createElement("div");
      slot.className = `slot${L.focus === node.id ? " focus" : ""}`;
      slot.dataset.leaf = node.id;
      if (node.tabs.length > 1) {
        const tabs = document.createElement("div");
        tabs.className = "tabs";
        tabs.innerHTML = node.tabs.map((pid, i) => { const p = S.panes[pid]; return `<button class="${i === node.active ? "on" : ""}" data-act="tab" data-leaf="${node.id}" data-i="${i}">${p.n} ${p.kind} · ${p.ticket}</button>`; }).join("");
        slot.appendChild(tabs);
      }
      slot.appendChild(paneEl(S.panes[node.tabs[node.active]]));
      return slot;
    }
    const sp = document.createElement("div");
    sp.className = `split ${node.dir}`;
    sp.dataset.split = node.id;
    const a = document.createElement("div"), b = document.createElement("div"), g = document.createElement("div");
    a.className = b.className = "cell";
    a.style.flex = `${node.ratio} 1 0px`;
    b.style.flex = `${1 - node.ratio} 1 0px`;
    g.className = "gut";
    g.dataset.gut = node.id;
    g.title = "Drag to resize; the ratio is kept for this workspace";
    a.appendChild(buildNode(node.a, L));
    b.appendChild(buildNode(node.b, L));
    sp.append(a, g, b);
    return sp;
  }
  function buildTiles() {
    const box = $("#tiles");
    const L = layout();
    box.replaceChildren();
    if (!L.root) {
      const w = S.ctx.startsWith("recent:") ? null : wsOf(S.ctx);
      const n = w ? S.tickets.filter((t) => t.ws === w.id).length : 0;
      box.innerHTML = `<div class="ws-empty"><div><b>No panes open in ${w ? esc(w.name) : "this session"}.</b><br>${n ? "Click a session in the sidebar to open it here." : "This workspace has no sessions yet."}<br><span class="mono">Alt+X</span> opens the command entry. Pivot never opens a pane by itself.</div></div>`;
      return;
    }
    if (L.max) {
      const l = T.findLeaf(L, L.max);
      box.appendChild(buildNode(l, L));
      const others = T.leaves(L.root).filter((x) => x !== l).map((x) => S.panes[x.tabs[x.active]].n);
      const note = document.createElement("div");
      note.className = "max-note";
      note.textContent = `maximised · ${others.length ? `${others.join(" · ")} keep their slots · ` : ""}Esc restores`;
      box.appendChild(note);
    } else box.appendChild(buildNode(L.root, L));
    refreshPanes();
  }
  function renderWs() {
    const c = $("#center");
    if (!c.querySelector(".ws") || c.dataset.ctx !== S.ctx) {
      c.innerHTML = `<div class="ws" data-view="ws"><div class="ws-bar"></div><div id="tiles"></div>
        <div class="ws-foot"><span><kbd>Alt+X</kbd> open</span><span><kbd>Alt+W</kbd> close</span><span><kbd>Alt+↵</kbd> maximise</span><span><kbd>Esc</kbd> restore</span><span>drag gutter: resize</span><span>drag header onto pane: swap</span><span class="rule">placed by the rule (r2-04)</span></div></div>`;
      c.dataset.ctx = S.ctx;
      S.dirty = true;
    }
    renderBar();
    if (S.dirty) { buildTiles(); S.dirty = false; } else refreshPanes();
  }

  function hl(text, q) {
    if (!q) return esc(text);
    const lo = text.toLowerCase(), ql = q.toLowerCase();
    let out = "", i = 0, j;
    while ((j = lo.indexOf(ql, i)) >= 0) { out += esc(text.slice(i, j)) + `<mark>${esc(text.slice(j, j + q.length))}</mark>`; i = j + q.length; }
    return out + esc(text.slice(i));
  }
  function searchResults() {
    const q = S.search.q.trim().toLowerCase();
    const f = S.search;
    if (!q) return [];
    const out = [];
    for (const t of S.tickets) {
      if (f.ws !== "all" && (f.ws === "recents" ? t.ws : t.ws !== f.ws)) continue;
      if (f.status === "live" && t.status === "ended") continue;
      if (f.status === "ended" && t.status !== "ended") continue;
      if (f.host !== "any" && (t.ws ? wsOf(t.ws).host : "central") !== f.host) continue;
      const since = S.now - t.touched;
      if (f.date === "today" && since >= S.now % 1440) continue;
      if (f.date === "week" && since >= 7 * 1440) continue;
      const lines = t.log.map((l, i) => [i, `${l.text} ${(l.files || []).join(" ")}`]).filter(([, s]) => s.toLowerCase().includes(q)).map(([i]) => i);
      const inTitle = t.title.toLowerCase().includes(q);
      if (!lines.length && !inTitle) continue;
      out.push({ t, lines, inTitle });
    }
    const order = (r) => (r.t.ws ? D.workspaces.findIndex((w) => w.id === r.t.ws) : 99);
    return out.sort((a, b) => order(a) - order(b) || b.t.touched - a.t.touched);
  }
  function snippet(r, q) {
    const l = r.lines.length ? r.t.log[r.lines[0]] : null;
    const s = l ? `${l.text} ${(l.files || []).join(" ")}`.trim() : r.t.title;
    const at = s.toLowerCase().indexOf(q.toLowerCase());
    const from = Math.max(0, at - 26);
    return `${from > 0 ? "…" : ""}${hl(s.slice(from, from + 74), q)}${from + 74 < s.length ? "…" : ""}`;
  }
  function renderSearch() {
    const f = S.search;
    const res = searchResults();
    if (!res.find((r) => r.t.id === f.sel)) { f.sel = (res.find((r) => r.t.status === "ended") || res[0] || {}).t?.id || null; f.match = 0; }
    const groups = [];
    for (const r of res) {
      const g = r.t.ws ? wsOf(r.t.ws).name : "Recents · no workspace";
      let grp = groups.find((x) => x.name === g);
      if (!grp) groups.push(grp = { name: g, list: [] });
      grp.list.push(r);
    }
    const nMatch = res.reduce((a, r) => a + r.lines.length + (r.inTitle ? 1 : 0), 0);
    const sel = res.find((r) => r.t.id === f.sel);
    const statusTag = (t) => t.status === "ended" ? `<span class="tag ended">ENDED</span>` : `<span class="tag">${itemOf(t.id) ? "WAITING" : "RUNNING"}</span>`;
    const sl = (name, key, opts) => `<label class="${f[key] !== opts[0][0] ? "on" : ""}">${name}<select data-filter="${key}" data-k="f-${key}">${opts.map(([v, l]) => `<option value="${v}"${f[key] === v ? " selected" : ""}>${l}</option>`).join("")}</select></label>`;
    let preview = `<div class="preview"><div class="pl"><p class="empty" style="margin:16px;border:0">${f.q.trim() ? "No session mentions that." : "Type to search what Executors and Main wrote, including ended Tickets."}</p></div></div>`;
    if (sel) {
      const t = sel.t;
      const m = Math.min(f.match, Math.max(0, sel.lines.length - 1));
      const hitLine = sel.lines[m];
      const ex = hitLine != null && t.log[hitLine].ex ? `Executor ${t.log[hitLine].ex} · ${t.worktrees[t.log[hitLine].ex === "b" ? 1 : 0]}` : `${t.executors[0]} · ${t.worktree || workDir(t)}`;
      preview = `<div class="preview" data-preview="${t.id}"><div class="ph"><b class="mono">${t.id}</b><span>${esc(t.title)}</span>${t.status === "ended" ? `<span class="tag ended">ENDED ${esc(ago(S.now - t.touched).toUpperCase())}</span><span class="ro">READ-ONLY</span>` : `${statusTag(t)}<span class="ro">LIVE</span>`}</div>
        <div class="ps"><span>${t.ws ? esc(wsOf(t.ws).name) : "no workspace"}</span><span>${esc(ex)}</span><span class="nav">match <b data-match>${sel.lines.length ? m + 1 : 0}</b> of ${sel.lines.length}<button data-act="mprev" aria-label="Previous match">↑</button><button data-act="mnext" aria-label="Next match">↓</button></span></div>
        <div class="pl" data-scroll="pl"><ul class="log">${logRows(t, { q: f.q.trim(), hit: hitLine, readonly: true })}</ul></div>
        <div class="pf"><button class="btn" data-act="openmatch" data-t="${t.id}">Open in workspace${t.status === "ended" ? " (read-only)" : ""}</button><button class="btn ghost" data-act="followup" data-t="${t.id}">Start follow-up ticket</button></div></div>`;
    }
    patch($("#center"), `<div class="search" data-view="search">
      <label class="sq"><span>Search sessions</span><input data-k="sq" id="sq" value="${esc(f.q)}" placeholder="what was said, a file, a command…" autocomplete="off"><kbd>⌘K</kbd></label>
      <div class="filters">${sl("Workspace:", "ws", [["all", "All"], ...D.workspaces.map((w) => [w.id, w.name]), ["recents", "Recents"]])}${sl("Status:", "status", [["all", "incl. ended"], ["live", "live only"], ["ended", "ended only"]])}${sl("Host:", "host", [["any", "any"], ["central", "central"], ["node", "node"]])}${sl("Date:", "date", [["any", "any time"], ["today", "today"], ["week", "this week"]])}
        <span class="count" data-count="search">${res.length} sessions · ${nMatch} matches</span></div>
      <div class="sbody"><div class="results" data-scroll="res">${groups.map((g) => `<h3>${esc(g.name.toUpperCase())} · ${g.list.length} SESSION${g.list.length > 1 ? "S" : ""}</h3>${g.list.map((r) => `<button class="res${r.t.id === f.sel ? " on" : ""}" data-act="rsel" data-t="${r.t.id}"><span class="r1"><span class="tid">${r.t.id}</span><span>${esc(r.t.title)}</span>${statusTag(r.t)}<span class="when">${r.t.status === "ended" ? ago(S.now - r.t.touched) : `today ${hhmm(r.t.touched)}`}</span></span><span class="snip">${snippet(r, f.q.trim())}</span></button>`).join("")}`).join("")}</div>${preview}</div></div>`);
    const hit = $("#center .preview li.hit");
    if (hit && S.scrollHit) { hit.scrollIntoView({ block: "center" }); S.scrollHit = false; }
  }

  function renderMain() {
    const el = $("#main");
    const log = el.querySelector(".mlog");
    const atBottom = !log || log.scrollHeight - log.scrollTop - log.clientHeight < 40;
    const rows = S.main.map((m) => {
      if (m.kind === "you") return `<div class="msg-you"><span class="w">You · ${hhmm(m.at)}</span>${esc(m.text)}</div>`;
      if (m.kind === "main") return `<div class="msg-main"><span class="w">Main · ${hhmm(m.at)}</span>${m.title ? `<b>${esc(m.title)}</b>` : ""}${m.table ? `<table><tr><td><b>Item</b></td><td><b>State</b></td></tr>${m.table.map((r) => `<tr><td>${esc(r[0])}</td><td>${esc(r[1])}</td></tr>`).join("")}</table>` : ""}${esc(m.text)}</div>`;
      return `<div class="behalf${m.fresh ? " new" : ""}" data-behalf="${m.ticket}"><span class="cap">Answered on your behalf · ${m.ticket} · ${hhmm(m.at)}</span>“${esc(m.q)}” → <b>${esc(m.a)}</b>, ${esc(m.why)}. ${m.overridden ? `<span class="over">overridden at ${hhmm(m.overridden)} → in your Inbox</span>` : `<button data-act="override" data-m="${m.id}">Override</button>`}</div>`;
    }).join("");
    S.main.forEach((m) => { m.fresh = false; });
    patch(el, `<div class="mh"><h2>Main</h2><span class="pill"><i></i>listening</span><span class="cap">global</span></div>
      <div class="mlog" data-scroll="mlog"><span class="cap">Main conversation</span>${rows}</div>
      <form class="mbox" data-form="main"><label><input data-k="main-in" id="main-in" value="${esc(S.mainDraft)}" placeholder="Ask Main…" autocomplete="off"><kbd>Alt+M</kbd></label></form>`);
    const nl = el.querySelector(".mlog");
    if (atBottom || S.mainScroll) { nl.scrollTop = nl.scrollHeight; S.mainScroll = false; }
  }

  function render() {
    renderSidebar();
    if (S.view === "home") renderHome();
    else if (S.view === "search") renderSearch();
    else renderWs();
    if (S.view !== "ws") $("#center").dataset.ctx = "";
    renderMain();
    document.title = `${S.inbox.length ? `(${S.inbox.length}) ` : ""}Pivot console v10`;
    document.body.dataset.view = S.view;
  }

  // ------------------------------------------------------------------ flash
  function flash(msg) {
    const f = $("#flash");
    f.textContent = msg;
    f.classList.add("on");
    clearTimeout(S.flashT);
    S.flashT = setTimeout(() => f.classList.remove("on"), 2600);
  }
  function closeDrawer() { document.body.classList.remove("drawer"); }

  // ------------------------------------------------------------------ Main replies (canned)
  function askMain(text) {
    S.main.push({ id: `m${S.msgSeq++}`, kind: "you", at: S.now, text });
    const id = (text.match(/T-\d+/i) || [])[0];
    const t = id && tk(id.toUpperCase());
    let reply;
    if (t) {
      const it = itemOf(t.id);
      reply = { title: `${t.id} · ${t.title}`, text: t.status === "ended" ? `It ended ${ago(S.now - t.touched)}: ${t.log[t.log.length - 1].text}.` : it ? `It waits on you: “${it.asked}” The card is in your Inbox.` : `It is running; last step ${hhmm(t.touched)}: ${t.log[t.log.length - 1].k.toLowerCase()} ${t.log[t.log.length - 1].text}`.trim() };
    } else {
      reply = { title: S.inbox.length ? `${S.inbox.length} wait on you` : "Nothing waits on you", text: S.inbox.length ? `Oldest first: ${S.inbox.slice().sort((a, b) => a.since - b.since).map((i) => i.ticket).join(", ")}. (Main's replies in this prototype are canned.)` : "I will put the next ask in your Inbox. (Main's replies in this prototype are canned.)" };
    }
    S.main.push(Object.assign({ id: `m${S.msgSeq++}`, kind: "main", at: S.now }, reply));
    S.mainScroll = true;
  }

  // ------------------------------------------------------------------ command entry
  function commands() {
    const list = [];
    const ft = focusedTicket();
    if (S.view === "ws" && ft) {
      for (const k of ["session", "diff", "editor", "terminal"]) list.push([`Open ${k} · ${ft}`, "pane", () => openPane(k, ft)]);
    }
    if (S.view === "ws" && layout().focus) {
      list.push(["Close focused pane", "pane", closeFocused]);
      list.push([layout().max ? "Restore layout" : "Maximise focused pane", "pane", toggleMax]);
    }
    list.push(["Go to Inbox", "view", () => { S.view = "home"; render(); }]);
    list.push(["Search sessions", "view", () => goSearch()]);
    for (const w of D.workspaces) list.push([`Switch to workspace ${w.name}`, "workspace", () => openWorkspace(w.id)]);
    for (const t of S.tickets) list.push([`Open session ${t.id} ${t.title}`, t.ws ? wsOf(t.ws).name : "Recents", () => openTicket(t.id)]);
    list.push([S.playing ? "Clock: pause" : "Clock: play", "clock", () => setClock(!S.playing)]);
    list.push(["Clock: 1x", "clock", () => setClock(S.playing, 1)], ["Clock: 4x", "clock", () => setClock(S.playing, 4)]);
    list.push(["Clock: +1 minute", "clock", () => { step(); render(); }], ["Clock: reset", "clock", resetClock]);
    return list;
  }
  let cmdSel = 0, cmdList = [];
  function cmdFilter() {
    const q = $("#cmd-in").value.trim();
    const words = q.toLowerCase().split(/\s+/).filter(Boolean);
    cmdList = commands().filter(([l, g]) => words.every((w) => `${l} ${g}`.toLowerCase().includes(w)));
    const m = q.match(/^new\s+(.+)/i);
    if (m) {
      const ws = S.view === "ws" && !S.ctx.startsWith("recent:") ? S.ctx : null;
      cmdList.unshift([`New ticket “${m[1]}” in ${ws ? wsOf(ws).name : "Recents"}`, "create", () => { const id = newTicket(m[1], ws); if (ws) S.expanded[ws] = true; render(); flash(`${id} started; it is in the sidebar. Click it to open its session.`); }]);
    }
    const s = q.match(/^(search|find)\s+(.+)/i);
    if (s) cmdList.unshift([`Search sessions for “${s[2]}”`, "view", () => goSearch(s[2])]);
    cmdSel = Math.min(cmdSel, Math.max(0, cmdList.length - 1));
    $("#cmd-list").innerHTML = cmdList.slice(0, 40).map(([l, g], i) => `<li class="${i === cmdSel ? "on" : ""}" data-ci="${i}" role="option"><span>${esc(l)}</span><span class="g">${esc(g)}</span></li>`).join("") || `<li>No command matches. Try “new &lt;title&gt;” or “search &lt;words&gt;”.</li>`;
    const on = $("#cmd-list li.on");
    if (on) on.scrollIntoView({ block: "nearest" });
  }
  function openCmd(prefill = "") {
    $("#cmd").hidden = false;
    $("#cmd-in").value = prefill;
    cmdSel = 0;
    cmdFilter();
    $("#cmd-in").focus();
  }
  function closeCmd() { $("#cmd").hidden = true; }
  function runCmd(i) {
    const c = cmdList[i];
    closeCmd();
    if (c) c[2]();
  }
  function goSearch(q) {
    if (q != null) S.search.q = q;
    S.view = "search";
    closeDrawer();
    render();
    const i = $("#sq");
    i.focus();
    i.setSelectionRange(i.value.length, i.value.length);
  }

  // ------------------------------------------------------------------ events
  document.addEventListener("click", (e) => {
    if (e.target.closest("#cmd-list li[data-ci]")) { runCmd(+e.target.closest("li").dataset.ci); return; }
    if (e.target === $("#cmd")) { closeCmd(); return; }
    const b = e.target.closest("[data-act]");
    if (!b) {
      const c = e.target.closest("[data-item]");
      if (c && S.homeFocus !== c.dataset.item) { S.homeFocus = c.dataset.item; render(); }
      return;
    }
    const a = b.dataset.act, tid = b.dataset.t, iid = b.dataset.i;
    switch (a) {
      case "drawer": document.body.classList.toggle("drawer"); break;
      case "new": openCmd("new "); break;
      case "search": goSearch(); break;
      case "home": S.view = "home"; closeDrawer(); render(); break;
      case "inbox": S.view = "home"; S.homeFocus = iid; closeDrawer(); render(); { const c = $(`[data-item="${iid}"]`); if (c) c.scrollIntoView({ block: "nearest" }); } break;
      case "fold": S.expanded[b.dataset.ws] = !S.expanded[b.dataset.ws]; renderSidebar(); break;
      case "ws": openWorkspace(b.dataset.ws); break;
      case "ticket": openTicket(tid); break;
      case "pick": S.sel[iid] = +b.dataset.opt; S.homeFocus = iid; render(); break;
      case "approve": { const it = itemById(iid); answer(iid, { opt: S.sel[iid] ?? Math.max(0, it.options.findIndex((o) => o.rec)) }); render(); break; }
      case "answer": answer(iid, { opt: +b.dataset.opt }); render(); break;
      case "reply": S.reply = iid; S.replyDraft = ""; S.homeFocus = iid; render(); $(`[data-reply="${iid}"]`).focus(); break;
      case "send": { const txt = S.replyDraft.trim(); if (!txt) { flash("Write a reply first"); break; } answer(iid, { reply: txt }); render(); break; }
      case "cancel": S.reply = null; S.replyDraft = ""; render(); break;
      case "seemain": { S.mainScroll = false; const last = [...document.querySelectorAll("#main .behalf")].pop(); if (last) { last.scrollIntoView({ block: "center" }); last.classList.remove("new"); void last.offsetWidth; last.classList.add("new"); } break; }
      case "override": override(b.dataset.m); render(); break;
      case "open": openPane(b.dataset.kind, tid); break;
      case "file": openPane("editor", tid, { file: b.dataset.file }); break;
      case "max": { const s = b.closest(".slot"); if (s) setFocus(s.dataset.leaf); toggleMax(); break; }
      case "close": { const s = b.closest(".slot"); if (s) setFocus(s.dataset.leaf); closeFocused(); break; }
      case "tab": { const L = layout(); const l = T.findLeaf(L, b.dataset.leaf); l.active = +b.dataset.i; L.focus = l.id; S.dirty = true; render(); break; }
      case "dsel": { const p = S.panes[b.dataset.pane]; p.sel = b.dataset.file; fillPane(paneEls.get(p.id), p); break; }
      case "etab": { const p = S.panes[b.dataset.pane]; p.file = b.dataset.file; fillPane(paneEls.get(p.id), p); break; }
      case "play": setClock(!S.playing); break;
      case "speed": setClock(S.playing, +b.dataset.speed); break;
      case "tick": step(); render(); break;
      case "reset": resetClock(); break;
      case "rsel": S.search.sel = tid; S.search.match = 0; S.scrollHit = true; render(); break;
      case "mprev": case "mnext": { const r = searchResults().find((x) => x.t.id === S.search.sel); if (r && r.lines.length) { S.search.match = (S.search.match + (a === "mnext" ? 1 : -1) + r.lines.length) % r.lines.length; S.scrollHit = true; render(); } break; }
      case "openmatch": { const r = searchResults().find((x) => x.t.id === tid); const line = r && r.lines.length ? r.lines[Math.min(S.search.match, r.lines.length - 1)] : null; openTicket(tid, { match: line }); break; }
      case "followup": { const src = tk(tid); const id = newTicket(`Follow-up to ${tid}`, src.ws); const nt = tk(id); nt.log[0].text = `follow-up citing ${tid} “${src.title}”; it does not resume ${tid}'s Executor`; if (src.ws) S.expanded[src.ws] = true; render(); flash(`${id} started in ${src.ws ? wsOf(src.ws).name : "Recents"}; it cites ${tid}`); break; }
    }
  });

  document.addEventListener("input", (e) => {
    const n = e.target;
    if (n.id === "sq") { S.search.q = n.value; S.search.match = 0; renderSearch(); return; }
    if (n.dataset.reply) { S.replyDraft = n.value; return; }
    if (n.id === "main-in") { S.mainDraft = n.value; return; }
    if (n.id === "cmd-in") { cmdSel = 0; cmdFilter(); return; }
    if (n.dataset.ed) {
      const p = S.panes[n.dataset.ed];
      p.buf[p.file] = n.value;
      p.dirty[p.file] = true;
      const el = paneEls.get(p.id);
      el.querySelector(".pane-f").innerHTML = edFoot(p, tk(p.ticket));
      const ln = el.querySelector(".ln");
      const rows = n.value.split("\n").length;
      if (ln.textContent.split("\n").length !== rows) ln.textContent = Array.from({ length: rows }, (_, i) => i + 1).join("\n");
      const tab = el.querySelector(".ed-tabs button.on");
      if (tab && !tab.textContent.endsWith("●")) tab.textContent += " ●";
    }
  });
  document.addEventListener("change", (e) => {
    const k = e.target.dataset.filter;
    if (k) { S.search[k] = e.target.value; S.search.match = 0; renderSearch(); }
  });
  document.addEventListener("scroll", (e) => {
    const n = e.target;
    if (n.dataset && n.dataset.ed) n.previousElementSibling.scrollTop = n.scrollTop;
  }, true);
  document.addEventListener("submit", (e) => {
    if (e.target.dataset.form === "main") {
      e.preventDefault();
      const v = S.mainDraft.trim();
      if (!v) return;
      S.mainDraft = "";
      askMain(v);
      render();
    }
  });

  document.addEventListener("keydown", (e) => {
    const code = e.code;
    const cmdOpen = !$("#cmd").hidden;
    if (cmdOpen) {
      if (code === "Escape") { e.preventDefault(); closeCmd(); return; }
      if (code === "ArrowDown" || code === "ArrowUp") { e.preventDefault(); cmdSel = Math.max(0, Math.min(cmdList.length - 1, cmdSel + (code === "ArrowDown" ? 1 : -1))); cmdFilter(); return; }
      if (code === "Enter") { e.preventDefault(); runCmd(cmdSel); return; }
      return;
    }
    if (e.altKey && code === "KeyX") { e.preventDefault(); openCmd(); return; }
    if (e.altKey && code === "KeyM") { e.preventDefault(); $("#main-in").focus(); return; }
    if (e.altKey && code === "KeyN") { e.preventDefault(); openCmd("new "); return; }
    if ((e.metaKey || e.ctrlKey || e.altKey) && code === "KeyK") { e.preventDefault(); goSearch(); return; }
    if (e.altKey && /^Digit[1-9]$/.test(code)) {
      e.preventDefault();
      const it = focusedItem();
      const tid = focusedTicket();
      const n = +code.slice(5) - 1;
      if (!it) { flash(tid ? `${tid} has nothing in your Inbox` : "No Inbox item is focused"); return; }
      if (!it.options[n]) { flash(`${it.ticket} has ${it.options.length} options`); return; }
      answer(it.id, { opt: n });
      render();
      return;
    }
    if (S.view === "ws" && e.altKey && code === "Enter") { e.preventDefault(); toggleMax(); return; }
    if (S.view === "ws" && e.altKey && code === "KeyW") { e.preventDefault(); closeFocused(); return; }
    if ((e.metaKey || e.ctrlKey) && code === "KeyS" && e.target.dataset.ed) {
      e.preventDefault();
      const p = S.panes[e.target.dataset.ed];
      p.dirty[p.file] = false;
      (p.saved ||= {})[p.file] = S.now;
      fillPane(paneEls.get(p.id), p);
      paneEls.get(p.id).querySelector("textarea").focus();
      return;
    }
    if (code === "Escape") {
      if (drag) { cancelDrag(); return; }
      if (S.reply) { S.reply = null; S.replyDraft = ""; render(); return; }
      if (S.view === "ws" && layout().max) { e.preventDefault(); toggleMax(); return; }
      if (document.body.classList.contains("drawer")) { closeDrawer(); return; }
    }
    if (code === "Enter" && e.target.dataset.term) {
      const p = S.panes[e.target.dataset.term];
      const t = tk(p.ticket);
      const cmd = e.target.value;
      e.target.value = "";
      if (cmd.trim() === "clear") p.hist = "";
      else { const out = shell(t, cmd); p.hist += `${p.hist ? "\n" : ""}${prompt(t)} ${cmd}${out ? `\n${out}` : ""}`; }
      const pre = paneEls.get(p.id).querySelector(".term pre");
      pre.textContent = p.hist;
      pre.scrollTop = pre.scrollHeight;
    }
  });

  // pointer: focus a slot, drag a gutter, drag a header to swap
  let drag = null;
  function cancelDrag() {
    if (!drag) return;
    drag.ghost && drag.ghost.remove();
    document.querySelectorAll(".slot.drop, .slot.dragging, .gut.drag").forEach((n) => n.classList.remove("drop", "dragging", "drag"));
    drag = null;
  }
  document.addEventListener("pointerdown", (e) => {
    const slot = e.target.closest(".slot");
    if (slot) setFocus(slot.dataset.leaf);
    const g = e.target.closest(".gut");
    if (g && e.button === 0) {
      e.preventDefault();
      const sp = g.parentElement;
      drag = { type: "gut", g, sp, node: findSplit(layout().root, g.dataset.gut) };
      g.classList.add("drag");
      return;
    }
    const h = e.target.closest("[data-drag]");
    if (h && e.button === 0 && !e.target.closest("button") && !layout().max) {
      drag = { type: "pane", from: slot.dataset.leaf, x: e.clientX, y: e.clientY, label: h.querySelector(".kind").textContent + " " + h.querySelector(".num").textContent, started: false };
    }
  });
  function findSplit(node, id) {
    if (!node || node.t === "leaf") return null;
    return node.id === id ? node : findSplit(node.a, id) || findSplit(node.b, id);
  }
  document.addEventListener("pointermove", (e) => {
    if (!drag) return;
    if (drag.type === "gut") {
      const r = drag.sp.getBoundingClientRect();
      const v = drag.node.dir === "v";
      const ratio = Math.min(0.85, Math.max(0.15, v ? (e.clientY - r.top) / r.height : (e.clientX - r.left) / r.width));
      drag.node.ratio = Math.round(ratio * 1000) / 1000;
      const [a, , b] = drag.sp.children;
      a.style.flex = `${drag.node.ratio} 1 0px`;
      b.style.flex = `${1 - drag.node.ratio} 1 0px`;
      return;
    }
    if (!drag.started) {
      if (Math.hypot(e.clientX - drag.x, e.clientY - drag.y) < 6) return;
      drag.started = true;
      drag.ghost = Object.assign(document.createElement("div"), { className: "drag-ghost", textContent: `${drag.label} · drop on a pane to swap` });
      document.body.appendChild(drag.ghost);
      document.querySelector(`.slot[data-leaf="${drag.from}"]`).classList.add("dragging");
    }
    drag.ghost.style.left = `${e.clientX + 12}px`;
    drag.ghost.style.top = `${e.clientY + 10}px`;
    const over = document.elementFromPoint(e.clientX, e.clientY);
    const target = over && over.closest(".slot");
    document.querySelectorAll(".slot.drop").forEach((n) => n.classList.remove("drop"));
    if (target && target.dataset.leaf !== drag.from) target.classList.add("drop");
    drag.to = target && target.dataset.leaf !== drag.from ? target.dataset.leaf : null;
  });
  document.addEventListener("pointerup", () => {
    if (!drag) return;
    const d = drag;
    cancelDrag();
    if (d.type === "pane" && d.started && d.to) {
      T.swap(layout(), d.from, d.to);
      S.dirty = true;
      render();
      flash("Swapped the two panes; every other pane kept its slot");
    }
  });

  // ------------------------------------------------------------------ deep links
  // ?view=home|ws|search &ws=pivot &t=T-142 &panes=session,diff,editor,terminal &max=1
  // &q=zod &sel=T-131 &at=11:30 &play=1 &speed=4 &expand=pivot,cataly
  function boot() {
    const u = new URLSearchParams(location.search);
    if (u.get("at")) {
      const [h, m] = u.get("at").split(":").map(Number);
      const target = h * 60 + (m || 0);
      while (S.now < target) step();
    }
    for (const w of (u.get("expand") || "").split(",").filter(Boolean)) S.expanded[w] = true;
    const t = u.get("t") && tk(u.get("t"));
    if (u.get("panes") && t) {
      for (const k of u.get("panes").split(",")) openPane(k, t.id);
      const L = layout();
      L.focus = T.leaves(L.root)[0].id;
      if (u.get("max")) L.max = L.focus;
    } else if (t) openTicket(t.id);
    else if (u.get("ws")) openWorkspace(u.get("ws"));
    if (u.get("view") === "search" || u.get("q")) {
      S.search.q = u.get("q") || "";
      S.search.sel = u.get("sel") || null;
      S.view = "search";
      S.scrollHit = true;
    }
    if (u.get("view") === "home") S.view = "home";
    S.dirty = true;
    render();
    if (u.get("speed")) S.speed = +u.get("speed") === 4 ? 4 : 1;
    if (u.get("play")) setClock(true);
  }
  boot();
})();
