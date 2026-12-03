import assert from "node:assert/strict";
import { test } from "node:test";
import fc from "fast-check";
import { uncarriedLinesMoved } from "./changelog.ts";

const line = fc.integer({ min: 0, max: 5 }).map((n) => `- note ${n}`);
const lines = fc.array(line, { maxLength: 7 });
const layout = (notes: readonly string[]) => notes.map((note) => `  ${note}\n`).join("\n");

test("87f185b2: only ordered deletions of uncarried, relocated lines are permitted", () => {
  fc.assert(fc.property(lines, lines, lines, lines, (before, after, shipped, destination) => {
    const carried = new Set(shipped);
    const landed = new Set(destination);
    // Enumerate all deletion subsets, independently of the comparison algorithm.
    const possible: string[][] = [];
    for (let mask = 1; mask < 2 ** before.length; mask++) {
      const removed = before.filter((_, i) => (mask & (1 << i)) !== 0);
      const kept = before.filter((_, i) => (mask & (1 << i)) === 0);
      if (JSON.stringify(kept) === JSON.stringify(after) && removed.every((note) => !carried.has(note) && landed.has(note))) {
        possible.push(removed);
      }
    }
    const actual = uncarriedLinesMoved(before.join("\n"), layout(after), carried, landed);
    if (possible.length === 0) assert.equal(actual, undefined);
    else assert.ok(possible.some((removed) => JSON.stringify(removed) === JSON.stringify(actual)));
  }), {
    seed: 871852,
    examples: [
      [["- note 0", "- note 1"], ["- note 0"], ["- note 0"], ["- note 1"]],
      [["- note 0", "- note 1", "- note 0"], ["- note 1"], ["- note 1"], ["- note 0"]],
      [["- note 0"], [], ["- note 0"], ["- note 0"]],
      [["- note 0"], [], [], []],
      [["- note 0"], ["- note 1"], [], ["- note 0"]],
      [["- note 0", "- note 1"], ["- note 1", "- note 0"], [], ["- note 0", "- note 1"]],
    ],
  });
});
