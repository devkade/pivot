// Prototype-only additions on top of Pivot's own renderer (markdown.js, transcript.js, tools.js, model.js are copied
// verbatim from packages/host/src/server/static). What this file adds, and nothing else:
//   - GFM tables (`| a | b |` with a `|---|` separator line), cells rendered by markdown.js itself;
//   - ```mermaid fences drawn with Pele (vendor/pele, MIT, 1.13.0) instead of shown as code;
//   - links that open a pane (`[label](pane:diff/T-101)`) and Ticket chips (`T-101`) in text.
// The escape-first rule holds: markdown.js escapes every chunk before it produces a tag; tables only wrap its output;
// a diagram's source never touches innerHTML (Pele gets it as a string, its error is shown with textContent); chips and
// pane links are built as DOM nodes from text nodes, never by rewriting HTML.

import { renderMarkdown, escapeHtml } from "./markdown.js";
import { mount } from "../vendor/pele/pele.js";

const FENCE = /^```(\S*)\s*$/;
const ROW = /^\s*\|.*\|\s*$/;
const SEP = /^\s*\|?\s*:?-{3,}:?\s*(?:\|\s*:?-{3,}:?\s*)*\|?\s*$/;

const cellsOf = (line) => line.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map((cell) => cell.trim());

function cellHtml(text) {
  const html = renderMarkdown(text);
  return html.startsWith("<p>") && html.endsWith("</p>") ? html.slice(3, -4) : html;
}

function table(head, sep, body) {
  const align = cellsOf(sep).map((spec) => (spec.startsWith(":") && spec.endsWith(":") ? "center" : spec.endsWith(":") ? "right" : ""));
  const cell = (tag, text, i) => `<${tag}${align[i] ? ` style="text-align:${align[i]}"` : ""}>${cellHtml(text)}</${tag}>`;
  const rows = body.map((line) => `<tr>${cellsOf(line).map((text, i) => cell("td", text, i)).join("")}</tr>`).join("");
  return `<div class="table-wrap"><table><thead><tr>${cellsOf(head).map((text, i) => cell("th", text, i)).join("")}</tr></thead><tbody>${rows}</tbody></table></div>`;
}

/** `{ html, diagrams }`: markdown.js output with tables in place and a placeholder per Mermaid fence. */
export function renderRich(source) {
  const lines = String(source ?? "").split("\n");
  const out = [];
  const diagrams = [];
  let chunk = [];
  const flush = () => {
    if (chunk.length) out.push(renderMarkdown(chunk.join("\n")));
    chunk = [];
  };
  for (let at = 0; at < lines.length; ) {
    const fence = FENCE.exec(lines[at]);
    if (fence) {
      const body = [];
      const opener = lines[at++];
      while (at < lines.length && !/^```\s*$/.test(lines[at])) body.push(lines[at++]);
      at += 1;
      if (fence[1] === "mermaid") {
        flush();
        out.push(`<div class="diagram" data-diagram="${diagrams.length}"></div>`);
        diagrams.push(body.join("\n"));
      } else chunk.push(opener, ...body, "```");
      continue;
    }
    if (ROW.test(lines[at]) && SEP.test(lines[at + 1] ?? "")) {
      flush();
      const head = lines[at];
      const sep = lines[at + 1];
      at += 2;
      const body = [];
      while (at < lines.length && ROW.test(lines[at])) body.push(lines[at++]);
      out.push(table(head, sep, body));
      continue;
    }
    chunk.push(lines[at++]);
  }
  flush();
  return { html: out.join(""), diagrams };
}

const TOKENS = /\[([^\]\n]+)\]\(pane:([a-z]+)\/([A-Za-z0-9.-]+)\)|\bT-\d{3}\b/g;
const SKIP = "code, pre, a, button, .diagram, .tchip";

/** Turns pane links and Ticket ids found in text nodes into buttons. `chip(id)` returns the chip's state class. */
export function linkify(root, chip) {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const found = [];
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (!node.parentElement?.closest(SKIP) && node.data.search(TOKENS) >= 0) found.push(node);
  }
  for (const node of found) {
    const frag = document.createDocumentFragment();
    let last = 0;
    for (const match of node.data.matchAll(TOKENS)) {
      frag.append(node.data.slice(last, match.index));
      const button = document.createElement("button");
      button.type = "button";
      if (match[1] !== undefined) {
        button.className = `plink plink-${match[2]}`;
        button.dataset.open = `${match[2]}/${match[3]}`;
        button.textContent = match[1];
      } else {
        button.className = `tchip ${chip?.(match[0]) ?? ""}`;
        button.dataset.open = `session/${match[0]}`;
        button.title = `Open ${match[0]}'s session`;
        const dot = document.createElement("span");
        dot.className = "dot";
        button.append(dot, match[0]);
      }
      frag.append(button);
      last = match.index + match[0].length;
    }
    frag.append(node.data.slice(last));
    node.replaceWith(frag);
  }
}

export const peleOptions = () => {
  const css = getComputedStyle(document.documentElement);
  return { fontFamily: css.getPropertyValue("--sans").trim() || "sans-serif", fontFamilyMono: css.getPropertyValue("--mono").trim() || "monospace", fontSize: 13, zoom: "auto", directionBreakpoint: 480 };
};

/** Draws one Mermaid source into `box` with Pele. A source Pele cannot draw shows Pele's own message as text. */
export function drawDiagram(box, source) {
  const mounted = mount(box, source, peleOptions());
  return mounted;
}

/**
 * Renders rich markdown into `el`. `options.chip(id)` colours Ticket chips; `options.diagramId(source)` names a
 * diagram so its header can open it as a pane.
 */
export function renderRichInto(el, source, options = {}) {
  const { html, diagrams } = renderRich(source);
  el.innerHTML = html;
  for (const box of el.querySelectorAll(".diagram")) {
    const src = diagrams[Number(box.dataset.diagram)];
    const head = document.createElement("div");
    head.className = "diagram-head";
    head.innerHTML = `<span>mermaid · pele</span>`;
    const id = options.diagramId?.(src);
    if (id) {
      const open = document.createElement("button");
      open.type = "button";
      open.className = "plink";
      open.dataset.open = `mermaid/${id}`;
      open.textContent = "open as pane";
      head.append(open);
    }
    const canvas = document.createElement("div");
    canvas.className = "diagram-canvas";
    box.append(head, canvas);
    drawDiagram(canvas, src);
  }
  linkify(el, options.chip);
}

export { escapeHtml };
