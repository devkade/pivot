// A grip pulled down dismisses the surface it holds: past a share of its height, or a flick faster than a scroll,
// and never on an upward pull. What the gesture means is a plain function so a test can pin it.
import assert from "node:assert/strict";
import { test } from "node:test";
import { dismissByPull } from "../src/lib/dismiss.ts";

const HEIGHT = 800;

test("a pull past 30% of the surface's height dismisses it, slowly or fast", () => {
  assert.equal(dismissByPull(HEIGHT * 0.31, HEIGHT, 4_000), true);
  assert.equal(dismissByPull(HEIGHT * 0.31, HEIGHT, 10), true);
});

test("a short slow pull lands the surface back where it was", () => {
  assert.equal(dismissByPull(HEIGHT * 0.2, HEIGHT, 900), false);
  assert.equal(dismissByPull(0, HEIGHT, 0), false);
});

test("a flick past 8 px at more than half a pixel a millisecond dismisses it", () => {
  assert.equal(dismissByPull(40, HEIGHT, 20), true);
  assert.equal(dismissByPull(8, HEIGHT, 16), false, "the shortest pull at exactly half a pixel a millisecond is not a flick");
  assert.equal(dismissByPull(8, HEIGHT, 20), false, "nor the shortest pull under it");
  assert.equal(dismissByPull(4, HEIGHT, 1), false, "a tap is no flick, however short");
  assert.equal(dismissByPull(40, HEIGHT, 0), false, "a stroke with no time to it measured nothing");
});

test("an upward pull never dismisses", () => {
  assert.equal(dismissByPull(-400, HEIGHT, 5), false);
});

test("a surface with no height yet is still dismissed by a flick, not by its share", () => {
  assert.equal(dismissByPull(60, 0, 900), false);
  assert.equal(dismissByPull(60, 0, 20), true);
});
