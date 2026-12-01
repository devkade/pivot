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
import { defaultLevel, formatUsage, reportKind, shortModel, thinkingLabel, visibleReportBody } from "../state/model.js";
import { clock } from "../state/time.js";
import { clipBody, prettyArgs, stateLabel } from "../state/tools.js";

const ICONS = { running: "\u25cc", done: "\u2713", error: "\u2717" };
// A Report that is not ready must not be quieter than one that is.
const REPORT_TONE = { failed: "failed", faulted: "failed", attention: "failed", progress: "progress" };
const REPORT_KIND = {
  blocked: { tone: "blocked", label: "Blocked · 답이 필요합니다" },
  attention: { tone: "attention", label: "Attention · 추천안으로 진행 중" },
  complete: { tone: "ready", label: "완료 보고" },
};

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

// ---- a Report's show-me parts (#165) -----------------------------------------------------------------------------
//
// Seven parts, always in this order: lead, how, changed, picture, verified, next, divergence. They arrive on the row as
// data; this file only draws them. Every node here is built with `el()` and `textContent`, so a Report can never put
// markup or a script on the page. A picture is a known type plus its own lines, actors or columns, and an unknown type
// is refused (the part is simply not drawn) instead of guessed at.
//
// A part the Executor did not send is not drawn at all: an absent part must not become an empty heading. A Report that
// carries no parts is drawn exactly as it always was, the chip and then the body, so older Executors keep working.

const PART_LABEL = {
  how: "어떻게 했나",
  changed: "바뀐 것",
  picture: "구조 그림",
  verified: "확인한 명령",
  next: "다음 선택 · 고르면 어떻게 되나",
};

const PICTURE_CAPTION = { tree: "파일 트리", diff: "diff", code: "명령과 출력", sequence: "순서 그림", structure: "구조" };
const TREE_TONE = { "+": "add", "-": "del", "~": "mod", "?": "hold" };
// A tree diff line is its marker after whatever box-drawing its indentation uses. A diff's is its first character.
const TREE_MARK = /^[\s\u2502\u251c\u2514\u2500]*([+~?-])\s/;
const CHECK_OK = /^\s*\u2713/;
const CHECK_BAD = /^\s*\u2717/;

const asText = (value) => (typeof value === "string" ? value : "");
const listOf = (value) => (Array.isArray(value) ? value : []);

/** The colour a line carries, from its picture's type and the line's own mark. */
function lineTone(type, line) {
  if (type === "code") {
    if (line.startsWith("$ ")) return "cmd";
    if (CHECK_OK.test(line)) return "ok";
    if (CHECK_BAD.test(line)) return "bad";
    return "";
  }
  if (type === "diff") return line.startsWith("+") ? "add" : line.startsWith("-") ? "del" : "";
  const mark = TREE_MARK.exec(line);
  return mark === null ? "" : TREE_TONE[mark[1]] ?? "";
}

/** Lines as one span each, so a long path wraps and a diff mark keeps its colour without any of it being markup. */
function reportLines(lines, type, extra = "") {
  const pre = el("pre", extra === "" ? "report-lines" : `report-lines ${extra}`);
  for (const raw of lines) {
    const line = asText(raw);
    const tone = lineTone(type, line);
    pre.append(el("span", tone === "" ? "report-line" : `report-line ${tone}`, line));
  }
  return pre;
}

/** A picture as data, or undefined: an unknown type is refused rather than drawn as an empty frame. */
function pictureOf(value) {
  if (value === null || typeof value !== "object") return undefined;
  if (!Object.hasOwn(PICTURE_CAPTION, value.type)) return undefined;
  if (value.type === "sequence") {
    return listOf(value.actors).length > 0 && Array.isArray(value.messages) ? value : undefined;
  }
  if (value.type === "structure") {
    return Array.isArray(value.columns) ? value : undefined;
  }
  return listOf(value.lines).length > 0 ? value : undefined;
}

/** A sequence as rows: the actors, then each message as from → to and what it carried. A boxed diagram would need an
 * SVG at a fixed width; rows wrap at 390 px and stay readable at 1440, and the message is still its own text. */
function sequenceBody(picture) {
  const box = el("div", "report-sequence");
  const actors = el("div", "report-actors");
  for (const actor of listOf(picture.actors)) actors.append(el("span", "report-actor", asText(actor)));
  const messages = el("ol", "report-messages");
  for (const message of listOf(picture.messages)) {
    const arrow = el("span", "report-msg-arrow", "\u2192");
    arrow.setAttribute("aria-hidden", "true");
    const item = el("li", "report-message");
    item.append(el("span", "report-msg-from", asText(message?.from)), arrow, el("span", "report-msg-to", asText(message?.to)), el("span", "report-msg-label", asText(message?.label)));
    messages.append(item);
  }
  box.append(actors, messages);
  return box;
}

/** A structure as columns of cells; the columns stack when there is no room for them side by side. */
function structureBody(picture) {
  const box = el("div", "report-columns");
  for (const column of listOf(picture.columns)) {
    const cell = el("div", "report-column");
    for (const entry of listOf(column)) cell.append(el("span", "report-cell", asText(entry)));
    box.append(cell);
  }
  return box;
}

/** One picture with its caption: the type is data, so it is also the element's hook for a test or a style. */
function pictureFigure(picture) {
  const figure = el("figure", "report-picture");
  figure.setAttribute("data-picture", picture.type);
  if (picture.type === "sequence") figure.append(sequenceBody(picture));
  else if (picture.type === "structure") figure.append(structureBody(picture));
  else figure.append(reportLines(listOf(picture.lines), picture.type));
  figure.append(el("figcaption", "report-caption", PICTURE_CAPTION[picture.type]));
  return figure;
}

