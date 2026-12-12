// The desktop frame's column widths, as pure numbers: the range a drag may set, the fit that gives the centre its room
// back, and the ceiling a boundary offers here. What the shell does with them is in the e2e tests, in a browser.

import assert from "node:assert/strict";
import { test } from "node:test";
import { BODY_MIN, bodyWidthRight, clampWidth, fitWidths, maxWidthFor, PANE_DEFAULT, PANE_MAX, PANE_MIN } from "../src/state/widths.ts";

const BOTH_SHOWN = { sidebar: true, right: true };

test("a width is kept between its pane's minimum and maximum, and a value that is not a number is the default", () => {
  assert.equal(clampWidth("sidebar", 10), PANE_MIN.sidebar);
  assert.equal(clampWidth("sidebar", 9999), PANE_MAX.sidebar);
  assert.equal(clampWidth("sidebar", Number.NaN), PANE_DEFAULT.sidebar);
  assert.equal(clampWidth("right", Number.POSITIVE_INFINITY), PANE_DEFAULT.right);
  assert.equal(clampWidth("sidebar", 212.6), 213, "a width is a whole number of pixels");
  assert.equal(clampWidth("right", 420), 420);
});

test("the defaults fit a 898 px window exactly; a wider saved set shrinks the widest pane first", () => {
  const fitted = fitWidths(PANE_DEFAULT, BOTH_SHOWN, 898 - BODY_MIN);
  assert.deepEqual(fitted, PANE_DEFAULT, "248 + 320 leaves the centre its 330 px");

  // 360 + 620 asks for 980, 280 more than the 700 available: Main is the widest, so it gives the excess back.
  const squeezed = fitWidths({ sidebar: 360, right: 620 }, BOTH_SHOWN, 700);
  assert.deepEqual(squeezed, { sidebar: 360, right: 340 });
});

test("a hidden pane takes no room and keeps its saved width; every pane at its minimum stops the fit", () => {
  const fitted = fitWidths({ sidebar: 360, right: 620 }, { sidebar: false, right: true }, 400);
  assert.deepEqual(fitted, { sidebar: 360, right: 400 }, "only the shown pane shrinks");
  const atMin = fitWidths(PANE_DEFAULT, BOTH_SHOWN, 100);
  assert.deepEqual(atMin, PANE_MIN, "below the minimums the panes stay at their minimums");
});

test("a boundary's ceiling is its own cap or what the room leaves after the other shown pane", () => {
  assert.equal(maxWidthFor("right", PANE_DEFAULT, BOTH_SHOWN, 1000 - BODY_MIN), 422, "at 1000 the centre's room is what limits it");
  assert.equal(maxWidthFor("right", PANE_DEFAULT, BOTH_SHOWN, 1440 - BODY_MIN), PANE_MAX.right, "at 1440 Main may take its own cap");
  assert.equal(maxWidthFor("sidebar", PANE_DEFAULT, BOTH_SHOWN, 400), PANE_MIN.sidebar, "a pane never gets a ceiling under its minimum");
  assert.equal(maxWidthFor("right", PANE_DEFAULT, { sidebar: false, right: true }, 700), PANE_MAX.right, "a hidden pane does not limit it");
});

test("the right area opens on the body's width: half the room the left sidebar leaves, and the body keeps its own", () => {
  // 1440 with the 248 px sidebar: 596 each, the two columns matching.
  assert.equal(bodyWidthRight(1440, 248), 596);
  assert.equal(1440 - 248 - bodyWidthRight(1440, 248), 596, "the body is the other half");
  // A narrow window's sidebar lies over the centre, so the right area keeps half the frame and the body the rest.
  assert.equal(bodyWidthRight(800, 0), 400);
  // Its own cap: past 1240 of room the two stop matching, as far as a resize can go.
  assert.equal(bodyWidthRight(1440, 200), PANE_MAX.right);
  // The body reads at BODY_MIN before the right area takes its half: at 900 wide the body keeps 330 and the right 322.
  assert.equal(bodyWidthRight(900, 248), 322);
  assert.equal(900 - 248 - bodyWidthRight(900, 248), BODY_MIN);
  assert.equal(bodyWidthRight(700, 0), 350);
  assert.equal(bodyWidthRight(500, 0), PANE_MIN.right, "the right area never goes under its minimum, even on a window this small");
});
