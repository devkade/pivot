// Draws the rows the model built, and nothing else: every fold decision arrives as a level, so this file never decides
// what a person may see, only how it looks at the level it was given.
//
// A run is shut or open, as in Ultimate's console (`FOLD_LEVELS` in model.js). A row's level is its own override, else
// its default (`defaultLevel`). A shut run builds no body at all — which is also why shutting a 94-step run stops
// building 94 cards. Cards and thoughts inside an open run start shut too (an errored card stays open); a thought row
// has its own shut/open pair, independent of any run.
//
// Two rules the shapes below hold to, because a fold that breaks either one is a bug and not a style:
// - a run's counts line and its error are drawn at *every* level, so folding never hides an error, and the count
//   (`2 thoughts`) says thinking happened;
// - a thought's text is drawn only once it is opened: a shut thought is a label and its size, never an excerpt.

import { renderMarkdown } from "./markdown.js";
import { renderReportSurface, reportModel } from "./report-surface.js";
import { defaultLevel, formatUsage, reportBodyWithLead, reportKind, shortModel, thinkingLabel } from "../state/model.js";
import { clock } from "../state/time.js";
import { clipBody, prettyArgs, stateLabel } from "../state/tools.js";

const ICONS = { running: "\u25cc", done: "\u2713", error: "\u2717" };
// A Report that is not ready must not be quieter than one that is.
const REPORT_TONE = { failed: "failed", faulted: "failed", blocked: "blocked", attention: "attention", ready: "ready", progress: "progress" };
const REPORT_KIND_LABEL = { blocked: "Blocked · 답이 필요합니다", attention: "Attention · 추천안으로 진행 중", complete: "완료 보고" };

export function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function stamp(at) {
  const node = el("time", "ts", clock(at, Date.now()));
  if (at) node.dateTime = new Date(at).toISOString();
  return node;
}

/** Counts come from the run's own summary, never off a preview. Kinds with none are left out, except steps. */
function countsText(summary) {
  const parts = [`${summary.steps.toLocaleString("ko-KR")}단계`];
  if (summary.tools > 0) parts.push(`도구 ${summary.tools.toLocaleString("ko-KR")}개`);
  if (summary.thoughts > 0) parts.push(`사고 ${summary.thoughts.toLocaleString("ko-KR")}개`);
  return parts.join(" \u00b7 ");
}

function section(label, body, tone) {
  const box = el("div", `tool-section${tone ? ` ${tone}` : ""}`);
  box.append(el("div", "section-label", label), body);
  return box;
}

/** A card body, held back only past the clip threshold and only until the person asks for the rest. */
function bodySection(label, text, tone) {
  const clip = clipBody(text);
  const pre = el("pre", "code", clip.text);
  const box = section(label, pre, tone);
  if (!clip.clipped) return box;
  const button = el("button", "show-all", `전체 ${clip.total.toLocaleString("ko-KR")}자 보기`);
  button.type = "button";
  button.addEventListener("click", () => {
    pre.textContent = text;
    button.remove();
  });
  box.append(button);
  return box;
}

// A card or a thought inside a run is a <details> the person opens by hand. The transcript is redrawn on every streamed
// entry, so its open state is kept outside the element (`options.cards`, keyed by the item id) and restored on each
// draw; without it a card opened while a run streams shuts again on the next entry.
function remember(box, item, open, options) {
  box.open = options.cards?.get(item.id) ?? open;
  box.addEventListener("toggle", () => options.onCard?.(item.id, box.open));
}

const toolLabel = (tool) => (tool === "tool" ? "도구" : tool);

function toolCard(item, open, options = {}) {
  const card = el("details", `tool tool-${item.status}${options.pinned ? " pinned" : ""}`);
  // An error is never behind a second click: a folded run names it, and a drawn card opens on it.
  remember(card, item, open || item.status === "error", options);
  const head = el("summary", "tool-head");
  head.append(el("span", `status status-${item.status}`, ICONS[item.status] ?? ICONS.done), el("span", "tool-name", toolLabel(item.tool)), el("span", "tool-summary", item.summary), stamp(item.at), el("span", "chevron", "\u203a"));
  card.append(head);

  if (item.args) {
    const { text, truncated, pretty } = prettyArgs(item.args);
    const body = el("pre", pretty ? "code args" : "code args raw", text);
    const box = section("인수", body);
    if (truncated) box.append(el("div", "note", "코어에서 일부를 잘랐습니다"));
    card.append(box);
  }
  if (item.result) card.append(bodySection(item.result.isError ? "오류" : "출력", item.result.text, item.result.isError ? "error" : undefined));
  return card;
}

