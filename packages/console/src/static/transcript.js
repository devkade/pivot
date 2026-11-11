// Draws the rows the model built. Only assistant prose goes through innerHTML, and only via renderMarkdown.

import { renderMarkdown } from "./markdown.js";
import { formatUsage, shortModel } from "./model.js";
import { prettyArgs } from "./tools.js";

const COLLAPSED_STEPS = 8;
const ICONS = { running: "\u25cc", done: "\u2713", error: "\u2717" };

export function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function clock(at) {
  if (!at) return "";
  const date = new Date(at);
  return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
}

function stamp(at) {
  const node = el("time", "ts", clock(at));
  if (at) node.dateTime = new Date(at).toISOString();
  return node;
}

function section(label, body, tone) {
  const box = el("div", `tool-section${tone ? ` ${tone}` : ""}`);
  box.append(el("div", "section-label", label), body);
  return box;
}

function toolCard(item) {
  const card = el("details", `tool tool-${item.status}`);
  if (item.status === "error") card.open = true;
  const head = el("summary", "tool-head");
  head.append(el("span", `status status-${item.status}`, ICONS[item.status] ?? ICONS.done), el("span", "tool-name", item.tool), el("span", "tool-summary", item.summary), stamp(item.at), el("span", "chevron", "\u203a"));
  card.append(head);

  if (item.args) {
    const { text, truncated, pretty } = prettyArgs(item.args);
    const body = el("pre", pretty ? "code args" : "code args raw", text);
    const box = section("Arguments", body);
    if (truncated) box.append(el("div", "note", "truncated by the core"));
    card.append(box);
  }
  if (item.result) card.append(section(item.result.isError ? "Error" : "Output", el("pre", "code output", item.result.text), item.result.isError ? "error" : undefined));
  return card;
}

function stepLine(item) {
  const line = el("div", "step-line");
  if (item.kind === "thinking") {
    line.append(el("span", "status status-thinking", "\u2235"), el("span", "tool-name", "thinking"), el("span", "tool-summary", item.text.split("\n")[0] ?? ""));
    return line;
  }
  line.append(el("span", `status status-${item.status}`, ICONS[item.status] ?? ICONS.done), el("span", "tool-name", item.tool), el("span", "tool-summary", item.summary));
  return line;
}

function stepsRow(row, expanded, onToggle) {
  const box = el("div", `steps${expanded ? " open" : ""}`);
  const running = row.items.some((item) => item.kind === "tool" && item.status === "running");
  const head = el("button", "steps-head");
  head.type = "button";
  head.setAttribute("aria-expanded", String(expanded));
  head.append(el("span", "chevron", "\u203a"), el("span", running ? "steps-label working" : "steps-label", `${running ? "working \u00b7 " : ""}${row.items.length} step${row.items.length === 1 ? "" : "s"}`));
  head.addEventListener("click", () => onToggle(row.id));
  box.append(head);

  const collapsed = el("div", "steps-collapsed");
  const shown = row.items.slice(-COLLAPSED_STEPS);
  if (row.items.length > shown.length) collapsed.append(el("div", "step-more", `+${row.items.length - shown.length} earlier`));
  for (const item of shown) collapsed.append(stepLine(item));
  const open = el("div", "steps-open");
  for (const item of row.items) open.append(item.kind === "thinking" ? thinkingRow(item) : toolCard(item));
  box.append(collapsed, open);
  return box;
}

function thinkingRow(row) {
  const box = el("details", "thinking");
  const head = el("summary", "thinking-head");
  head.append(el("span", "chevron", "\u203a"), el("span", "thinking-label", "Thinking"), stamp(row.at));
  box.append(head, el("div", "thinking-body", row.text));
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
  if (row.thinkingLevel) parts.push(`thinking ${row.thinkingLevel}`);
  if (row.usage) parts.push(formatUsage(row.usage), `$${row.usage.cost.toFixed(4)}`);
  return parts.join(" \u00b7 ");
}

function renderRow(row, expanded, onToggle) {
  if (row.kind === "steps") return stepsRow(row, expanded.has(row.id), onToggle);
  if (row.kind === "thinking") return thinkingRow(row);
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
    box.append(prose, stamp(row.at));
    const meta = assistantMeta(row);
    if (meta) box.append(el("span", "ts meta", meta));
    return tagged(box, row);
  }
  const box = el("div", `row quiet ${row.kind}`);
  box.append(el("span", "quiet-text", row.text), stamp(row.at));
  return tagged(box, row);
}

/** Replaces the transcript's rows. `expanded` is the set of steps-row ids the operator opened. */
export function renderRows(rows, expanded, onToggle) {
  const frag = document.createDocumentFragment();
  for (const row of rows) frag.append(renderRow(row, expanded, onToggle));
  return frag;
}
