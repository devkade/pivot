import assert from "node:assert/strict";
import { describe, it } from "node:test";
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
});

describe("splitText refuses a limit it cannot honour", () => {
  it("S8: a limit that is zero, negative or fractional is a programming error", () => {
    assert.throws(() => splitText("xy", codePoints(0)), RangeError);
    assert.throws(() => splitText("xy", codePoints(-1)), RangeError);
    assert.throws(() => splitText("xy", codePoints(1.5)), RangeError);
  });
});