/** A shut thought's head shows its label and size. The text is in the body, drawn only when opened. */
function thoughtHead(chars, at) {
  const head = el("summary", "thought-head");
  head.append(el("span", "chevron", "\u203a"), el("span", "status status-thinking", "\u2235"), el("span", "thought-label", "사고"), el("span", "thought-count", `${chars.toLocaleString("ko-KR")}자`), stamp(at));
  return head;
}

/** A thought inside a run: its label and size, the whole text one click away. */
function thoughtLine(item, open, options = {}) {
  const box = el("details", "thought");
  remember(box, item, open, options);
  box.append(thoughtHead(item.text.trim().length, item.at), el("div", "thought-body", item.text));
  return box;
}

function errorLine(summary) {
  const line = el("span", "steps-error");
  line.append(el("span", "status status-error", ICONS.error), el("span", "steps-error-label", `${toolLabel(summary.error.tool)}에서 오류 ${summary.errors.toLocaleString("ko-KR")}건`));
  if (summary.error.line) line.append(el("code", undefined, summary.error.line));
  return line;
}

function stepsRow(row, level, options) {
  const summary = row.summary ?? { steps: row.items.length, tools: 0, errors: 0, thoughts: 0, thoughtChars: 0, lastProgress: "", error: undefined };
  const running = row.id === options.runningRowId;
  const box = el("div", `steps level-${level}`);

  const head = el("button", "steps-head");
  head.type = "button";
  head.setAttribute("aria-expanded", String(level !== "folded"));
  head.title = level === "folded" ? "이번 실행 펼치기" : "이번 실행 접기";
  head.append(el("span", `chevron${level === "folded" ? "" : " open"}`, "\u203a"), el("span", running ? "steps-label working" : "steps-label", `${running ? "진행 중 \u00b7 " : ""}${countsText(summary)}`));
  if (summary.errors > 0 && summary.error) head.append(errorLine(summary));
  head.append(stamp(row.at));
  head.addEventListener("click", () => options.onToggle?.(row.key ?? row.id, row.role, "steps"));
  box.append(head);

  if (level === "folded") {
    // The folded body is how far the run's own heartbeat got, which is not a claim of work in progress, so it is not
    // drawn as one. What the run thought stays behind the open: the counts line already says it thought.
    if (summary.lastProgress) {
      const line = el("div", "step-progress");
      line.append(el("span", "step-dot", "\u25cf"), el("span", "thought-excerpt", `마지막 진행: \u201c${summary.lastProgress}\u201d`));
      box.append(line);
    }
    return box;
  }

  // At lines, every card and thought inside starts shut: an errored card stays open (`toolCard` enforces that), so an
  // open run never hides the one thing a person opened it to find.
  const body = el("div", "steps-body");
  // The progress heartbeat is a tool call, so it would otherwise be one of a hundred lines: it is pinned under the
  // run's own line instead of sitting in step order.
  const progress = row.items.filter((item) => item.kind === "tool" && item.tool === "progress").at(-1);
  if (progress) body.append(toolCard(progress, false, { ...options, pinned: true }));
  for (const item of row.items) {
    if (item === progress) continue;
    body.append(item.kind === "thinking" ? thoughtLine(item, false, options) : toolCard(item, false, options));
  }
  box.append(body);
  return box;
}

/** A turn that only thought: one row, its label and size, its whole text one click away. The click sets the
 * row's level rather than only opening the element, because a re-render (every streamed entry is one) would close it
 * again and the fold would look like it undid itself. */
function thoughtRow(row, level, options) {
  const box = el("details", `thought thought-row`);
  box.open = level === "lines";
  const head = thoughtHead(row.chars ?? row.text.length, row.at);
  head.addEventListener("click", (event) => {
    event.preventDefault();
    options.onToggle?.(row.key ?? row.id, row.role, "thought");
  });
  box.append(head, el("div", "thought-body", row.text));
  return box;
}

