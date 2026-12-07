// The desktop frame's column widths, as pure numbers: the range a drag may set, the fit that gives the body its room
// back, and the ceiling a boundary offers here. What the shell does with them is in the e2e tests, in a browser.

import assert from "node:assert/strict";
import { test } from "node:test";
import { BODY_MIN, clampWidth, fitWidths, maxWidthFor, PANE_DEFAULT, PANE_MAX, PANE_MIN } from "../src/state/widths.ts";

const ALL_SHOWN = { sidebar: true, inbox: true, main: true };

test("a width is kept between its pane's minimum and maximum, and a value that is not a number is the default", () => {
  assert.equal(clampWidth("sidebar", 10), PANE_MIN.sidebar);
  assert.equal(clampWidth("sidebar", 9999), PANE_MAX.sidebar);
  assert.equal(clampWidth("inbox", Number.NaN), PANE_DEFAULT.inbox);
  assert.equal(clampWidth("main", Number.POSITIVE_INFINITY), PANE_DEFAULT.main);
  assert.equal(clampWidth("inbox", 312.6), 313, "a width is a whole number of pixels");
  assert.equal(clampWidth("main", 420), 420);
});

test("the defaults fit a 1230 px window exactly; a wider saved set shrinks the widest pane first", () => {
  const fitted = fitWidths(PANE_DEFAULT, ALL_SHOWN, 1230 - BODY_MIN);
  assert.deepEqual(fitted, PANE_DEFAULT, "232 + 288 + 380 leaves the body its 330 px");

  // 360 + 560 + 560 asks for 1480, 580 more than the 900 available: the Inbox list is the first widest, so it gives
  // back its 360 px of headroom, then Main gives back the rest.
  const squeezed = fitWidths({ sidebar: 360, inbox: 560, main: 560 }, ALL_SHOWN, 900);
  assert.deepEqual(squeezed, { sidebar: 360, inbox: 200, main: 340 });
  assert.equal(squeezed.sidebar + squeezed.inbox + squeezed.main, 900, "the body gets exactly its room back");
});

test("a hidden pane takes no room and keeps its saved width; every pane at its minimum stops the fit", () => {
  const fitted = fitWidths({ sidebar: 360, inbox: 560, main: 560 }, { sidebar: false, inbox: false, main: true }, 400);
  assert.deepEqual(fitted, { sidebar: 360, inbox: 560, main: 400 }, "only the shown pane shrinks");
  const atMin = fitWidths(PANE_DEFAULT, ALL_SHOWN, 100);
  assert.deepEqual(atMin, PANE_MIN, "below the minimums the panes stay at their minimums");
});

test("a boundary's ceiling is its own cap or what the room leaves after the other shown panes", () => {
  assert.equal(maxWidthFor("inbox", PANE_DEFAULT, ALL_SHOWN, 1280 - BODY_MIN), 338, "at 1280 the body's room is what limits it");
  assert.equal(maxWidthFor("main", PANE_DEFAULT, ALL_SHOWN, 1440 - BODY_MIN), PANE_MAX.main, "at 1440 Main may take its own cap");
  assert.equal(maxWidthFor("sidebar", PANE_DEFAULT, ALL_SHOWN, 400), PANE_MIN.sidebar, "a pane never gets a ceiling under its minimum");
  assert.equal(maxWidthFor("main", PANE_DEFAULT, { sidebar: false, inbox: false, main: true }, 900), PANE_MAX.main, "hidden panes do not limit it");
});
