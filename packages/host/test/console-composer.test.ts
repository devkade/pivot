// Where the composer sends (#147): the chip, the hint and the placeholder come from one `composerRoute`, so they cannot
// name different places, and a Stopped Ticket, which never resumes and which `/api/deliver` refuses, sends to Main.

import assert from "node:assert/strict";
import { test } from "node:test";
import { type ComposerRoute, composerRoute } from "./console-kit.ts";

const PLACES = { executor: "Executor", main: "Main" } as const;

/** Every label the person reads names the route's destination and never the other place. */
function namesOnePlace(route: ComposerRoute): void {
  const place = PLACES[route.destination];
  const other = PLACES[route.destination === "executor" ? "main" : "executor"];
  for (const [what, text] of [["chip", route.chip], ["hint", route.hint], ["placeholder", route.placeholder]] as const) {
    if (text === undefined) continue;
    assert.ok(text.includes(place), `the ${what} "${text}" names ${place}`);
    assert.ok(!text.includes(other), `the ${what} "${text}" does not name ${other}`);
  }
}

const ticket = { kind: "ticket", id: "T-1" } as const;

test("the Main view sends to Main and has no chip to switch", () => {
  const route = composerRoute({ kind: "main" }, undefined, "main");
  assert.equal(route.destination, "main");
  assert.equal(route.chip, undefined);
  assert.equal(route.executorAvailable, false);
  assert.equal(route.note, undefined);
  namesOnePlace(route);
});

test("a working Ticket sends where the chip says, for each target", () => {
  const executor = composerRoute(ticket, "working", "ticket");
  assert.equal(executor.destination, "executor");
  assert.equal(executor.chip, "To: Executor");
  assert.equal(executor.executorAvailable, true);
  namesOnePlace(executor);

  const main = composerRoute(ticket, "working", "main");
  assert.equal(main.destination, "main");
  assert.equal(main.chip, "To: Main");
  assert.equal(main.executorAvailable, true);
  assert.equal(main.note, undefined);
  namesOnePlace(main);
});

test("a Stopped Ticket sends to Main whatever was chosen, offers no Executor, and says why", () => {
  for (const target of ["ticket", "main"] as const) {
    const route = composerRoute(ticket, "stopped", target);
    assert.equal(route.destination, "main", `target ${target}`);
    assert.equal(route.chip, "To: Main");
    assert.equal(route.executorAvailable, false);
    assert.equal(route.note, "This Ticket was stopped and does not resume. Messages go to Main.");
    namesOnePlace(route);
  }
});
