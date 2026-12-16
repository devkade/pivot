// Present live views at delivery without changing stored text.
import { viewRenderer } from "@pivot/extension-api/render";
import { EMPHASIS_MARKER, leadingEmphasisMarker } from "@pivot/extension-api/emphasis";
import { parse, postprocess, preprocess } from "micromark";
import { gfmAutolinkLiteral } from "micromark-extension-gfm-autolink-literal";

const labels = { ok: "성공", fail: "실패", attention: "주의", consequence: "영향", work: "작업", ownership: "소유", context: "맥락" };

/** Plain text for prose and ordered semantic trees. */
export function textViews(catalogs: unknown) {
  return viewRenderer<string>(catalogs, ({ role, level }, content) => {
    const text = typeof content === "string" ? content : content.map(item => role === "list" ? `- ${item}` : item).join("\n");
    if (!level) return text;
    return role === "prose" ? `[${text}]` : `${labels[level]} — ${text}`;
  });
}

/**
 * A list item whose first visible content is a drawn marker drops its dash or number before that marker: the marker
 * itself opens the line, the way the Console draws it. Code, links and blockquote prefixes stay source.
 */
function markerLedPrefixes(text: string, events: ReturnType<typeof postprocess>, views: ReturnType<typeof textViews>): readonly (readonly [number, number])[] {
  const ranges: [number, number][] = [];
  for (let index = 0; index < events.length; index++) {
    const current = events[index];
    if (current === undefined) continue;
    const [event, token] = current;
    if (event !== "enter" || token.type !== "listItemPrefix") continue;
    let markerLed = false;
    for (let next = index + 1; next < events.length; next++) {
      const following = events[next];
      if (following === undefined) continue;
      const [at, itemToken] = following;
      if (at !== "enter") continue;
      if (itemToken.type === "listItemPrefix" || itemToken.type === "codeText" || itemToken.type === "codeFenced" || itemToken.type === "codeIndented"
        || itemToken.type === "link" || itemToken.type === "image" || itemToken.type === "literalAutolink" || itemToken.type === "blockQuote"
        || itemToken.type === "listUnordered" || itemToken.type === "listOrdered" || itemToken.type === "thematicBreak" || itemToken.type === "definition") break;
      if (itemToken.type === "data") {
        const leading = leadingEmphasisMarker(text.slice(itemToken.start.offset, itemToken.end.offset));
        markerLed = leading !== undefined && views.draws(leading.body);
        break;
      }
    }
    if (markerLed) ranges.push([token.start.offset, token.end.offset]);
  }
  return ranges.sort((a, b) => a[0] - b[0]);
}

const TABLE_DELIMITER = /^[ \t]*\|?[ \t]*:?-+:?[ \t]*(?:\|[ \t]*:?-+:?[ \t]*)+\|?[ \t]*$/u;

/** Character ranges of Markdown table blocks (header, delimiter row and body rows) that must stay on their rows. */
function tableLineRanges(text: string): readonly (readonly [number, number])[] {
  const lines: { readonly start: number; readonly end: number; readonly text: string }[] = [];
  let at = 0;
  for (;;) {
    const nl = text.indexOf("\n", at);
    const to = nl < 0 ? text.length : nl;
    const raw = text.slice(at, to);
    const content = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
    lines.push({ start: at, end: at + content.length, text: content });
    if (nl < 0) break;
    at = nl + 1;
  }
  const ranges: [number, number][] = [];
  for (let i = 1; i < lines.length; i++) {
    const delimiter = lines[i];
    const header = lines[i - 1];
    if (delimiter === undefined || header === undefined || !delimiter.text.includes("|") || !TABLE_DELIMITER.test(delimiter.text)) continue;
    if (header.text.trim() === "" || !header.text.includes("|") || TABLE_DELIMITER.test(header.text)) continue;
    let last = delimiter;
    for (let row = i + 1; row < lines.length; row++) {
      const candidate = lines[row];
      if (candidate === undefined || candidate.text.trim() === "" || !candidate.text.includes("|")) break;
      last = candidate;
    }
    ranges.push([header.start, last.end]);
    i = lines.indexOf(last);
  }
  return ranges;
}

