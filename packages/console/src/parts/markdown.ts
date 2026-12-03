// A small markdown subset for assistant text. Everything is escaped first, then the supported tags are added.

import type { MouseEvent } from "react";

const ESCAPES: Readonly<Record<string, string>> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };

function escapeHtml(text: unknown): string {
  return String(text ?? "").replace(/[&<>"']/g, (char) => ESCAPES[char]);
}

const SPAN = "\u0000";

const EMPHASIS = (text: string): string =>
  text
    .replace(/\*\*([^\n]+?)\*\*/g, "<strong>$1</strong>")
    .replace(/(^|[\s(])\*([^*\n]+?)\*/g, "$1<em>$2</em>")
    .replace(/(^|[\s(])_([^_\n]+?)_/g, "$1<em>$2</em>");

// Code spans and links are finished before emphasis runs and put back after it, so `**` or `_` inside a link's
// destination or a code span is text there and never becomes a tag inside an attribute.
function inline(raw: string): string {
  const done: string[] = [];
  const hold = (html: string): string => {
    done.push(html);
    return `${SPAN}${done.length - 1}${SPAN}`;
  };
  let text = escapeHtml(raw).replace(/`([^`\n]+)`/g, (_match, code: string) => hold(`<code>${code}</code>`));
  text = text.replace(/\[([^\]\n]+)\]\(([^)\s]+)\)/g, (match, label: string, href: string) =>
    /^https?:\/\//i.test(href) ? hold(`<a href="${href}" target="_blank" rel="noopener noreferrer">${EMPHASIS(label)}</a>`) : match,
  );
  const restore = (html: string): string => html.replace(new RegExp(`${SPAN}(\\d+)${SPAN}`, "g"), (_match, index: string) => restore(done[Number(index)]));
  return restore(EMPHASIS(text));
}

function codeBlock(language: string, body: string): string {
  const label = `<span class="code-lang">${escapeHtml(language)}</span>`;
  return `<div class="code-block">${label}<button class="copy" type="button" data-copy>복사</button><pre><code>${escapeHtml(body)}</code></pre></div>`;
}

/**
 * The click handler for an area that holds rendered Markdown: the HTML carries no handler of its own, so one delegated
 * listener on each such area (the conversation's rows, a finished Ticket's result) serves every code block's copy button.
 */
export function copyCode(event: MouseEvent<HTMLElement>): void {
  if (!(event.target instanceof Element)) return;
  const button = event.target.closest("[data-copy]");
  const code = button?.parentElement?.querySelector("code");
  if (!button || !code) return;
  void navigator.clipboard?.writeText(code.textContent ?? "");
  button.textContent = "복사됨";
  setTimeout(() => {
    button.textContent = "복사";
  }, 1200);
}

const HEADING = /^(#{1,6})\s+(.*)$/;
const BULLET = /^\s*[-*+]\s+(.*)$/;
const NUMBER = /^\s*\d+[.)]\s+(.*)$/;
const QUOTE = /^>\s?(.*)$/;
const RULE = /^(?:-{3,}|\*{3,}|_{3,})$/;
const FENCE = /^```(\S*)\s*$/;

function isBlockStart(line: string): boolean {
  return HEADING.test(line) || BULLET.test(line) || NUMBER.test(line) || QUOTE.test(line) || RULE.test(line) || FENCE.test(line) || line.trim() === "";
}

function collected(lines: readonly string[], at: number, pattern: RegExp): [string[], number] {
  const body: string[] = [];
  for (; at < lines.length; at += 1) {
    const match = pattern.exec(lines[at]);
    if (!match) break;
    body.push(match[1]);
  }
  return [body, at];
}

function block(lines: readonly string[], at: number): [string, number] {
  const line = lines[at];
  const fence = FENCE.exec(line);
  if (fence) {
    const start = ++at;
    while (at < lines.length && !/^```\s*$/.test(lines[at])) at += 1;
    return [codeBlock(fence[1], lines.slice(start, at).join("\n")), at + 1];
  }
  const trimmed = line.trim();
  if (trimmed === "") return ["", at + 1];
  if (RULE.test(trimmed)) return ["<hr />", at + 1];
  const heading = HEADING.exec(line);
  if (heading) {
    const level = Math.min(heading[1].length + 1, 6);
    return [`<h${level}>${inline(heading[2])}</h${level}>`, at + 1];
  }
  if (QUOTE.test(line)) {
    const [body, next] = collected(lines, at, QUOTE);
    return [`<blockquote>${inline(body.join("\n")).replace(/\n/g, "<br />")}</blockquote>`, next];
  }
  const list = BULLET.test(line) ? BULLET : NUMBER.test(line) ? NUMBER : undefined;
  if (list) {
    const [items, next] = collected(lines, at, list);
    const tag = list === NUMBER ? "ol" : "ul";
    return [`<${tag}>${items.map((item) => `<li>${inline(item)}</li>`).join("")}</${tag}>`, next];
  }
  const start = at;
  while (at < lines.length && !isBlockStart(lines[at])) at += 1;
  return [`<p>${inline(lines.slice(start, at).join("\n")).replace(/\n/g, "<br />")}</p>`, at];
}

/** Markdown to HTML, for assistant text only. The caller may assign the result to innerHTML. */
export function renderMarkdown(source: unknown): string {
  const lines = String(source ?? "").split("\n");
  const out: string[] = [];
  for (let at = 0; at < lines.length; ) {
    const [html, next] = block(lines, at);
    out.push(html);
    at = next;
  }
  return out.join("");
}