function tagged(node, row) {
  if (row.tag) node.prepend(el("span", "tag", row.tag));
  return node;
}

// Reuses the timestamp's own muted mono style (`.ts`) so this line fades in with it on hover, instead of a second
// opacity rule to keep in step.
function assistantMeta(row) {
  if (!row.model && !row.thinkingLevel && !row.usage) return undefined;
  const parts = [];
  if (row.model) parts.push(shortModel(row.model));
  if (row.thinkingLevel) parts.push(`사고 수준 ${thinkingLabel(row.thinkingLevel)}`);
  if (row.usage) parts.push(formatUsage(row.usage), `$${row.usage.cost.toFixed(4)}`);
  return parts.join(" \u00b7 ");
}

// The `[report ticket X] state: ready; reply in thread …` header stays available as the row's tooltip; what a person
// wrote is the row. A state chip is the part that must not be missed.
function reportRow(row) {
  const kind = reportKind(row.reportState, row.reportBody);
  const tone = REPORT_TONE[kind === "blocked" || kind === "attention" ? kind : row.reportState] ?? "progress";
  const label = REPORT_KIND_LABEL[kind] ?? stateLabel(row.reportState) ?? "Report";
  const box = el("div", `row report report-${tone}`);
  const meta = el("div", "report-meta");
  meta.append(el("span", `chip chip-${tone}`, label));
  if (row.tag) meta.append(el("span", "tag", row.tag));
  meta.append(stamp(row.at));
  const body = row.reportBody && row.reportBody.trim() !== "" ? row.reportBody : row.text;
  const model = reportModel(row.surface);
  const visibleBody = reportBodyWithLead(body, Boolean(model?.lead.trim()));
  const text = visibleBody === "" ? null : el("div", "report-text", visibleBody);
  box.append(meta);
  if (model) box.append(renderReportSurface(el, model, kind, text));
  else if (text) box.append(text);
  box.title = (row.text.split("\n")[0] ?? "").trim();
  return box;
}

function renderRow(row, options) {
  const level = options.overrides?.get(row.key ?? row.id) ?? defaultLevel(row.kind, row.role);
  if (row.kind === "steps") return stepsRow(row, level, options);
  if (row.kind === "thought") return thoughtRow(row, level, options);
  if (row.kind === "thinking") {
    // An older shape from a page that asked a newer model: draw it exactly as a thought row.
    return thoughtRow({ id: row.id, at: row.at, text: row.text ?? "", chars: (row.text ?? "").length, key: row.key, role: row.role }, level, options);
  }
  if (row.kind === "report") return reportRow(row);
  if (row.kind === "user") {
    const box = el("div", "row user");
    const bubble = el("div", "bubble", row.text);
    bubble.append(stamp(row.at));
    box.append(bubble);
    return tagged(box, row);
  }
  if (row.kind === "assistant") {
    const box = el("div", "row assistant");
    const prose = el("div", "prose");
    prose.innerHTML = renderMarkdown(row.text);
    // The time and the model line are one quiet footer: a row is a column, so two siblings would take two lines.
    const foot = el("div", "row-foot");
    foot.append(stamp(row.at));
    const meta = assistantMeta(row);
    if (meta) foot.append(el("span", "ts meta", meta));
    box.append(prose, foot);
    return tagged(box, row);
  }
  const box = el("div", `row quiet ${row.kind}`);
  box.append(el("span", "quiet-text", row.text), stamp(row.at));
  return tagged(box, row);
}

/**
 * Replaces the transcript's rows.
 *
 * `options`:
 * - `overrides` — a `Map` of row key to level, this session's manual expansions;
 * - `cards` — a `Map` of item id to open, the cards and thoughts inside runs a person opened or shut by hand;
 * - `onCard` — called with an item id and its open state when a person opens or shuts one;
 * - `runningRowId` — the one run that may be labelled working;
 * - `onToggle` — called with a row's key, role and kind (`steps` or `thought`) when its own line is clicked or activated.
 */
export function renderRows(rows, options = {}) {
  const frag = document.createDocumentFragment();
  for (const row of rows) {
    const node = renderRow(row, options);
    // Every row carries its key, so a fold, a scroll anchor or a shell swap can find the same line again.
    node.setAttribute("data-row-key", row.key ?? row.id);
    frag.append(node);
  }
  return frag;
}
