// How much text one message carries, and one split that every Channel shares.
//
// The limit is the platform's, not ours, and so is the unit it counts in: Discord counts Unicode code points (measured
// 2026-11-17: 2000 emoji, 4000 UTF-16 units, are accepted; 2001 code points are refused), a byte-counting API accepts
// far fewer emoji for the same number, and a UTF-16-counting one accepts half as many. A bare number would therefore be
// wrong for two of the three, so a Channel declares both.

export type TextUnit = "code-units" | "code-points" | "bytes";

export interface TextLimit {
  // The largest text this Channel carries in one message, in `unit`. A Channel with no limit declares a number no text
  // reaches rather than omitting the field: an omitted limit is a messenger that silently inherits "none".
  readonly max: number;
  readonly unit: TextUnit;
}

const encoder = new TextEncoder();
// Grapheme clusters are what a person sees as one character: a family emoji, a base letter with its combining marks, a
// Hangul syllable built from conjoining jamo. Cutting inside one is what produces a broken half-emoji in a Thread.
const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });

export function textLength(text: string, unit: TextUnit): number {
  switch (unit) {
    case "code-units":
      return text.length;
    case "code-points": {
      let count = 0;
      for (const _ of text) count += 1;
      return count;
    }
    case "bytes":
      return encoder.encode(text).length;
  }
}

// A line longer than the limit is cut at the last space while that keeps most of the piece, so a paragraph breaks
// between words; below that share the cut is hard, because a URL, a table row or a blob has no space to break at.
const MIN_FILL_SHARE = 0.6;

// The largest code point in each unit. A limit below it cannot carry every text, because a piece never holds part of a
// code point (half a surrogate pair or half a UTF-8 sequence is not text).
const LARGEST_CODE_POINT: Record<TextUnit, number> = { "code-units": 2, "code-points": 1, bytes: 4 };

// What splitText cuts between: graphemes, except one grapheme longer than the whole limit. Unicode puts no cap on a
// grapheme ("a" with 2000 combining marks is one), and no piece could carry it whole, so it is cut between code points.
function atoms(text: string, limit: TextLimit): string[] {
  const found: string[] = [];
  for (const { segment } of segmenter.segment(text)) {
    if (textLength(segment, limit.unit) <= limit.max) {
      found.push(segment);
      continue;
    }
    let chunk = "";
    let used = 0;
    for (const codePoint of segment) {
      const size = textLength(codePoint, limit.unit);
      if (used + size > limit.max) {
        found.push(chunk);
        chunk = "";
        used = 0;
      }
      chunk += codePoint;
      used += size;
    }
    found.push(chunk);
  }
  return found;
}

// Grapheme segmentation keeps a CRLF pair together, so a line break is either grapheme.
const isLineBreak = (grapheme: string): boolean => grapheme === "\n" || grapheme === "\r\n";

function measure(parts: readonly string[], unit: TextUnit): number {
  let total = 0;
  for (const part of parts) total += textLength(part, unit);
  return total;
}

// The number of atoms to take from `rest`, which is longer than the limit. Never zero, because every atom fits the limit.
function cutAt(rest: readonly string[], limit: TextLimit): number {
  let used = 0;
  let hardCut = 0;
  let lastSpace = 0;
  for (let index = 0; index < rest.length; index++) {
    const grapheme = rest[index]!;
    const size = textLength(grapheme, limit.unit);
    if (used + size > limit.max) break;
    used += size;
    hardCut = index + 1;
    if (grapheme === " ") lastSpace = index + 1;
  }
  if (lastSpace > 0 && measure(rest.slice(0, lastSpace), limit.unit) >= Math.floor(limit.max * MIN_FILL_SHARE)) return lastSpace;
  return hardCut;
}

/**
 * The pieces one text goes out in, in order, each within `limit` when measured the way the platform measures it. Piece
 * boundaries are grapheme boundaries, so no surrogate pair, combining mark or emoji sequence is ever cut in half; the
 * one exception is a grapheme longer than the whole limit, which is cut between code points. Lines are the unit: a
 * piece ends at a line break, and only a single line longer than the limit is cut. Newlines at a piece's edges are
 * dropped, so a piece never starts a message with a blank line and its text is exactly what was posted (what the next
 * attempt compares against). Nothing but newlines at the edges is dropped: the text a person reads is the text Main
 * wrote. A limit too small to hold one code point in its unit is refused.
 */
export function splitText(text: string, limit: TextLimit): string[] {
  if (!Number.isInteger(limit.max) || limit.max < LARGEST_CODE_POINT[limit.unit]) throw new RangeError(`splitText: limit ${limit.max} ${limit.unit} must be an integer that holds one code point`);
  if (textLength(text, limit.unit) <= limit.max) return [text];
  const pieces: string[] = [];
  let current: string[] = [];
  let currentLength = 0;
  const flush = (): void => {
    if (current.length > 0) pieces.push(current.join(""));
    current = [];
    currentLength = 0;
  };
  // A line with its own line break, so joining the pieces gives the text back.
  const take = (line: readonly string[]): void => {
    const length = measure(line, limit.unit);
    if (currentLength + length <= limit.max) {
      current.push(...line);
      currentLength += length;
      return;
    }
    flush();
    let rest = [...line];
    while (measure(rest, limit.unit) > limit.max) {
      const cut = cutAt(rest, limit);
      pieces.push(rest.slice(0, cut).join(""));
      rest = rest.slice(cut);
    }
    current = rest;
    currentLength = measure(rest, limit.unit);
  };
  let line: string[] = [];
  for (const atom of atoms(text, limit)) {
    line.push(atom);
    if (isLineBreak(atom)) {
      take(line);
      line = [];
    }
  }
  if (line.length > 0) take(line);
  flush();
  return pieces.map((piece) => piece.replace(/^\n+|\n+$/g, "")).filter((piece) => piece !== "");
}
