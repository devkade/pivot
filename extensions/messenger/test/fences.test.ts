// splitMarkdown (fences.ts): cases the independent review of #278 found beyond split-send's S7.
import assert from "node:assert/strict";
import { test } from "node:test";
import { splitText, textLength } from "@pivot/extension-api";
import { splitMarkdown } from "../src/fences.ts";

const LIMIT = { max: 1900, unit: "code-points" as const };
const block = (open: string, newline: string) => [open, ...Array.from({ length: 60 }, (_, index) => `line ${index} ${"d".repeat(40)}`), "```"].join(newline);
const fenceLines = (piece: string) => piece.split("\n").filter((line) => /^ {0,3}```/.test(line));

for (const [name, open, newline] of [
  ["a CRLF block", "```js", "\r\n"],
  ["a block whose info string is 473 characters", `\`\`\`${"i".repeat(473)}`, "\n"],
] as const) {
  test(`${name} cut between pieces is closed and reopened, within the budget`, () => {
    const pieces = splitMarkdown(`before\n${block(open, newline)}\nafter`, LIMIT);
    assert.ok(pieces.length >= 2);
    for (const piece of pieces) {
      assert.ok(textLength(piece, LIMIT.unit) <= LIMIT.max);
      assert.equal(fenceLines(piece).length % 2, 0, JSON.stringify(fenceLines(piece)));
    }
  });
}

test("the rest of a line the cut went through is no fence, though it starts with backticks", () => {
  const text = `\`\`\`js\n${"x".repeat(1888)}\`\`\`\nconst inside = true;\n${"y\n".repeat(400)}\`\`\``;
  const pieces = splitMarkdown(text, LIMIT);
  assert.ok(pieces.length >= 2);
  for (const piece of pieces.slice(1)) assert.ok(piece.startsWith("```js\n"), "every later piece reopens the block");
});

test("a closing fence followed by a no-break space does not close the block", () => {
  const text = `\`\`\`\n${"a\n".repeat(400)}\`\`\`\u00a0\n${"b\n".repeat(800)}\`\`\``;
  const pieces = splitMarkdown(text, LIMIT);
  assert.ok(pieces.length >= 2);
  for (const piece of pieces.slice(1)) assert.ok(piece.startsWith("```\n"), "still inside the block");
});

test("a backtick line that is no fence leaves the text cut as splitText cuts it", () => {
  const text = `\`\`\`bad\`info\n${"a\n".repeat(1500)}`;
  assert.deepEqual(splitMarkdown(text, LIMIT), splitText(text, LIMIT));
});

// Every piece after the first reopens the block, and every piece before the last closes it.
function assertRepaired(pieces: readonly string[], open: string) {
  assert.ok(pieces.length >= 2);
  for (const [index, piece] of pieces.entries()) {
    assert.ok(textLength(piece, LIMIT.unit) <= LIMIT.max);
    if (index > 0) assert.ok(piece.startsWith(`${open}\n`), `piece ${index} reopens the block`);
    if (index < pieces.length - 1) assert.ok(piece.endsWith("\n```"), `piece ${index} closes the block`);
  }
}

test("a long closing fence leaves the repair on: only the opening line and its own marker are reserved", () => {
  assertRepaired(splitMarkdown(`\`\`\`js\n${"c\n".repeat(1600)}${"`".repeat(480)}`, LIMIT), "```js");
});

test("a long fence-like line inside a block leaves the repair on", () => {
  assertRepaired(splitMarkdown(`\`\`\`js\n${"~".repeat(1000)}\n${"c\n".repeat(1600)}\`\`\``, LIMIT), "```js");
});

test("a fence inside a list item or a quote leaves the text cut as splitText cuts it", () => {
  for (const text of [
    `- \`\`\`js\n${"  a\n".repeat(800)}  \`\`\`\nafter`,
    `> \`\`\`\n${"> a\n".repeat(800)}> \`\`\`\nafter`,
    `1. step\n   \`\`\`sh\n${"   a\n".repeat(800)}   \`\`\``,
    `- item\n\n  \`\`\`js\n${"  a\n".repeat(800)}  \`\`\``,
  ]) {
    assert.deepEqual(splitMarkdown(text, LIMIT), splitText(text, LIMIT));
  }
});

test("a dash right before backticks is no list item and leaves the repair on", () => {
  assertRepaired(splitMarkdown(`-\`\`\`\n\`\`\`js\n${"c\n".repeat(1600)}\`\`\``, LIMIT), "```js");
});

test("a quoted fence written inside a block leaves the repair on", () => {
  assertRepaired(splitMarkdown(`\`\`\`md\n> \`\`\`\n${"c\n".repeat(1600)}\`\`\``, LIMIT), "```md");
});

test("a fenced text that fits one piece is sent whole", () => {
  const text = `\`\`\`js\n${"c".repeat(1890)}\n\`\`\``;
  assert.deepEqual(splitMarkdown(text, LIMIT), [text]);
});

test("the start of a cut line at a piece's end inside a block never reads as a closing fence", () => {
  // A long line of backticks and a space is cut at that space, leaving a bare fence line at the piece's end.
  for (let ticks = 1200; ticks <= 1880; ticks += 40) {
    const pieces = splitMarkdown(`\`\`\`js\n${"`".repeat(ticks)} ${"x".repeat(3000)}\n${"c\n".repeat(100)}\`\`\``, LIMIT);
    for (const piece of pieces) {
      assert.ok(textLength(piece, LIMIT.unit) <= LIMIT.max);
      const inner = piece.split("\n").slice(1, -1);
      assert.ok(!inner.some((line) => /^ {0,3}`{3,}[ \t]*$/.test(line)), `ticks ${ticks}: a bare fence inside a piece`);
    }
  }
});

test("the last piece is never given a closing fence the text does not have", () => {
  assert.deepEqual(splitMarkdown("```js\nconst a = 1;", LIMIT), ["```js\nconst a = 1;"]);
  const pieces = splitMarkdown(`\`\`\`js\n${"c\n".repeat(1600)}`, LIMIT);
  assert.ok(pieces.length >= 2);
  assert.doesNotMatch(pieces.at(-1) ?? "", /\n```$/);
});

test("the rest of a cut line that starts with backticks stays inside the reopened block", () => {
  // Wherever the cut falls in the long line, the line after a reopened fence never reads as a fence itself.
  for (let width = 1870; width <= 1900; width++) {
    const pieces = splitMarkdown(`\`\`\`js\n${"x".repeat(width)}\`\`\`\nconst inside = true;\n${"y\n".repeat(100)}\`\`\``, LIMIT);
    for (const piece of pieces.slice(1)) {
      assert.ok(textLength(piece, LIMIT.unit) <= LIMIT.max);
      const [first, second] = piece.split("\n");
      assert.equal(first, "```js");
      assert.doesNotMatch(second ?? "", /^ {0,3}```/, `width ${width}: ${JSON.stringify(piece.slice(0, 20))}`);
    }
  }
});
