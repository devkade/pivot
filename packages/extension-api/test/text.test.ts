import assert from "node:assert/strict";
import { describe, it } from "node:test";
import fc from "fast-check";
import { splitText, textLength, type TextLimit } from "../src/index.ts";

// One split for every Channel (issue 03): the platform's limit is `{ max, unit }`, and a piece never cuts inside a
// grapheme. Discord's own counting was measured on 2026-11-17 as Unicode code points, which is what these unit cases
// pin down: a UTF-16 or byte split would produce fewer characters per piece than the platform accepts.

const codePoints = (max: number): TextLimit => ({ max, unit: "code-points" });
const codeUnits = (max: number): TextLimit => ({ max, unit: "code-units" });
const bytes = (max: number): TextLimit => ({ max, unit: "bytes" });

describe("textLength counts in the platform's unit", () => {
  it("U1: one emoji is one code point, two code units and four bytes", () => {
    const emoji = "\u{1F600}";
    assert.equal(textLength(emoji, "code-points"), 1);
    assert.equal(textLength(emoji, "code-units"), 2);
    assert.equal(textLength(emoji, "bytes"), 4);
  });

  it("U2: a combining sequence counts both code points, one grapheme", () => {
    assert.equal(textLength("e\u0301", "code-points"), 2);
    assert.equal(textLength("e\u0301", "code-units"), 2);
    assert.equal(textLength("e\u0301", "bytes"), 3);
  });
});

describe("splitText keeps a text that fits", () => {
  it("S1: under the limit nothing is changed, newlines and all", () => {
    assert.deepEqual(splitText("a\n\n\nb\n", codePoints(40)), ["a\n\n\nb\n"]);
    assert.deepEqual(splitText("", codePoints(40)), [""]);
  });

  it("S2: a text of exactly the limit is one piece, byte for byte", () => {
    const text = "x".repeat(40);
    assert.deepEqual(splitText(text, codePoints(40)), [text]);
  });
});

describe("splitText on lines", () => {
  it("S3: pieces end at line breaks, never on a blank line, and joining them gives the text back", () => {
    const packed = Array.from({ length: 30 }, (_, index) => `line ${index}`).join("\n");
    const pieces = splitText(packed, codePoints(40));
    assert.ok(pieces.length > 1);
    for (const piece of pieces) {
      assert.ok(textLength(piece, "code-points") <= 40);
      assert.ok(!piece.startsWith("\n"));
      assert.ok(!piece.endsWith("\n"));
    }
    assert.equal(pieces.join("\n"), packed);
  });

  it("S4: one line longer than the limit is cut between words when it can be", () => {
    const words = Array.from({ length: 400 }, () => "word").join(" ");
    const pieces = splitText(words, codePoints(200));
    assert.ok(pieces.every((piece) => textLength(piece, "code-points") <= 200));
    for (const piece of pieces) assert.ok(!piece.startsWith(" "), "a piece starts on a word");
    assert.equal(pieces.join("").replace(/ +/g, " "), words, "no words were cut in half");
  });

  it("S5: a line with no space to break at is cut hard, and nothing is dropped", () => {
    const blob = "y".repeat(500);
    const pieces = splitText(blob, codePoints(200));
    assert.deepEqual(pieces.map((piece) => piece.length), [200, 200, 100]);
    assert.equal(pieces.join(""), blob);
  });
});

describe("splitText measures in the declared unit", () => {
  it("S6: code units split an emoji-only text at half the count a code-point limit allows", () => {
    const emoji = "\u{1F600}".repeat(100); // 200 code units, 100 code points
    assert.deepEqual(splitText(emoji, codePoints(200)), [emoji]);
    const pieces = splitText(emoji, codeUnits(100));
    assert.equal(pieces.length, 2);
    for (const piece of pieces) assert.ok(textLength(piece, "code-units") <= 100);
    assert.equal(pieces.join(""), emoji);
    assert.ok(pieces.every((piece) => !piece.includes("\uFFFD")), "no lone surrogate was produced");
  });

  it("S7: a byte limit counts what the platform receives, not what JS stores", () => {
    const text = "é".repeat(10); // 10 code points, 20 bytes
    assert.deepEqual(splitText(text, codePoints(10)), [text]);
    const pieces = splitText(text, bytes(4));
    assert.equal(pieces.length, 5);
    for (const piece of pieces) assert.ok(textLength(piece, "bytes") <= 4);
    assert.equal(pieces.join(""), text);
  });
});

