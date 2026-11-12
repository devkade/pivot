// A small markdown subset for assistant text. Everything is escaped first and only the tags below are ever produced,
// so a model's output can never inject markup into the page.

const ESCAPES = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };

export function escapeHtml(text) {
  return String(text ?? "").replace(/[&<>"']/g, (char) => ESCAPES[char]);
}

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

function codeBlock(language, body) {
  const label = `<span class="code-lang">${escapeHtml(language)}</span>`;
  return `<div class="code-block">${label}<button class="copy" type="button" data-copy>copy</button><pre><code>${escapeHtml(body)}</code></pre></div>`;
}

const HEADING = /^(#{1,6})\s+(.*)$/;
const BULLET = /^\s*[-*+]\s+(.*)$/;
const NUMBER = /^\s*\d+[.)]\s+(.*)$/;
const QUOTE = /^>\s?(.*)$/;
const RULE = /^(?:-{3,}|\*{3,}|_{3,})$/;
const FENCE = /^```(\S*)\s*$/;

function isBlockStart(line) {
  return HEADING.test(line) || BULLET.test(line) || NUMBER.test(line) || QUOTE.test(line) || RULE.test(line) || FENCE.test(line) || line.trim() === "";
}

/** Markdown to HTML, for assistant text only. The caller may assign the result to innerHTML. */
export function renderMarkdown(source) {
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
      out.push(codeBlock(fence[1], body.join("\n")));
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
