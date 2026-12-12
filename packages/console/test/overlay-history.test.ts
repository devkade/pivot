// An overlay over the page takes one entry in its history: Back closes the overlay, and a close the page made itself
// takes the entry back out, so it never costs a second press. The stack here is the browser's, driven by hand.
import assert from "node:assert/strict";
import { test } from "node:test";
import { type HistoryLike, type HistoryState, overlayHistory } from "../src/state/overlay-history.ts";

/** The window's history as a browser keeps it: entries in order, one current, Back moving to the one below. */
function stack(initial: HistoryState) {
  const entries: HistoryState[] = [initial];
  const calls: string[] = [];
  // One callback per `landed`, answered when a press lands (below).
  const landing: (() => void)[] = [];
  let at = 0;
  const history: HistoryLike = {
    state: () => entries[at],
    push: (state) => {
      calls.push("push");
      entries.splice(at + 1);
      entries.push(state);
      at = entries.length - 1;
    },
    replace: (state) => {
      calls.push("replace");
      entries[at] = state;
    },
    back: () => {
      calls.push("back");
      at -= 1;
    },
    landed: (then) => {
      landing.push(then);
    },
  };
  /** Answer every `landed` waiting on a traversal. */
  const land = () => {
    for (const then of landing.splice(0)) then();
  };
  return {
    history,
    calls,
    entries,
    current: () => entries[at],
    depth: () => at,
    /** What the browser does when the person presses Back: the entry moves, then the page hears `popstate`. */
    press() {
      at -= 1;
      land();
    },
    /** The browser landing the traversal a `back` asked for, which arrives after the call returned. */
    land,
  };
}

test("an overlay takes one entry that keeps the page's own place, and opening another overlay adds no second", () => {
  const page = stack({ visit: 7 });
  const place = overlayHistory(page.history);
  place.open();
  assert.deepEqual(page.calls, ["push"]);
  assert.equal(page.entries.length, 2);
  const entry = page.current();
  assert.equal(entry.visit, 7, "a reload keeps the page's place in its run of visits");
  assert.ok(entry.overlay !== undefined && entry.overlay !== "", "the entry names the overlay that owns it");
  place.open();
  assert.deepEqual(page.calls, ["push"], "the second overlay keeps the one entry");
});

test("closing the overlay from the page takes its entry back out with one Back", () => {
  const page = stack({ visit: 3 });
  const place = overlayHistory(page.history);
  place.open();
  place.close();
  assert.deepEqual(page.calls, ["push", "back"]);
  assert.equal(page.depth(), 0);
  assert.ok(page.current().overlay === undefined, "the page is back on its own entry");
  place.close();
  assert.deepEqual(page.calls, ["push", "back"], "a close with nothing open makes no call");
});

test("Back over an open overlay reports the close, and the page's own answer does not press Back again", () => {
  const page = stack({ visit: 1 });
  const place = overlayHistory(page.history);
  place.open();
  page.press();
  assert.equal(place.popped(), true, "Back, not the page, ended the entry: the overlay closes");
  assert.deepEqual(page.calls, ["push"], "the browser already moved; the page does not move it again");
  place.close();
  assert.deepEqual(page.calls, ["push"], "the overlay's own close after Back is silent");
  assert.equal(place.popped(), false, "Back on the page's own entries leaves them to the route");
});

test("an overlay a view opened above leaves its entry behind, and Back landing on it clears the leftover", () => {
  const page = stack({ visit: 1 });
  const place = overlayHistory(page.history);
  place.open();
  // Opening a Ticket from the drawer writes the route above the overlay's entry, so its entry is no longer the top.
  page.history.push({ visit: 2 });
  place.close();
  assert.deepEqual(page.calls, ["push", "push"], "a buried entry is not reached by Back, so nothing is called");
  page.press();
  assert.equal(place.popped(), false, "the overlay is already closed, so this press closes nothing");
  assert.ok(page.current().overlay === undefined, "the leftover entry no longer claims an overlay");
  assert.equal(page.current().visit, 1, "and it keeps the place it was written at");
});

test("the entry a first Back ends is not mistaken for a second overlay", () => {
  const page = stack({ visit: 5 });
  const place = overlayHistory(page.history);
  place.open();
  const first = page.current().overlay;
  page.press();
  assert.equal(place.popped(), true);
  place.open();
  assert.deepEqual(page.calls, ["push", "push"], "the next overlay takes a fresh entry");
  assert.notEqual(page.current().overlay, first, "and it carries a token of its own");
});

test("a view opened from the overlay takes its entry, so Back returns to the view before", () => {
  const page = stack({ visit: 1 });
  const place = overlayHistory(page.history);
  place.open();
  assert.equal(place.claim(2, "#/ticket/T1"), true, "the overlay's entry is the view's to take");
  assert.deepEqual(page.calls, ["push", "replace"], "with no second entry stacked on it");
  assert.equal(page.entries.length, 2);
  assert.deepEqual(page.current(), { visit: 2 }, "the entry is the view's own, with no overlay on it");
  assert.equal(place.claim(3, "#/ticket/T2"), false, "and nothing else claims an entry that is not this module's");
  place.close();
  assert.deepEqual(page.calls, ["push", "replace"], "a close after the claim presses nothing");
});

test("the Back the page itself pressed is not a person's press", () => {
  const page = stack({ visit: 2 });
  const place = overlayHistory(page.history);
  place.open();
  place.close();
  // The browser answers that Back after the page has already closed the overlay, and possibly after another one opened.
  page.press();
  assert.equal(place.popped(), false, "nothing closes on the page's own press");
  place.open();
  page.press();
  assert.equal(place.popped(), true, "while the next press from a person does close the overlay");
});

test("a reload opens the entry an overlay left behind, and answers once the page is on its own", async () => {
  const page = stack({ visit: 4 });
  const place = overlayHistory(page.history);
  place.open();
  // A reload lands on the overlay's own entry: the page it reloads into has no overlay open.
  const settled = place.reloaded();
  assert.deepEqual(page.calls, ["push", "replace", "back"], "the entry is cleaned and stepped out of");
  page.land();
  await settled;
  assert.equal(page.depth(), 0, "and the boot is answered only once the page is on its own entry");
  assert.ok(page.current().overlay === undefined);
  assert.equal(page.current().visit, 4, "at the place it was written");
  await place.reloaded();
  assert.deepEqual(page.calls, ["push", "replace", "back"], "a page with no overlay on its entry does nothing");
});