/** One part: its label, then its own body. The name is the part's identity in the fixed order, not a style hook.
 *
 * The label is text, not a heading: a page of reports would otherwise put four headings each into the document outline,
 * and heading navigation would stop telling a person where one report ends and the next begins. A part is not a section
 * either, for the same reason: a named landmark per part would bury the frame's own landmarks. */
function reportPart(name, body) {
  const box = el("div", `report-part report-part-${name}`);
  box.setAttribute("data-report-part", name);
  box.append(el("span", "report-part-label", PART_LABEL[name]), body);
  return box;
}

function changedBody(changed) {
  const box = el("div", "report-changed");
  const lines = listOf(changed.lines);
  if (lines.length > 0) box.append(reportLines(lines, "tree"));
  const files = listOf(changed.files);
  if (files.length > 0) {
    const row = el("div", "report-files");
    for (const file of files) {
      // No file opens from the transcript today: the name is text, and the whole path is its tooltip.
      const path = asText(file);
      const name = el("span", "report-file", path);
      name.title = path;
      row.append(name);
    }
    box.append(row);
  }
  return box;
}

function verifiedBody(checked) {
  const box = el("div", "report-checks");
  for (const check of checked) {
    const row = el("div", "report-check");
    row.append(el("code", "report-cmd", `$ ${asText(check?.command)}`), reportLines(listOf(check?.output), "code", "report-out"));
    box.append(row);
  }
  return box;
}

/** A choice is display-only here: the question options of #162 are not landed, so this draws what would happen, and
 * offers no control that could answer. */
function optionItem(option) {
  const item = el("li", "report-option");
  const head = el("div", "report-option-head");
  if (option?.recommended === true) {
    item.classList.add("recommended");
    item.setAttribute("data-recommended", "true");
    head.append(el("span", "report-recommended", "권장"));
  }
  const arrow = el("span", "report-option-arrow", "\u2192");
  arrow.setAttribute("aria-hidden", "true");
  head.append(el("span", "report-option-label", asText(option?.label)), arrow, el("span", "report-option-result", asText(option?.result)));
  item.append(head);
  const preview = pictureOf(option?.preview);
  if (preview !== undefined) {
    const box = el("div", "report-option-preview");
    box.append(pictureFigure(preview));
    item.append(box);
  }
  return item;
}

function nextBody(next) {
  const box = el("div", "report-next");
  const question = asText(next?.question);
  if (question.trim() !== "") box.append(el("p", "report-question", question));
  const options = listOf(next?.options);
  if (options.length > 0) {
    const list = el("ul", "report-options");
    for (const option of options) list.append(optionItem(option));
    box.append(list);
  }
  return box;
}

/** The parts in display order, or undefined when a Report carries none this page can draw. */
function reportShowMe(input, kind) {
  if (input === null || typeof input !== "object") return undefined;
  const fields = input;
  const box = el("div", "report-show-me");
  const lead = asText(fields.lead);
  if (lead.trim() !== "") {
    const line = el("p", "report-part report-lead", lead);
    line.setAttribute("data-report-part", "lead");
    box.append(line);
  }
  const next = fields.next;
  const choices = kind !== "complete" && next !== null && typeof next === "object" && (asText(next.question).trim() !== "" || listOf(next.options).length > 0)
    ? reportPart("next", nextBody(next))
    : undefined;
  if ((kind === "blocked" || kind === "attention") && choices) box.append(choices);
  const how = asText(fields.how);
  if (how.trim() !== "") box.append(reportPart("how", el("p", "report-part-text", how)));
  const lines = listOf(fields.changed?.lines);
  const files = listOf(fields.changed?.files);
  if (lines.length > 0 || files.length > 0) box.append(reportPart("changed", changedBody(fields.changed)));
  const picture = pictureOf(fields.picture);
  if (picture !== undefined) box.append(reportPart("picture", pictureFigure(picture)));
  const checked = listOf(fields.verified);
  if (checked.length > 0) box.append(reportPart("verified", verifiedBody(checked)));
  if (kind === undefined && choices) box.append(choices);
  const divergence = asText(fields.divergence);
  if (divergence.trim() !== "") {
    const line = el("p", "report-divergence");
    line.setAttribute("data-report-part", "divergence");
    line.append(el("span", "report-divergence-label", "brief 와 다른 점"), el("span", "report-divergence-text", divergence));
    box.append(line);
  }
  return box.children.length === 0 ? undefined : box;
}

// The `[report ticket X] state: ready; reply in thread …` header stays available as the row's tooltip; what a person
// wrote is the row. A state chip is the part that must not be missed.
//
// The lead replaces only the summary line, not the question or other evidence that follows it.
function reportRow(row) {
  const body = row.reportBody && row.reportBody.trim() !== "" ? row.reportBody : row.text;
  const kind = reportKind(row.reportState, body);
  const presentation = REPORT_KIND[kind];
  const tone = presentation?.tone ?? REPORT_TONE[row.reportState] ?? "progress";
  const box = el("div", `row report report-${tone}`);
  const meta = el("div", "report-meta");
  const label = presentation?.label ?? stateLabel(row.reportState) ?? "Report";
  meta.append(el("span", `chip chip-${tone}`, label));
  if (row.tag) meta.append(el("span", "tag", row.tag));
  meta.append(stamp(row.at));
  const showMe = reportShowMe(row.reportFields, kind);
  const text = visibleReportBody(body, showMe?.firstElementChild?.getAttribute("data-report-part") === "lead");
  box.append(meta);
  if (text.trim() !== "") box.append(el("div", "report-text", text));
  if (showMe !== undefined) box.append(showMe);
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
