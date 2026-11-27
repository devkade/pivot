// Pivot console prototype v12 — session style B: Pivot's own renderer, ported from DOM building to HTML strings.
//
// Ported from prototype v8's renderer/, which mirrors packages/host/src/server/static on Pivot's main:
//   tools.js      → parseArgs / prettyArgs / toolSummary / clipBody / shortPath
//   model.js      → buildRows' call↔result pairing by callId, summarize, the fold levels
//   transcript.js → countsText, toolCard, thoughtLine, stepsRow, thoughtRow, assistantMeta
//   markdown.js   → renderMarkdown (fallback only; the app's H.mdBlock is used when present)
//
// The fold rule (docs/architecture/overview.md, "How a run is folded"): a run is shut or open. Shut draws one line
// carrying the counts, the first error's tool and output line, and the last progress; open draws one row per step,
// each card and thought starting shut, an errored card open. No level may hide an error, and a thought is never drawn
// as a bare label: shut it is a label + its size, open it is the text.
//
// Every fold decision is read from H.isOpen (the app's override map), and every toggle is one `data-act="sfold"`
// element, so a re-render keeps what the person opened. Keys are `${style}:${entryId}:${n}`.
(function () {
  const STYLE = "pivot";
  const ICON = { running: "\u25cc", done: "\u2713", error: "\u2717" };

  // ------------------------------------------------------------------ text helpers
  const ESCAPES = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
  const escapeHtml = (text) => String(text ?? "").replace(/[&<>"']/g, (char) => ESCAPES[char]);
  const esc = (H, text) => (H && typeof H.esc === "function" ? H.esc(text) : escapeHtml(text));
  const tx = (H, text) => (H && typeof H.tx === "function" ? H.tx(text) : escapeHtml(text));
  const hhmm = (H, at) => (H && typeof H.hhmm === "function" ? H.hhmm(at) : "");

  // ------------------------------------------------------------------ markdown.js (port, fallback)
  const SPAN = "\u0000";

  function inline(raw) {
    const codes = [];
    let text = escapeHtml(raw).replace(/`([^`\n]+)`/g, (_match, code) => {
      codes.push(code);
      return `${SPAN}${codes.length - 1}${SPAN}`;
    });
    text = text.replace(/\[([^\]\n]+)\]\(([^)\s]+)\)/g, (match, label, href) =>
      /^https?:\/\//i.test(href) ? `<a href="${href}" target="_blank" rel="noopener noreferrer">${label}</a>` : match,
    );
    text = text
      .replace(/\*\*([^\n]+?)\*\*/g, "<strong>$1</strong>")
      .replace(/(^|[\s(])\*([^*\n]+?)\*/g, "$1<em>$2</em>")
      .replace(/(^|[\s(])_([^_\n]+?)_/g, "$1<em>$2</em>");
    return text.replace(new RegExp(`${SPAN}(\\d+)${SPAN}`, "g"), (_match, index) => `<code>${codes[Number(index)]}</code>`);
  }

  const HEADING = /^(#{1,6})\s+(.*)$/;
  const BULLET = /^\s*[-*+]\s+(.*)$/;
  const NUMBER = /^\s*\d+[.)]\s+(.*)$/;
  const QUOTE = /^>\s?(.*)$/;
  const RULE = /^(?:-{3,}|\*{3,}|_{3,})$/;
  const FENCE = /^```(\S*)\s*$/;
  const isBlockStart = (line) =>
    HEADING.test(line) || BULLET.test(line) || NUMBER.test(line) || QUOTE.test(line) || RULE.test(line) || FENCE.test(line) || line.trim() === "";

  /** Markdown subset for assistant text; escape-first, so model output can never inject markup. */
  function renderMarkdown(source) {
    const lines = String(source ?? "").split("\n");
    const out = [];
    let at = 0;
    while (at < lines.length) {
      const line = lines[at];
      const fence = FENCE.exec(line);
      if (fence) {
        const body = [];
        at += 1;
        while (at < lines.length && !/^```\s*$/.test(lines[at])) body.push(lines[at++]);
        at += 1;
        out.push(`<div class="code-block"><pre><code>${escapeHtml(body.join("\n"))}</code></pre></div>`);
        continue;
      }
      if (line.trim() === "") {
        at += 1;
        continue;
      }
      if (RULE.test(line.trim())) {
        out.push("<hr />");
        at += 1;
        continue;
      }
      const heading = HEADING.exec(line);
      if (heading) {
        const level = Math.min(heading[1].length + 1, 6);
        out.push(`<h${level}>${inline(heading[2])}</h${level}>`);
        at += 1;
        continue;
      }
      if (QUOTE.test(line)) {
        const body = [];
        while (at < lines.length && QUOTE.test(lines[at])) body.push(QUOTE.exec(lines[at++])[1]);
        out.push(`<blockquote>${inline(body.join("\n")).replace(/\n/g, "<br />")}</blockquote>`);
        continue;
      }
      const ordered = NUMBER.test(line) && !BULLET.test(line);
      if (BULLET.test(line) || ordered) {
        const pattern = ordered ? NUMBER : BULLET;
        const items = [];
        while (at < lines.length && pattern.test(lines[at])) items.push(pattern.exec(lines[at++])[1]);
        const tag = ordered ? "ol" : "ul";
        out.push(`<${tag}>${items.map((item) => `<li>${inline(item)}</li>`).join("")}</${tag}>`);
        continue;
      }
      const paragraph = [];
      while (at < lines.length && !isBlockStart(lines[at])) paragraph.push(lines[at++]);
      out.push(`<p>${inline(paragraph.join("\n")).replace(/\n/g, "<br />")}</p>`);
    }
    return out.join("");
  }

  /** The app's H.mdBlock fills placeholders and knows tables; the port is only the stand-in when it is absent. */
  const mdBlock = (H, text) => (H && typeof H.mdBlock === "function" ? H.mdBlock(text) : renderMarkdown(text));

  // ------------------------------------------------------------------ tools.js (port)
  const SUMMARY_MAX = 200;
  const BODY_MAX = 4000;
  const BODY_HEAD = 2000;

  // Top-level scalar fields of JSON that does not parse: the core cuts long arguments mid-string.
  const SCALAR = /"([A-Za-z_]\w*)"\s*:\s*(?:"((?:[^"\\]|\\.)*)(?:"|$)|(-?\d+(?:\.\d+)?|true|false))/g;

  function scan(raw) {
    const values = {};
    for (const match of raw.matchAll(SCALAR)) {
      values[match[1]] = match[2] === undefined ? JSON.parse(match[3]) : match[2].replace(/\\n/g, "\n").replace(/\\"/g, '"').replace(/\\\\/g, "\\");
    }
    return Object.keys(values).length === 0 ? undefined : values;
  }

  /** The v12 data hands args as objects; tools.js was written for the core's JSON string, so stringify at the door. */
  const argsText = (args) => {
    if (typeof args === "string") return args;
    if (args === undefined || args === null) return "";
    try {
      return JSON.stringify(args);
    } catch {
      return "";
    }
  };

  function parseArgs(args) {
    const raw = argsText(args);
    const truncated = raw.endsWith("...");
    if (raw === "") return { values: undefined, truncated, raw, partial: false };
    if (!truncated) {
      try {
        const parsed = JSON.parse(raw);
        if (parsed !== null && typeof parsed === "object") return { values: parsed, truncated: false, raw, partial: false };
      } catch {
        // not JSON after all: the scan below still finds its fields
      }
    }
    return { values: scan(raw), truncated, raw, partial: true };
  }

  /** The Arguments section: pretty JSON when the arguments parsed whole, the raw text when the core cut them. */
  function prettyArgs(args) {
    const { values, truncated, raw, partial } = parseArgs(args);
    return values === undefined || partial
      ? { text: raw, truncated, pretty: false }
      : { text: JSON.stringify(values, undefined, 2), truncated: false, pretty: true };
  }

  const HOME = /^\/(?:Users|home)\/[^/]+(?=\/|$)/;
  const shortPath = (path) => (typeof path === "string" ? path.replace(HOME, "~") : "");
  const firstLine = (value) => (typeof value === "string" ? (value.split("\n").find((line) => line.trim() !== "") ?? "") : "");
  const pairs = (values) =>
    Object.entries(values)
      .map(([key, value]) => `${key}=${typeof value === "string" ? value : JSON.stringify(value)}`)
      .join(" ");
  const collapse = (text) => text.replace(/\s+/g, " ").trim();
  const cut = (text) => (text.length > SUMMARY_MAX ? `${text.slice(0, SUMMARY_MAX - 1)}\u2026` : text);

  const SUMMARIES = {
    bash: (v) => `$ ${firstLine(v.command)}`,
    read: (v) => shortPath(v.path ?? v.file_path ?? v.filePath),
    write: (v) => shortPath(v.path ?? v.file_path ?? v.filePath),
    edit: (v) => shortPath(v.path ?? v.file_path ?? v.filePath),
    grep: (v) => [v.pattern, shortPath(v.path ?? v.glob ?? "")].filter((piece) => piece !== "").join(" · "),
    find: (v) => [v.pattern, shortPath(v.path ?? "")].filter((piece) => piece !== "").join(" · "),
    ls: (v) => shortPath(v.path ?? "."),
  };

  /** The one line next to a tool's name in a shut card. Empty when the arguments say nothing readable. */
  function toolSummary(tool, args) {
    const { values } = parseArgs(args);
    if (values === undefined) return cut(collapse(argsText(args)));
    const summary = SUMMARIES[tool];
    return cut(collapse(summary ? summary(values) : pairs(values)));
  }

  /** `{ text, total, clipped }`: a body over the threshold shows its head and offers the rest. */
  function clipBody(text) {
    const whole = typeof text === "string" ? text : "";
    if (whole.length <= BODY_MAX) return { text: whole, total: whole.length, clipped: false };
    return { text: whole.slice(0, BODY_HEAD), total: whole.length, clipped: true };
  }

  // ------------------------------------------------------------------ model.js (port)
  const abbreviate = (count) => {
    if (!Number.isFinite(count)) return "0";
    if (count < 1000) return String(count);
    if (count < 1e6) return `${(count / 1000).toFixed(count < 1e4 ? 1 : 0)}k`;
    return `${(count / 1e6).toFixed(1)}M`;
  };
  const formatUsage = (usage) =>
    `\u2191${abbreviate(usage.input)} \u2193${abbreviate(usage.output)} R${abbreviate(usage.cacheRead)} W${abbreviate(usage.cacheWrite)}`;
  const formatCost = (cost) => (Number.isFinite(cost) ? `$${cost.toFixed(3)}` : "");
  const shortModel = (model) => (typeof model === "string" && model.includes("/") ? model.slice(model.lastIndexOf("/") + 1) : (model ?? ""));

  const ERROR_LINE_MAX = 120;
  function firstLineOf(text) {
    const line = (typeof text === "string" ? text : "").split("\n").map((piece) => piece.trim()).find((piece) => piece !== "") ?? "";
    return line.length > ERROR_LINE_MAX ? `${line.slice(0, ERROR_LINE_MAX - 1)}\u2026` : line;
  }

  /** `isError` is a boolean in the contract, but a message string also appears; both are an error, and its text is kept. */
  const resultText = (result) => {
    if (!result) return "";
    if (typeof result.text === "string" && result.text !== "") return result.text;
    return typeof result.isError === "string" ? result.isError : "";
  };
  const isErrored = (result) => !!result && (result.isError === true || (typeof result.isError === "string" && result.isError !== ""));

  function toolItem(step, at) {
    const tool = step.tool ?? "tool";
    const args = argsText(step.args);
    return { kind: "tool", at: step.at ?? at, tool, args, callId: step.callId, summary: toolSummary(tool, args), status: "running", result: undefined };
  }

  /** A result pairs with its call by `callId`; without one (an older core) it closes the oldest open call of the same tool. */
  function closeCall(open, byCallId, step, at) {
    const found = step.callId === undefined ? undefined : byCallId.get(step.callId);
    const item = found ?? open.find((candidate) => candidate.tool === (step.tool ?? "tool"));
    if (!item) return false;
    open.splice(open.indexOf(item), 1);
    item.result = { at: step.at ?? at, text: resultText(step), isError: step.isError, diff: step.diff, firstLine: step.firstLine };
    item.status = isErrored(step) ? "error" : "done";
    return true;
  }

  /** One run's steps → the items the run draws, in step order. A tool result never draws its own row when its call did. */
  function buildItems(steps, at) {
    const items = [];
    const open = [];
    const byCallId = new Map();
    for (const step of steps || []) {
      if (step.kind === "thinking") {
        const text = String(step.text ?? "");
        if (text.trim() === "") continue; // a blank part is not a thought: it would be a false count
        items.push({ kind: "thinking", at: step.at ?? at, text });
        continue;
      }
      if (step.kind === "assistant") {
        const text = String(step.text ?? "");
        if (text.trim() === "") continue;
        items.push({ kind: "assistant", at: step.at ?? at, text });
        continue;
      }
      if (step.kind === "tool_call") {
        const item = toolItem(step, at);
        if (item.callId !== undefined) byCallId.set(item.callId, item);
        open.push(item);
        items.push(item);
        continue;
      }
      if (step.kind === "tool_result") {
        if (!closeCall(open, byCallId, step, at)) {
          // A result whose call is not in this entry still has to be readable.
          items.push({
            kind: "tool",
            at: step.at ?? at,
            tool: step.tool ?? "tool",
            args: "",
            summary: "",
            status: isErrored(step) ? "error" : "done",
            result: { at: step.at ?? at, text: resultText(step), isError: step.isError, diff: step.diff, firstLine: step.firstLine },
          });
        }
      }
    }
    return items;
  }

  /** What a shut run line says: counts from every item (never a preview), the first error, and the newest progress. */
  function summarize(items) {
    const tools = items.filter((item) => item.kind === "tool");
    const thoughts = items.filter((item) => item.kind === "thinking");
    const errors = tools.filter((item) => item.status === "error");
    const progress = tools.filter((item) => item.tool === "progress").at(-1);
    // v12 runs carry no `progress` call, so the newest tool that actually said something stands in for the heartbeat:
    // its summary is where the run's own account of how far it got stops. `ls .` or a bare tool name says nothing a
    // counts line does not, so those are skipped rather than drawn as "마지막 · .".
    const told = [...tools].reverse().find((item) => item.status !== "error" && item.summary && item.summary !== ".");
    const last = progress ?? told;
    return {
      steps: items.length,
      tools: tools.length,
      errors: errors.length,
      thoughts: thoughts.length,
      thoughtChars: thoughts.reduce((total, item) => total + item.text.length, 0),
      lastProgress: last ? last.summary : "",
      error: errors.length === 0 ? undefined : { tool: errors[0].tool, line: firstLineOf(resultText(errors[0].result)) },
    };
  }

  // ------------------------------------------------------------------ transcript.js (port)
  const foldKey = (e, name) => `${STYLE}:${e.id}:${name}`;
  const isOpen = (H, key, dflt) => (H && typeof H.isOpen === "function" ? !!H.isOpen(key, dflt) : !!dflt);
  const toggle = (key) => `data-act="sfold" data-key="${escapeHtml(key)}"`;
  const ts = (at, H, cls = "ts") => `<time class="${cls}">${esc(H, hhmm(H, at))}</time>`;
  const chevron = (open) => `<span class="chev${open ? " open" : ""}">\u203a</span>`;

  /** `12단계 · 9개 도구 · 2개 생각`: read off the run's own summary. A kind with none is left out. */
  function countsText(summary) {
    const parts = [`${summary.steps}단계`];
    if (summary.tools > 0) parts.push(`${summary.tools}개 도구`);
    if (summary.thoughts > 0) parts.push(`${summary.thoughts}개 생각`);
    return parts.join(" \u00b7 ");
  }

  function errorLine(summary, H) {
    if (!summary.errors || !summary.error) return "";
    const line = summary.error.line ? `<code>${tx(H, summary.error.line)}</code>` : "";
    return `<span class="run-err"><span class="tstat st-error">${ICON.error}</span><span class="run-err-label">오류 ${summary.errors}개 \u00b7 ${esc(H, summary.error.tool)}</span>${line}</span>`;
  }

  function section(label, body, tone) {
    return `<div class="tool-section${tone ? ` ${tone}` : ""}"><div class="section-label">${label}</div>${body}</div>`;
  }

  /** A card body, held back only past the clip threshold and only until the person asks for the rest. */
  function bodySection(label, text, tone, H, key) {
    const clip = clipBody(text);
    const more = `${key}:all`;
    const showAll = clip.clipped && isOpen(H, more, false);
    const body = `<pre class="code">${tx(H, showAll ? text : clip.text)}</pre>`;
    const button =
      clip.clipped && !showAll
        ? // data-dflt: this button has no aria-expanded ancestor of its own; it always starts shut.
          `<button class="show-all" type="button" data-dflt="0" ${toggle(more)}>전체 보기 (${clip.total.toLocaleString("ko-KR")}자)</button>`
        : "";
    return section(label, body, tone) + (button ? `<div class="tool-more">${button}</div>` : "");
  }

  /** Paths a tool targets become file chips, so a read/edit opens the file pane from the summary itself. */
  function targetChip(tool, args, t, H) {
    if (!H || typeof H.fileChip !== "function") return "";
    const { values } = parseArgs(args);
    if (!values) return "";
    const path = values.path ?? values.file_path ?? values.filePath ?? (typeof values.glob === "string" ? values.glob : "");
    if (!path) return "";
    if (!["read", "write", "edit", "grep", "find", "ls"].includes(tool)) return "";
    return H.fileChip(t.id, path);
  }

  function diffBlock(result, H) {
    const rows = Array.isArray(result?.diff) ? result.diff : [];
    if (rows.length === 0) return "";
    let line = Number.isFinite(result.firstLine) && result.firstLine > 0 ? result.firstLine : 1;
    const html = rows
      .map((row) => {
        const sign = row && row[0];
        const text = String((row && row[1]) ?? "");
        const cls = sign === "+" ? "add" : sign === "-" ? "del" : "ctx";
        const number = line;
        if (cls !== "del") line += 1; // a replaced pair shares the new file's line number
        return `<div class="drow ${cls}"><span class="dln">${number}</span><span class="dsg">${esc(H, sign === " " ? " " : sign)}</span><span class="dcd">${tx(H, text === "" ? " " : text)}</span></div>`;
      })
      .join("");
    return `<div class="diffb" data-diff>${html}</div>`;
  }

  /** The head's summary: a chip when the path is the whole story, the text plus a path chip for grep/find. */
  function summaryHtml(item, t, H) {
    const pathTarget = ["read", "write", "edit"].includes(item.tool);
    if (pathTarget) {
      const chip = targetChip(item.tool, item.args, t, H);
      if (chip) return chip;
    }
    const text = item.summary ? tx(H, item.summary) : "";
    if (["grep", "find", "ls"].includes(item.tool)) {
      const chip = targetChip(item.tool, item.args, t, H);
      if (chip) {
        // The path is the chip; the head keeps what was searched for, not the path twice.
        const { values } = parseArgs(item.args);
        const what = item.tool === "ls" ? "" : values?.pattern ?? values?.glob ?? "";
        const lead = what ? tx(H, String(what)) : "";
        return `${lead}${lead ? " " : ""}${chip}`;
      }
    }
    return text;
  }

  function toolCard(item, t, e, H, index) {
    const key = foldKey(e, `c${index}`);
    const open = isOpen(H, key, item.status === "error"); // an errored card is never behind a second click
    const adds = Array.isArray(item.result?.diff) ? item.result.diff.filter((row) => row[0] === "+").length : 0;
    const dels = Array.isArray(item.result?.diff) ? item.result.diff.filter((row) => row[0] === "-").length : 0;
    const summary = summaryHtml(item, t, H);
    const diffHint = adds + dels > 0 ? `<span class="tool-plus">+${adds}</span><span class="tool-minus">\u2212${dels}</span>` : "";
    const head = `<div class="tool-head" ${toggle(key)} role="button" tabindex="0" aria-expanded="${open}">
      <span class="tstat st-${item.status}">${ICON[item.status] ?? ICON.done}</span>
      <span class="tool-name">${esc(H, item.tool)}</span>
      <span class="tool-summary">${summary}</span>${diffHint}${chevron(open)}</div>`;

    // The body is always built and CSS hides it while the card is shut, exactly as a closed <details> keeps its
    // children in the DOM in the original renderer: the fold is a drawing state, not a reason to drop a diff.
    const body = [];
    if (item.args) {
      const pretty = prettyArgs(item.args);
      body.push(bodySection("인자", pretty.text, undefined, H, foldKey(e, `a${index}`)));
    }
    if (Array.isArray(item.result?.diff) && item.result.diff.length > 0) body.push(section("바뀐 것", diffBlock(item.result, H)));
    if (item.result && resultText(item.result) !== "") {
      body.push(bodySection(isErrored(item.result) ? "오류" : "출력", resultText(item.result), isErrored(item.result) ? "error" : undefined, H, foldKey(e, `o${index}`)));
    } else if (item.status === "running") {
      body.push(section("출력", `<div class="note">아직 결과가 없습니다</div>`));
    }
    return `<div class="tool-card tool-${item.status}" data-tool="${escapeHtml(item.tool)}" data-status="${item.status}" data-fold="${open ? "lines" : "folded"}">${head}<div class="tool-body">${body.join("")}</div></div>`;
  }

  /** A thought inside an open run: label + size when shut, the whole text when open. Never a bare label. */
  function thoughtLine(item, e, H, index) {
    const key = foldKey(e, `t${index}`);
    const open = isOpen(H, key, false);
    const chars = item.text.trim().length;
    const head = `<div class="thought-head" ${toggle(key)} role="button" tabindex="0" aria-expanded="${open}">${chevron(open)}<span class="tstat st-thinking">\u2235</span><span class="thought-label">생각</span><span class="thought-count">${chars.toLocaleString("ko-KR")}자</span>${ts(item.at, H)}</div>`;
    return `<div class="thought" data-thinking data-open="${open ? "1" : "0"}">${head}<div class="thought-body">${tx(H, item.text)}</div></div>`;
  }

  function proseRow(text, H) {
    return `<div class="row assistant"><div class="prose">${mdBlock(H, text)}</div></div>`;
  }

  function metaText(e) {
    const parts = [];
    if (e.model) parts.push(shortModel(e.model));
    if (e.thinkingLevel) parts.push(`생각 ${e.thinkingLevel}`);
    if (e.usage) parts.push(formatUsage(e.usage), formatCost(e.usage.cost));
    return parts.filter(Boolean).join(" \u00b7 ");
  }

  /** A run that only thought is one row: the counts would say "1단계 · 1개 생각" over a line that is only a thought. */
  function thoughtRow(e, items, H, ctx) {
    const key = foldKey(e, "run");
    const open = isOpen(H, key, false);
    const text = items.map((item) => item.text.trim()).join("\n\n");
    const chars = text.length;
    const head = `<div class="run-line" ${toggle(key)} role="button" tabindex="0" aria-expanded="${open}">${chevron(open)}<span class="tstat st-thinking">\u2235</span><span class="run-label">생각 \u00b7 ${chars.toLocaleString("ko-KR")}자</span>${ts(e.at, H)}</div>`;
    const body = `<div class="run-body"><div class="thought-body">${tx(H, text)}</div></div>`;
    return `<div class="ent e-run s-run run-thought" data-entry="${escapeHtml(e.id)}" data-run data-fold="${open ? "lines" : "folded"}" data-thinking data-open="${open ? "1" : "0"}${ctx.hit === e.id ? " hit" : ""}">${head}${body}</div>`;
  }

  function runEntry(t, e, ctx, H) {
    const items = buildItems(e.steps, e.at);
    const tools = items.filter((item) => item.kind === "tool");
    if (items.length > 0 && tools.length === 0 && items.every((item) => item.kind === "thinking")) return thoughtRow(e, items, H, ctx);
    if (items.length === 0) {
      const hit = ctx.hit === e.id ? " hit" : "";
      return `<div class="ent e-run s-run" data-entry="${escapeHtml(e.id)}" data-run data-fold="lines"${hit}><div class="run-line">${ts(e.at, H)}<span class="run-label">기록 없음</span></div></div>`;
    }

    const key = foldKey(e, "run");
    // The counts are the turn's own steps, read off every item — a v12 run keeps its assistant message inside the
    // steps, where v8 flushed a run at an assistant entry. The fold opens to see the message as well.
    const open = isOpen(H, key, false);
    const level = open ? "lines" : "folded";
    const summary = summarize(items);
    // Working means the newest step is a call that never returned: a run that ended is never drawn as running.
    const newest = items.at(-1);
    const working = newest?.kind === "tool" && newest.status === "running";

    const label = working ? `작업 중 \u00b7 ${countsText(summary)}` : countsText(summary);
    const last = !working && summary.lastProgress ? `<span class="run-last">마지막 \u00b7 ${tx(H, summary.lastProgress)}</span>` : "";
    const head = `<div class="run-line${working ? " working" : ""}" ${toggle(key)} role="button" tabindex="0" aria-expanded="${open}">${chevron(open)}<span class="run-label">${label}</span>${errorLine(summary, H)}${last}${ts(e.at, H)}</div>`;

    // A shut run is exactly one line: every step — thinking, tool cards and the agent's own message — is built in
    // order into the body and CSS hides the body while folded, as a closed <details> keeps its children. The model and
    // usage foot rides in the body for the same reason, so nothing but `.run-line` is drawn when the run is shut.
    const rows = [];
    let i = 0;
    for (const item of items) {
      const index = i++;
      if (item.kind === "assistant") rows.push(proseRow(item.text, H));
      else if (item.kind === "thinking") rows.push(thoughtLine(item, e, H, index));
      else rows.push(toolCard(item, t, e, H, index));
    }
    const meta = metaText(e);
    if (meta) rows.push(`<div class="run-foot"><span class="ts meta">${esc(H, meta)}</span></div>`);

    const flags = working ? ` data-working="1"` : "";
    return `<div class="ent e-run s-run" data-entry="${escapeHtml(e.id)}" data-run data-fold="${level}"${flags}${ctx.hit === e.id ? " hit" : ""}>${head}<div class="run-body">${rows.join("")}</div></div>`;
  }

  // ------------------------------------------------------------------ entry kinds
  function userRow(t, e, ctx, H, who) {
    const hit = ctx.hit === e.id ? " hit" : "";
    const head = who === "you" ? `나 \u2192 ${e.label ?? t.id} Executor` : e.label ?? `Main \u2192 ${t.id}`;
    return `<div class="ent ${who === "you" ? "e-you" : "e-main"} row user${hit}" data-entry="${escapeHtml(e.id)}">
      <div class="bubble"><div class="w">${esc(H, head)} \u00b7 ${esc(H, hhmm(H, e.at))}</div><p class="bubble-text">${tx(H, e.text)}</p></div></div>`;
  }

  function assistantRow(e, ctx, H, extraClass) {
    const hit = ctx.hit === e.id ? " hit" : "";
    const meta = metaText(e);
    return `<div class="ent ${extraClass} row assistant${hit}" data-entry="${escapeHtml(e.id)}">
      <div class="prose">${mdBlock(H, e.text)}</div>
      <div class="row-foot">${ts(e.at, H)}${meta ? `<span class="ts meta">${esc(H, meta)}</span>` : ""}</div></div>`;
  }

  function entry(t, e, ctx, H) {
    ctx = ctx || {};
    switch (e.k) {
      case "main":
        return userRow(t, e, ctx, H, "main");
      case "you":
        return userRow(t, e, ctx, H, "you");
      case "exec":
        return assistantRow(e, ctx, H, "e-exec");
      case "run":
        return runEntry(t, e, ctx, H);
      case "sys": {
        const hit = ctx.hit === e.id ? " hit" : "";
        const q = e.next
          ? `<p class="q">${tx(H, e.next.text)}</p>${H && typeof H.optionsHtml === "function" ? H.optionsHtml(t.id, e, ctx) : ""}`
          : "";
        return `<div class="ent e-sys row quiet${e.next ? " has-q" : ""}${hit}" data-entry="${escapeHtml(e.id)}"><div class="w">시스템 \u00b7 ${esc(H, hhmm(H, e.at))}</div><p class="quiet-text">${tx(H, e.text)}</p>${q}</div>`;
      }
      case "ask": {
        const hit = ctx.hit === e.id ? " hit" : "";
        const q = e.next ? `<p class="q">${tx(H, e.next.text)}</p>${H && typeof H.optionsHtml === "function" ? H.optionsHtml(t.id, e, ctx) : ""}` : "";
        return `<div class="ent e-ask row ask${hit}" data-entry="${escapeHtml(e.id)}"><div class="w">${esc(H, e.by ?? "Executor")} 가 물음 \u00b7 ${esc(H, hhmm(H, e.at))}</div>${q}</div>`;
      }
      case "report":
        return H && typeof H.reportHtml === "function" ? H.reportHtml(t.id, e, ctx) : "";
      default: {
        const hit = ctx.hit === e.id ? " hit" : "";
        return `<div class="ent e-${escapeHtml(e.k)} row quiet${hit}" data-entry="${escapeHtml(e.id)}"><p class="quiet-text">${tx(H, e.text)}</p>${ts(e.at, H)}</div>`;
      }
    }
  }

  /** v8's status line: the newest model and the conversation's usage totals, one line. */
  function footer(t, H) {
    const runs = (t.log || []).filter((e) => e.k === "run");
    if (runs.length === 0) return "";
    const last = runs.at(-1);
    const total = runs.reduce(
      (sum, e) => {
        const u = e.usage;
        if (!u) return sum;
        sum.input += u.input || 0;
        sum.output += u.output || 0;
        sum.cacheRead += u.cacheRead || 0;
        sum.cacheWrite += u.cacheWrite || 0;
        sum.cost += u.cost || 0;
        return sum;
      },
      { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 },
    );
    const steps = runs.reduce((sum, e) => sum + (e.steps ? e.steps.length : 0), 0);
    // Drawn by the app under the conversation, so this bar is not inside .style-pivot and keeps its own class: `.pv-foot`
    // in the CSS is deliberately not ancestor-scoped, the same reason session-pi's `.pi-foot` is not.
    const parts = [
      `<span class="pv-model">${esc(H, shortModel(last.model))}</span>`,
      `<span class="pv-cnt">실행 ${runs.length}회 \u00b7 ${steps}단계</span>`,
      `<span class="pv-cnt">${formatUsage(total)}</span>`,
      `<span class="pv-cnt">${formatCost(total.cost)}</span>`,
    ];
    return `<div class="pv-foot">${parts.filter(Boolean).join("")}</div>`;
  }

  window.SessionStyles = window.SessionStyles || {};
  window.SessionStyles.pivot = { label: "B \u00b7 Pivot 렌더러", entry, footer };
})();
