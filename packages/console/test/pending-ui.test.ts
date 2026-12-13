// What a sent message's waiting row says, with no DOM: the mode the host answered with, in the person's own words, and
// the start of the message so two waiting messages are told apart.
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { createElement } from "react";
import type * as WorkingModule from "../src/parts/working.tsx";
import { closeLoader, draw, load, tagged, walk } from "./tree.ts";

const working = await load<typeof WorkingModule>("parts/working.tsx");
after(closeLoader);

test("a queued message says it waits for the turn, a steered one for the tool boundary", () => {
  const box = draw(createElement(working.PendingLines, { pending: [
    { id: "a", text: "change the plan", mode: "queue", at: 1 },
    { id: "b", text: "and also this", mode: "steer", at: 2 },
  ] }));
  const rows = tagged(box, "conv-pending");
  assert.equal(rows.length, 2, "one row per waiting message");
  assert.deepEqual(rows.map((row) => row.getAttribute("data-mode")), ["queue", "steer"]);
  assert.match(rows[0]!.textContent, /대기 중 · 지금 턴이 끝나면 처리/);
  assert.match(rows[1]!.textContent, /대기 중 · 다음 도구 경계에서 반영/);
  assert.deepEqual(tagged(box, "pending-text").map((node) => node.textContent), ["change the plan", "and also this"]);
  assert.equal(walk(box).filter((node) => node.className.includes("working-spinner")).length, 2, "a waiting row turns, so it reads as not done");
});

test("a host that did not say the mode still says the message is waiting, and a long first line is clipped", () => {
  const long = "x".repeat(200);
  const box = draw(createElement(working.PendingLines, { pending: [{ id: "a", text: `${long}\nsecond line`, at: 1 }] }));
  const row = tagged(box, "conv-pending")[0]!;
  assert.equal(row.getAttribute("data-mode"), "unknown");
  assert.match(row.textContent, /대기 중/);
  assert.doesNotMatch(row.textContent, /지금 턴|다음 도구/, "no mode is claimed that the host did not answer with");
  const shown = tagged(box, "pending-text")[0]!.textContent;
  assert.ok(shown.endsWith("…"), `the first line is clipped, got ${shown.length} characters`);
  assert.doesNotMatch(shown, /second line/);
});

test("nothing waiting draws nothing at all", () => {
  const box = draw(createElement(working.PendingLines, { pending: [] }));
  assert.deepEqual(tagged(box, "conv-pending"), []);
  assert.equal(box.textContent, "");
});