describe("splitText cuts on grapheme boundaries", () => {
  it("G1: a ZWJ sequence is never cut in half", () => {
    const family = "\u{1F468}\u200D\u{1F469}\u200D\u{1F467}"; // 5 code points, 8 code units
    const text = family.repeat(4);
    // A code-point cut at 7 would land inside the second family.
    const pieces = splitText(text, codePoints(7));
    assert.equal(pieces.length, 4);
    assert.ok(pieces.every((piece) => piece === family));
  });

  it("G2: a base letter keeps its combining marks", () => {
    const letter = "e\u0301";
    const pieces = splitText(letter.repeat(10), codePoints(3));
    for (const piece of pieces) {
      assert.ok(!piece.startsWith("\u0301"), "a piece starts with a combining mark");
      assert.equal(textLength(piece, "code-points") % 2, 0, "half a grapheme was taken");
    }
    assert.equal(pieces.join(""), letter.repeat(10));
  });

  it("G3: Hangul conjoining jamo are not split from their syllable", () => {
    const syllable = "\u1100\u1161\u11A8";
    const pieces = splitText(syllable.repeat(5), codePoints(4));
    assert.equal(pieces.length, 5);
    assert.ok(pieces.every((piece) => piece === syllable));
  });

  // Issue 64: one grapheme has no size cap ("a" plus 2000 combining marks is one), and a piece that carries it whole
  // over the limit is refused by the platform, so the reply never arrives. Such a grapheme is cut between code points.
  const oversize = `a${"\u0301".repeat(2000)}`;
  const assertFits = (text: string, limit: TextLimit): string[] => {
    const pieces = splitText(text, limit);
    assert.ok(pieces.length > 1, "the oversize grapheme was cut");
    for (const piece of pieces) assert.ok(textLength(piece, limit.unit) <= limit.max, `a piece of ${textLength(piece, limit.unit)} ${limit.unit} is over ${limit.max}`);
    for (const piece of pieces) assert.ok(piece.isWellFormed(), "no lone surrogate was produced");
    // Newlines at a piece's edges are dropped by design; every other code point arrives.
    assert.equal(pieces.join("").replaceAll("\n", ""), text.replaceAll("\n", ""), "nothing was dropped");
    return pieces;
  };

  it("G4: a grapheme longer than a code-point limit is cut, at Discord's limit and at the messenger's budget", () => {
    assert.deepEqual(assertFits(oversize, codePoints(2000)).map((piece) => textLength(piece, "code-points")), [2000, 1]);
    assertFits(oversize, codePoints(1900));
  });

  it("G5: a grapheme longer than a code-unit limit is cut, never inside a surrogate pair", () => {
    assertFits(oversize, codeUnits(2000));
    // A ZWJ chain of emoji is one grapheme of surrogate pairs: an odd limit would land inside a pair if it cut units.
    const chain = `\u{1F468}${"\u200D\u{1F468}".repeat(10)}`;
    assert.equal([...new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(chain)].length, 1);
    assertFits(chain, codeUnits(5));
  });

  it("G6: a grapheme longer than a byte limit is cut, never inside a code point", () => {
    assertFits(oversize, bytes(2000));
    assertFits(oversize, bytes(5)); // two-byte marks against an odd limit
  });

  it("G7: the graphemes around an oversize one stay whole", () => {
    const text = `${"e\u0301".repeat(3)}\n${oversize}\n${"e\u0301".repeat(3)}`;
    const pieces = assertFits(text, codePoints(500));
    assert.equal(pieces[0], "e\u0301".repeat(3));
    assert.ok(pieces.at(-1)?.endsWith(`\n${"e\u0301".repeat(3)}`));
  });
});

describe("splitText refuses a limit it cannot honour", () => {
  it("S8: a limit that is zero, negative or fractional is a programming error", () => {
    assert.throws(() => splitText("xy", codePoints(0)), RangeError);
    assert.throws(() => splitText("xy", codePoints(-1)), RangeError);
    assert.throws(() => splitText("xy", codePoints(1.5)), RangeError);
  });

  it("S9: a limit too small for one code point in its unit is refused, since no cut could honour it", () => {
    assert.throws(() => splitText("\u{1F600}", codeUnits(1)), RangeError);
    assert.throws(() => splitText("\u{1F600}", bytes(3)), RangeError);
    assert.deepEqual(splitText("ab", codeUnits(2)), ["ab"]);
    assert.deepEqual(splitText("\u{1F600}\u{1F600}", bytes(4)), ["\u{1F600}", "\u{1F600}"]);
  });
});

it("b6500c76: splits well-formed Unicode within the selected bound without breaking fitting graphemes", () => {
  const fragment = fc.oneof(
    fc.string({ unit: "binary", minLength: 1, maxLength: 4 }).filter((text) => !/[\r\n]/.test(text)),
    fc.integer({ min: 1, max: 24 }).map((count) => `e${"\u0301".repeat(count)}`),
    fc.integer({ min: 1, max: 12 }).map((count) => `👩${"\u200D👩".repeat(count)}`),
    fc.constantFrom("한", "\u1100\u1161\u11A8", "🇰🇷", " ", "\r\n", "\n"),
  );
  const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });
  const measures = [
    { unit: "code-points", min: 1, length: (text: string) => [...text].length },
    { unit: "code-units", min: 2, length: (text: string) => text.length },
    { unit: "bytes", min: 4, length: (text: string) => Buffer.byteLength(text) },
  ] as const;
  fc.assert(fc.property(fc.array(fragment, { maxLength: 20 }), fc.integer({ min: 0, max: 32 }), (parts, extra) => {
    const text = parts.join("");
    for (const { unit, min, length } of measures) {
      const max = min + extra;
      const pieces = splitText(text, { unit, max });
      if (length(text) <= max) {
        assert.deepEqual(pieces, [text]);
        continue;
      }
      const boundaries = new Set([0]);
      for (const { segment, index } of segmenter.segment(text)) {
        let end = index + segment.length;
        boundaries.add(end);
        if (segment.endsWith("\n")) boundaries.add(end - 1);
        if (length(segment) <= max) continue;
        end = index;
        for (const point of segment) {
          end += point.length;
          boundaries.add(end);
        }
      }
      let offset = 0;
      for (const piece of pieces) {
        assert.ok(piece.length > 0 && piece.isWellFormed());
        assert.ok(length(piece) <= max, `${JSON.stringify(piece)} exceeds ${max} ${unit}`);
        while (text[offset] === "\n" && !text.startsWith(piece, offset)) offset++;
        assert.ok(text.startsWith(piece, offset), `text changed at ${offset}`);
        offset += piece.length;
        assert.ok(boundaries.has(offset), `unexpected split at ${offset}`);
      }
      assert.match(text.slice(offset), /^\n*$/);
    }
  }), { seed: 650076, numRuns: 300 });
});
