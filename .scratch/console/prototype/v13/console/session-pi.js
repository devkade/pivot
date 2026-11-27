// Pivot console prototype v12 · session style A — Pi coding agent.
//
// A web rendering of Pi's interactive transcript: a filled bubble for the prompt,
// dim italic thinking folded behind a `✻ Thinking…` line, one framed card per tool
// call tinted by its state (success / error / still running) with the call's args in
// the header and its output clipped behind an expand toggle, and the footer bar
// (cwd (branch) · ↑ ↓ R W · cost · context · model).
//
// Pi sources each element follows:
//   user bubble      src/ui/styles/messages/user.ts, src/ui/transcript/messages/user-message.tsx
//   assistant prose  src/ui/styles/messages/assistant.ts, messages/assistant-message.tsx
//   thinking         messages/assistant-message.tsx (`✻ Thinking…`, then `Thought for 12s`)
//   tool card + heads src/ui/transcript/tool-block.tsx, src/ui/styles/tools/{read,edit,write,bash}.ts
//   `$ command` head src/ui/styles/transcript/exec-run.ts (bold `$ command`, output tail)
//   diff rows        @oh-my-pi/pi-tui/src/text/diff.ts (sign+line gutter, tinted rows)
//   footer           src/ui/status/footer.tsx + format.ts (counters ↑ ↓ R W, %/window)
(function () {
  const STYLE = "pi";

  // Rows a collapsed body keeps. Pi's own windows are read 12 / write 6 / bash 20 /
  // a trimmed diff ~40; the web column is narrower, so the long ones are trimmed more.
  const READ_ROWS = 12;
  const WRITE_ROWS = 6;
  const OUT_ROWS = 10;
  const DIFF_ROWS = 14;

  // The window the footer's context percent is taken against (fake data has no window).
  const WINDOW = 200000;

  // ─── small formatters ────────────────────────────────────────────────────

  /** `1200` → `1.2K`, `1234567` → `1.2M`; Pi's formatNumber. */
  function num(n) {
    n = Number(n) || 0;
    if (n < 1000) return String(Math.round(n));
    const trim1 = (v) => {
      const s = v.toFixed(1);
      return s.endsWith(".0") ? s.slice(0, -2) : s;
    };
    if (n < 10000) return `${trim1(n / 1000)}K`;
    if (n < 1e6) return `${Math.round(n / 1000)}K`;
    if (n < 1e7) return `${trim1(n / 1e6)}M`;
    return `${Math.round(n / 1e6)}M`;
  }

  function usd(n) {
    return `$${(Number(n) || 0).toFixed(3)}`;
  }

  /** A work dir shortened to its last segments, the way the footer keeps its line. */
  function shortDir(p) {
    const parts = String(p || "").split("/");
    return parts.length > 4 ? `…/${parts.slice(-3).join("/")}` : String(p || "");
  }

  /** `:12-40` of a read's offset/limit ("" when neither is set). */
  function rangeOf(args) {
    if (args.offset === undefined && args.limit === undefined) return "";
    const start = Number(args.offset) || 1;
    const end = args.limit !== undefined ? start + Number(args.limit) - 1 : "";
    return `:${start}${end !== "" ? `-${end}` : ""}`;
  }

  /** Text split into lines, the final empty line (a trailing newline) dropped. */
  function lines(text) {
    const all = String(text === undefined || text === null ? "" : text).split("\n");
    if (all.length > 1 && all[all.length - 1] === "") all.pop();
    return all;
  }

  function diffStats(res) {
    let added = 0;
    let removed = 0;
    for (const pair of (res && res.diff) || []) {
      if (pair[0] === "+") added++;
      else if (pair[0] === "-") removed++;
    }
    return { added, removed };
  }

  // ─── bodies ──────────────────────────────────────────────────────────────

  /** A text's lines as pre rows, optionally numbered (read, write content). */
  function outputRows(text, H, numbered, start) {
    return lines(text).map(
      (line, i) =>
        `<span class="pl">${numbered ? `<i>${start + i}</i>` : ""}${H.tx(line) || "&nbsp;"}</span>`,
    );
  }

  /** An edit's diff rows: `+12` / `-7` / ` 9` gutter, add/del classes for the tint. */
  function diffRows(res, H) {
    const rows = [];
    let oldNo = Number(res.firstLine) || 1;
    let newNo = oldNo;
    for (const pair of res.diff || []) {
      const sign = pair[0];
      const text = pair[1];
      let n;
      if (sign === "-") n = oldNo++;
      else if (sign === "+") n = newNo++;
      else {
        n = newNo;
        oldNo++;
        newNo++;
      }
      const cls = sign === "+" ? " add" : sign === "-" ? " del" : "";
      rows.push(
        `<span class="row${cls}"><i class="g">${sign === " " ? " " : sign}${n}</i>${H.tx(text) || "&nbsp;"}</span>`,
      );
    }
    return rows;
  }

  /**
   * The rows of a tool body inside one `<pre>`, clipped to `limit` rows with the
   * expand row Pi puts under (or above) a shortened preview. Both directions of the
   * toggle are `data-act="sfold"`, so the app flips the state and re-renders.
   */
  function rowsBlock(rows, open, key, limit, tail, cls, attrs) {
    if (rows.length === 0) return "";
    const over = rows.length > limit;
    const more = (n) =>
      `<span class="pi-more" data-act="sfold" data-key="${key}" role="button">… ${n}줄 더 <span class="pi-hint">(펼치기)</span></span>`;
    const less = `<span class="pi-more" data-act="sfold" data-key="${key}" role="button"><span class="pi-hint">접기</span></span>`;
    let shown;
    if (!over) shown = rows;
    else if (open) shown = [...rows, less];
    else if (tail) shown = [more(rows.length - limit), ...rows.slice(rows.length - limit)];
    else shown = [...rows.slice(0, limit), more(rows.length - limit)];
    return `<pre class="pi-pre${cls ? ` ${cls}` : ""}"${attrs || ""}>${shown.join("")}</pre>`;
  }

  // ─── tool call ───────────────────────────────────────────────────────────

  /** The call's header: the tool name in bold and its arguments, Pi's one-line head. */
  function head(t, tool, args, res, H) {
    const p = args || {};
    const chip = (path) => (path ? H.fileChip(t.id, path) : "");
    switch (tool) {
      case "read":
        return `<b>read</b><span class="pi-tgt">${p.path ? chip(p.path) : ""}<span class="pi-rng">${rangeOf(p)}</span></span>`;
      case "bash":
        return `<code class="pi-cmd">$ ${H.tx(p.command || "")}</code>`;
      case "edit": {
        const stats = diffStats(res);
        const counts =
          stats.added || stats.removed
            ? ` <span class="pi-stats">${stats.added ? `<b class="pi-add">+${stats.added}</b>` : ""}${
                stats.removed ? `<b class="pi-del">-${stats.removed}</b>` : ""
              }</span>`
            : "";
        return `<b>edit</b>${p.path ? ` ${chip(p.path)}` : ""}${counts}`;
      }
      case "write": {
        const n = lines(p.content).length;
        return `<b>write</b>${p.path ? ` ${chip(p.path)}` : ""}${n ? ` <span class="pi-n">${n}줄</span>` : ""}`;
      }
      case "grep":
        return `<b>grep</b> <code>${H.tx(p.pattern || "")}</code>${p.path ? ` <span class="pi-path">${H.esc(p.path)}</span>` : ""}${
          p.glob ? ` <span class="pi-path">${H.esc(p.glob)}</span>` : ""
        }`;
      case "find":
        return `<b>find</b> <code>${H.tx(p.pattern || "")}</code>${p.path ? ` <span class="pi-path">${H.esc(p.path)}</span>` : ""}`;
      case "ls":
        return `<b>ls</b> <span class="pi-path">${H.esc(p.path || ".")}</span>`;
      default:
        return `<b>${H.esc(tool)}</b>`;
    }
  }

  /** The call's body: output / numbered content / diff, always clipped by rowsBlock. */
  function body(t, tool, args, res, open, key, H) {
    const p = args || {};
    if (!res) return `<div class="pi-tool-f st-wait">실행 중… 결과 없음</div>`;
    if (res.isError)
      return rowsBlock(outputRows(res.text, H, false), open, key, OUT_ROWS, tool === "bash", "pi-err pi-out");
    if (tool === "read")
      return rowsBlock(outputRows(res.text, H, true, Number(p.offset) || 1), open, key, READ_ROWS, false);
    if (tool === "edit") {
      const rows = diffRows(res, H);
      if (rows.length) return rowsBlock(rows, open, key, DIFF_ROWS, false, "pi-diff", ' data-diff="1"');
      return rowsBlock(outputRows(res.text, H, false), open, key, OUT_ROWS, false, "pi-out");
    }
    if (tool === "write") {
      const code = lines(p.content).length ? rowsBlock(outputRows(p.content, H, true, 1), open, key, WRITE_ROWS, false) : "";
      const first = lines(res.text)[0];
      return `${code}${first ? `<div class="pi-tool-f">${H.tx(first)}</div>` : ""}`;
    }
    return rowsBlock(outputRows(res.text, H, false), open, key, OUT_ROWS, tool === "bash", "pi-out");
  }

  /** One tool call: head, state-tinted card, body, expand toggle. */
  function toolCall(t, e, call, res, i, H) {
    const tool = call.tool || "tool";
    const key = `${STYLE}:${e.id}:${i}`;
    const open = H.isOpen(key, false);
    const status = !res ? "running" : res.isError ? "error" : "done";
    // Text glyphs, not Pi's ✔ preset: U+2714 is an emoji code point and the console draws no emoji.
    const glyph = status === "error" ? "✘" : status === "running" ? "⟳" : "✓";
    return `<div class="pi-tool st-${status}" data-tool="${H.esc(tool)}" data-status="${status}">
      <div class="pi-tool-h"><span class="pi-g" aria-hidden="true">${glyph}</span>${head(t, tool, call.args || {}, res, H)}</div>
      ${body(t, tool, call.args || {}, res, open, key, H)}
    </div>`;
  }

  // ─── one run (a turn) ────────────────────────────────────────────────────

  /** Thinking: dim italic Markdown behind a `✻ Thinking…` line, folded by default. */
  function think(e, step, i, H) {
    const key = `${STYLE}:${e.id}:${i}`;
    const open = H.isOpen(key, false);
    return `<div class="pi-think" data-thinking data-open="${open ? "1" : "0"}" data-act="sfold" data-key="${key}" role="button" tabindex="0" aria-expanded="${open}">
      <div class="pi-think-h"><span class="pi-star" aria-hidden="true">✻</span><b>Thinking…</b><span class="pi-hint">${
        open ? "접기" : "펼치기"
      }</span></div>
      <div class="pi-think-b">${H.mdBlock(step.text)}</div>
    </div>`;
  }

  /** The turn's usage line, Pi's `↑ ↓ R W · $…` row under an assistant turn. */
  function usageLine(e) {
    const u = e.usage || {};
    const parts = [];
    if (u.input) parts.push(`↑${num(u.input)}`);
    if (u.output) parts.push(`↓${num(u.output)}`);
    if (u.cacheRead) parts.push(`R${num(u.cacheRead)}`);
    if (u.cacheWrite) parts.push(`W${num(u.cacheWrite)}`);
    if (u.cost) parts.push(usd(u.cost));
    if (parts.length === 0) return "";
    return `<div class="pi-usage">${parts.map((p) => `<span>${p}</span>`).join("")}</div>`;
  }

  /** A run entry: every step in order, results folded onto their calls. */
  function turn(t, e, ctx, H) {
    const steps = e.steps || [];
    const results = {};
    for (const s of steps) if (s.kind === "tool_result" && s.callId) results[s.callId] = s;
    const out = [];
    steps.forEach((s, i) => {
      if (s.kind === "thinking") out.push(think(e, s, i, H));
      else if (s.kind === "assistant") out.push(`<div class="pi-a">${H.mdBlock(s.text)}</div>`);
      else if (s.kind === "tool_call") out.push(toolCall(t, e, s, results[s.callId], i, H));
    });
    return `<div class="ent e-run pi-turn${ctx.hit === e.id ? " hit" : ""}" data-entry="${e.id}" data-turn="${e.id}">
      <div class="pi-sep"><span>${H.hhmm(e.at)}</span></div>
      ${out.join("")}
      ${usageLine(e)}
    </div>`;
  }

  // ─── messages ────────────────────────────────────────────────────────────

  /** A person/Main message: Pi's filled prompt bubble, labelled with sender and time. */
  function bubble(t, e, ctx, H, who, tag) {
    const cls = e.k === "main" ? "e-main" : "e-you";
    return `<div class="ent ${cls}${ctx.hit === e.id ? " hit" : ""}" data-entry="${e.id}">
      <div class="pi-user-h"><b>${H.esc(who)}</b><span>${H.hhmm(e.at)}</span><span class="pi-tag">${tag}</span></div>
      <div class="pi-user-b">${H.mdBlock(e.text)}</div>
    </div>`;
  }

  // ─── footer ──────────────────────────────────────────────────────────────

  function footer(t, H) {
    const runs = (t.log || []).filter((e) => e.k === "run");
    const sum = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 };
    for (const r of runs) {
      const u = r.usage || {};
      sum.input += u.input || 0;
      sum.output += u.output || 0;
      sum.cacheRead += u.cacheRead || 0;
      sum.cacheWrite += u.cacheWrite || 0;
      sum.cost += u.cost || 0;
    }
    const last = runs[runs.length - 1];
    const dir = H.workDir(t) || "";
    const branch = H.branch(t);
    const parts = [
      `<span class="pi-cwd" title="${H.esc(dir)}">${H.esc(shortDir(dir))}${
        branch ? ` <span class="pi-br">(${H.esc(branch)})</span>` : ""
      }</span>`,
    ];
    if (runs.length) {
      for (const [value, glyph] of [
        [sum.input, "↑"],
        [sum.output, "↓"],
        [sum.cacheRead, "R"],
        [sum.cacheWrite, "W"],
      ])
        if (value) parts.push(`<span class="pi-cnt">${glyph}${num(value)}</span>`);
      if (sum.cost) parts.push(`<span class="pi-cnt">${usd(sum.cost)}</span>`);
      const u = last.usage || {};
      const tokens = (u.input || 0) + (u.cacheRead || 0) + (u.cacheWrite || 0);
      if (tokens)
        parts.push(`<span class="pi-ctx">${((tokens / WINDOW) * 100).toFixed(1)}%/${num(WINDOW)}</span>`);
      if (last.model)
        parts.push(
          `<span class="pi-model">${H.esc(last.model)}${
            last.thinkingLevel ? ` <span class="pi-lvl">• ${H.esc(last.thinkingLevel)}</span>` : ""
          }</span>`,
        );
    }
    return `<div class="pi-foot">${parts.join("")}</div>`;
  }

  // ─── the style ───────────────────────────────────────────────────────────

  const Style = {
    label: "A · Pi 코딩 에이전트",

    entry(t, e, ctx, H) {
      ctx = ctx || {};
      const hit = ctx.hit === e.id ? " hit" : "";
      if (e.k === "report") return H.reportHtml(t.id, e, ctx);
      if (e.k === "run") return turn(t, e, ctx, H);
      if (e.k === "main") return bubble(t, e, ctx, H, "Main", "작업 지시");
      if (e.k === "you") return bubble(t, e, ctx, H, "나", "메시지");
      if (e.k === "exec") return `<div class="ent e-exec pi-a${hit}" data-entry="${e.id}">${H.mdBlock(e.text)}</div>`;
      if (e.k === "ask")
        return `<div class="ent e-ask pi-ask${hit}" data-entry="${e.id}">
          <div class="pi-ask-h"><b>${H.esc(e.by || "Executor")}</b><span>가 물음 · ${H.hhmm(e.at)}</span></div>
          ${e.next ? `<div class="pi-q"><p>${H.tx(e.next.text)}</p>${H.optionsHtml(t.id, e, ctx)}</div>` : ""}
        </div>`;
      if (e.k === "sys")
        return `<div class="ent e-sys pi-sys${e.next ? " has-q" : ""}${hit}" data-entry="${e.id}">
          <div class="pi-sys-h"><b>시스템</b><span>${H.hhmm(e.at)}</span></div>
          <div class="pi-sys-b">${H.tx(e.text)}</div>
          ${e.next ? `<div class="pi-q"><p>${H.tx(e.next.text)}</p>${H.optionsHtml(t.id, e, ctx)}</div>` : ""}
        </div>`;
      return `<div class="ent e-${H.esc(e.k)}${hit}" data-entry="${e.id}">${H.tx(e.text)}</div>`;
    },

    footer,
  };

  window.SessionStyles = window.SessionStyles || {};
  window.SessionStyles.pi = Style;
})();
