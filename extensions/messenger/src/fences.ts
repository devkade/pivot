import { splitText, type TextLimit, textLength } from "@pivot/extension-api";

// Discord draws Markdown, and a fenced code block cut between two messages draws as an unclosed block in the first and
// as plain text in the second (#278). A piece that ends inside a block gets a closing fence, and the next one opens the
// block again with the same fence and info string; the room for both comes off the budget before the text is cut, so
// no piece grows past it. A text with no fence is cut exactly as splitText cuts it.

// CommonMark: up to three spaces, then three or more backticks or tildes; an info string may follow an opening fence.
// A CRLF line keeps its `\r`, which is no part of the info string.
const FENCE = /^ {0,3}(`{3,}|~{3,})([^\r]*)\r?$/;

interface Open {
  readonly line: string;
  readonly marker: string;
}

// A fence inside a list item or a quote (`- ```js`, `> ````, or an indented one under a list item): its lines belong to
// a container this parser does not follow, so a text that opens one outside a block is cut as splitText cuts it.
const CONTAINED_FENCE = /^ {0,3}(?:>[ \t]*|(?:[-*+]|\d{1,9}[.)])[ \t]+)+(?:`{3,}|~{3,})/;
const ZWSP = "\u200b";

// The block still open after `line`, given the one open before it.
function step(open: Open | undefined, line: string): Open | undefined {
  const [, marker, rest] = FENCE.exec(line) ?? [];
  if (marker === undefined || rest === undefined) return open;
  // A backtick fence's info string has no backtick.
  if (open === undefined) return marker.startsWith("`") && rest.includes("`") ? undefined : { line: line.replace(/\r$/, ""), marker };
  return marker[0] === open.marker[0] && marker.length >= open.marker.length && /^[ \t]*$/.test(rest) ? undefined : open;
}

// The block still open after `lines`, which start at a line boundary of the text.
function openAfter(lines: readonly string[]): Open | undefined {
  return lines.reduce<Open | undefined>(step, undefined);
}

// The blocks the text opens outside any block, or undefined when one is opened inside a container.
function openersOf(text: string): Open[] | undefined {
  const openers: Open[] = [];
  let open: Open | undefined;
  for (const line of text.split("\n")) {
    const next = step(open, line);
    if (open === undefined && (CONTAINED_FENCE.test(line) || (next !== undefined && /^[ \t]/.test(line)))) return undefined;
    if (open === undefined && next !== undefined) openers.push(next);
    open = next;
  }
  return openers;
}

export function splitMarkdown(text: string, limit: TextLimit): string[] {
  // A text that fits one piece is sent whole, fenced or not.
  if (textLength(text, limit.unit) <= limit.max) return splitText(text, limit);
  // Only a block's opening line and its own marker are ever added, so only openers count toward the room: not a long
  // closing fence, nor a fence-like line inside a block.
  const openers = openersOf(text);
  if (openers === undefined || openers.length === 0) return splitText(text, limit);
  // The opening line at the top and the closing marker at the bottom, each with its line break, and a zero width space at
  // each end of the piece.
  const reserve =
    Math.max(...openers.map((fence) => textLength(fence.line, limit.unit))) + Math.max(...openers.map((fence) => textLength(fence.marker, limit.unit))) + 2 * textLength("\n", limit.unit) + 2 * textLength(ZWSP, limit.unit);
  // A fence line so long that the repair would take half of every piece is left as splitText cuts it.
  if (reserve > limit.max / 2) return splitText(text, limit);
  const pieces = splitText(text, { max: limit.max - reserve, unit: limit.unit });
  // Fence state follows the text's own lines, not the pieces': a piece can end inside a line longer than the budget,
  // and the rest of that line is no fence however it starts. Each piece is found in the text after the one before it.
  let from = 0;
  let open: Open | undefined;
  return pieces.map((piece, index) => {
    const at = text.indexOf(piece, from);
    const end = at + piece.length;
    from = end;
    // The rest of a cut line now starts a line of its own after the reopened fence; if it reads as a fence there, a zero
    // width space keeps it code (Discord would otherwise close the block on it).
    const cutLine = at > 0 && text[at - 1] !== "\n";
    let body = open !== undefined && cutLine && FENCE.test(piece.split("\n")[0] ?? "") ? `${ZWSP}${piece}` : piece;
    const whole = text.slice(0, end).split("\n");
    // A line the cut went through is finished in a later piece.
    const cutAtEnd = end < text.length && text[end] !== "\n" && text.slice(end, end + 2) !== "\r\n";
    if (cutAtEnd) whole.pop();
    const reopened = open === undefined ? undefined : open.line;
    open = openAfter(whole);
    // So is the start of a cut line at a piece's end inside a block: a zero width space keeps it from reading as a fence.
    const tail = body.lastIndexOf("\n") + 1;
    if (cutAtEnd && open !== undefined && FENCE.test(body.slice(tail))) body = `${body.slice(0, tail)}${ZWSP}${body.slice(tail)}`;
    const opened = reopened === undefined ? body : `${reopened}\n${body}`;
    // The text's own end is left as it is, closed or not.
    return open === undefined || index === pieces.length - 1 ? opened : `${opened}\n${open.marker}`;
  });
}
