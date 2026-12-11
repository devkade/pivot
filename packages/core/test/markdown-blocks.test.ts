// The top-level Markdown split the block stream sends: a growing text part settles a block as soon as a later one
// starts, and only the tail is lexed again.
import assert from "node:assert/strict";
import { test } from "node:test";
import { MarkdownBlocks } from "../src/markdown-blocks.ts";

test("a paragraph settles when the next one starts, with the blank line the consumer already received", () => {
  const splitter = new MarkdownBlocks();
  assert.deepEqual(splitter.update("one"), [{ text: "one", closed: false }]);
  assert.deepEqual(splitter.update("one\n\n"), [{ text: "one\n\n", closed: false }]);
  assert.deepEqual(splitter.update("one\n\ntwo"), [
    { text: "one\n\n", closed: true },
    { text: "two", closed: false },
  ]);
  assert.deepEqual(splitter.update("one\n\ntwo three"), [
    { text: "one\n\n", closed: true },
    { text: "two three", closed: false },
  ]);
});

test("a fence is one closed block once a later one starts, and its own lines never split it", () => {
  const splitter = new MarkdownBlocks();
  const opening = "two\n\n```js\nconst a = 1;";
  assert.deepEqual(splitter.update(opening).at(-1), { text: "```js\nconst a = 1;", closed: false });
  const closed = `${opening}\n\`\`\``;
  assert.deepEqual(splitter.update(closed).at(-1), { text: "```js\nconst a = 1;\n```", closed: false }, "a closed fence still grows: the answer may follow it");
  assert.deepEqual(splitter.update(`${closed}\n\nafter`), [
    { text: "two\n\n", closed: true },
    { text: "```js\nconst a = 1;\n```\n\n", closed: true },
    { text: "after", closed: false },
  ]);
});

test("a GFM table is one block, not a paragraph row by row", () => {
  const splitter = new MarkdownBlocks();
  const table = "| name | value |\n| --- | --- |\n| alpha | 1 |";
  assert.deepEqual(splitter.update(table), [{ text: table, closed: false }]);
  assert.deepEqual(splitter.update(`${table}\n\nafter`), [
    { text: `${table}\n\n`, closed: true },
    { text: "after", closed: false },
  ]);
});

test("a setext heading that grows out of a paragraph only grows the open block", () => {
  const splitter = new MarkdownBlocks();
  assert.deepEqual(splitter.update("Title"), [{ text: "Title", closed: false }]);
  assert.deepEqual(splitter.update("Title\n---"), [{ text: "Title\n---", closed: false }]);
});

test("a list and the paragraphs inside it are one block", () => {
  const splitter = new MarkdownBlocks();
  const list = "- one\n- two\n\n  continued";
  assert.deepEqual(splitter.update(list), [{ text: list, closed: false }]);
});

test("text that is not an extension of the old text starts over", () => {
  const splitter = new MarkdownBlocks();
  splitter.update("one\n\ntwo");
  assert.deepEqual(splitter.update("different"), [{ text: "different", closed: false }]);
});

test("a text with only blank lines has no block", () => {
  const splitter = new MarkdownBlocks();
  assert.deepEqual(splitter.update("\n\n"), []);
});
