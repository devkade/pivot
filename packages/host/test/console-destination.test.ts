// Where a composer sends and the words that say so (#147): one answer for the chip, the label, the hint and the
// placeholder, so they never name two places; a Stopped Ticket's composer sends to Main and cannot switch.

import assert from "node:assert/strict";
import { test } from "node:test";
import { destination } from "../src/server/static/state/destination.js";

type View = { kind: "main" } | { kind: "all" } | { kind: "ticket"; id: string };
interface Destination {
  readonly to: "main" | "ticket";
  readonly switchable: boolean;
  readonly chip: string;
  readonly label: string;
  readonly hint: string;
  readonly placeholder: string;
  readonly note?: string;
}
const route = destination as unknown as (view: View, status: string | undefined, chosen: "main" | "ticket") => Destination;
const T1: View = { kind: "ticket", id: "T1" };

// The words each destination is named by; the other one's must not appear.
const NAMES = { main: "Main", ticket: "Executor" } as const;
function namesOne(answer: Destination, why: string) {
  const other = NAMES[answer.to === "main" ? "ticket" : "main"];
  for (const field of ["chip", "label", "hint", "placeholder"] as const) {
    assert.ok(answer[field].includes(NAMES[answer.to]), `${why}: the ${field} "${answer[field]}" names ${NAMES[answer.to]}`);
    assert.ok(!answer[field].includes(other), `${why}: the ${field} "${answer[field]}" does not name ${other}`);
  }
}

test("Main's composer sends to Main and offers nothing else", () => {
  const answer = route({ kind: "main" }, undefined, "main");
  assert.equal(answer.to, "main");
  assert.equal(answer.switchable, false);
  namesOne(answer, "Main");
});

test("a working Ticket sends where the person picked, and the chip says where that is, not where it would switch to", () => {
  const executor = route(T1, "working", "ticket");
  assert.deepEqual([executor.to, executor.switchable, executor.chip], ["ticket", true, "받는 곳: Executor"]);
  namesOne(executor, "working, Executor picked");
  const main = route(T1, "working", "main");
  assert.deepEqual([main.to, main.switchable, main.chip], ["main", true, "받는 곳: Main"]);
  namesOne(main, "working, Main picked");
  assert.equal(executor.note ?? main.note, undefined, "nothing to explain");
});

test("a Stopped Ticket sends to Main whatever was picked, cannot switch, and says why", () => {
  for (const chosen of ["ticket", "main"] as const) {
    const answer = route(T1, "stopped", chosen);
    assert.deepEqual([answer.to, answer.switchable], ["main", false], `picked ${chosen}`);
    namesOne(answer, `stopped, ${chosen} picked`);
    assert.match(answer.note ?? "", /다시 열리지 않습니다/);
  }
});

test("an ended Ticket that resumes keeps its Executor and says that sending reopens it (decision D4)", () => {
  for (const status of ["completed", "dropped"]) {
    const answer = route(T1, status, "ticket");
    assert.deepEqual([answer.to, answer.switchable], ["ticket", true], status);
    assert.match(answer.label, /다시 열립니다/);
    namesOne(answer, status);
  }
  assert.equal(route(T1, undefined, "ticket").to, "ticket", "a status not known yet leaves the pick as it is");
});