/** Keep Markdown byte for byte outside prose, including reference definitions and both halves of a link. */
export function messageText(text: string, catalogs: unknown): string {
  if (!text.includes("{{")) return text;
  // No catalog still reads Pivot's own fallback markers as their plain label; declared words stay as written.
  const views = textViews(catalogs);
  const { prose, draws } = views;
  const parser = parse({ extensions: [gfmAutolinkLiteral()] });
  const events = postprocess(parser.document().write(preprocess()(text, undefined, true)));
  const prefixes = markerLedPrefixes(text, events, views);
  const tables = tableLineRanges(text);
  const newline = text.includes("\r\n") ? "\r\n" : "\n";
  let protectedDepth = 0;
  let emphasisDepth = 0;
  let lineProse = false;
  let start = 0;
  let result = "";
  function noteGap(gap: string): void {
    if (gap.includes("\n") || gap.includes("\r")) lineProse = false;
  }
  function copyGap(from: number, to: number): void {
    let at = from;
    for (const [skipFrom, skipTo] of prefixes) {
      if (skipTo <= at || skipFrom >= to) continue;
      if (skipFrom > at) {
        const piece = text.slice(at, Math.min(skipFrom, to));
        result += piece;
        noteGap(piece);
      }
      at = Math.max(at, Math.min(skipTo, to));
    }
    if (at < to) {
      const piece = text.slice(at, to);
      result += piece;
      noteGap(piece);
    }
  }
  function advance(output: string): void {
    const rows = output.split(/\r\n|\r|\n/);
    if (rows.length > 1) lineProse = false;
    if (/\S/u.test(rows.at(-1) ?? "")) lineProse = true;
  }
  function renderData(piece: string, inTable: boolean): void {
    let at = 0;
    const appendText = (chunk: string): void => {
      if (chunk === "") return;
      const rendered = prose(chunk).join("");
      result += rendered;
      advance(rendered);
    };
    for (const match of piece.matchAll(EMPHASIS_MARKER)) {
      const [raw, body] = match;
      if (body === undefined || !draws(body)) continue;
      const from = match.index ?? 0;
      if (from > at) appendText(piece.slice(at, from));
      if (lineProse && !inTable) {
        result = result.replace(/[ \t]+$/u, "");
        const opener = emphasisDepth > 0 ? /(\*{1,3}|_{1,3}|~~)$/u.exec(result)?.[1] : undefined;
        if (opener === undefined) result += newline;
        else result = `${result.slice(0, -opener.length).replace(/[ \t]+$/u, "")}${newline}${opener}`;
        lineProse = false;
      }
      result += prose(raw).join("");
      at = from + raw.length;
    }
    if (at < piece.length) appendText(piece.slice(at));
  }
  for (const [event, token] of events) {
    const type: string = token.type;
    if (type === "link" || type === "image" || type === "literalAutolink") {
      protectedDepth += event === "enter" ? 1 : -1;
      if (event === "enter" && protectedDepth === 1) lineProse = true;
    } else if (type === "strong" || type === "emphasis" || type === "strikethrough") {
      emphasisDepth += event === "enter" ? 1 : -1;
    } else if (event === "enter" && (type === "codeText" || type === "codeFenced" || type === "codeIndented")) lineProse = true;
    if (protectedDepth || event !== "enter" || type !== "data") continue;
    copyGap(start, token.start.offset);
    const inTable = tables.some(([from, to]) => token.start.offset >= from && token.start.offset <= to);
    renderData(text.slice(token.start.offset, token.end.offset), inTable);
    start = token.end.offset;
  }
  copyGap(start, text.length);
  return result;
}
