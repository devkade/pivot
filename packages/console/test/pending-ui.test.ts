// The waiting messages are a panel directly above the composer, not rows inside the transcript: one line each, the two
// modes told apart by label, icon and colour, nothing drawn when nothing waits, and at most three rows tall.
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { createElement } from "react";
import type * as DockModule from "../src/parts/pending-dock.tsx";
import type { View } from "../src/state/types.ts";
import { closeLoader, draw, load, tagged } from "./tree.ts";

const dock = await load<typeof DockModule>("parts/pending-dock.tsx");
after(closeLoader);

const MAIN: View = { kind: "main" };
const noop = () => undefined;
const rows = (pending: { readonly id: string; readonly text: string; readonly mode?: "queue" | "steer"; readonly at: number }[]) =>
  draw(createElement(dock.PendingRows, { pending, destination: MAIN, cancel: noop, edit: noop }));

test("a queued message and a steered one carry their own label, icon and one-line preview", () => {
  const box = rows([
    { id: "a", text: "change the plan", mode: "queue", at: 1 },
    { id: "b", text: "and also this\nwith a second line", mode: "steer", at: 2 },
  ]);
  const list = tagged(box, "pending-row");
  assert.equal(list.length, 2, "one row per waiting message");
  assert.deepEqual(list.map((row) => row.getAttribute("data-mode")), ["queue", "steer"]);
  assert.deepEqual(tagged(box, "pending-label").map((node) => node.textContent), ["Queue", "Steering"], "the short labels");
  assert.match(tagged(box, "pending-label")[0]!.getAttribute("title") ?? "", /지금 턴이 끝나면 처리/, "queue says when it lands, on its tooltip");
  assert.match(tagged(box, "pending-label")[1]!.getAttribute("title") ?? "", /다음 도구 경계에서 반영/, "steering says when it lands, on its tooltip");
  assert.match(list[1]!.getAttribute("data-sent-to") ?? "", /main/, "the row names the conversation it waits in");
  const previews = tagged(box, "pending-text").map((node) => node.textContent);
  assert.deepEqual(previews, ["change the plan", "and also this"], "the preview is the first line only");
  assert.equal(tagged(box, "pending-cancel").length, 2, "each row can be cancelled");
  assert.equal(tagged(box, "pending-edit").length, 2, "each row can be taken back into the composer");
});

test("the two modes are drawn differently: a clock for queue, a steering arrow for steer", () => {
  const box = rows([
    { id: "a", text: "waits", mode: "queue", at: 1 },
    { id: "b", text: "joins", mode: "steer", at: 2 },
  ]);
  const icons = tagged(box, "icon").map((node) => String(node.children[0]?.props.d ?? ""));
  assert.equal(icons.length, 6, "each row carries a mode icon, an edit pencil and a cancel cross");
  assert.ok(icons[0]!.startsWith("M12 3a9 9 0 1 0 0 18"), "queue draws a clock");
  assert.ok(icons[3]!.startsWith("M4 4v6a5 5 0 0 0 5 5h11"), "steer draws an arrow bending into the line");
  assert.notEqual(icons[0], icons[3], "the two modes are told apart by the icon itself");
  const label = tagged(box, "pending-label");
  assert.match(label[1]!.className, /text-brand/, "steering carries the brand colour");
  assert.match(label[0]!.className, /text-mute/, "queue stays quiet");
});

test("a host that did not say the mode still shows the message, and a long first line is clipped", () => {
  const long = "x".repeat(200);
  const box = rows([{ id: "a", text: `${long}\nsecond line`, at: 1 }]);
  const row = tagged(box, "pending-row")[0]!;
  assert.equal(row.getAttribute("data-mode"), "unknown");
  const shown = tagged(box, "pending-text")[0]!.textContent ?? "";
  assert.ok(shown.endsWith("…"), `the first line is clipped, got ${shown.length} characters`);
  assert.doesNotMatch(shown, /second line/);
});

test("nothing waiting draws nothing at all", () => {
  const box = rows([]);
  assert.deepEqual(tagged(box, "pending-dock"), []);
  assert.equal(box.textContent, "");
});

test("the panel is at most three rows tall and scrolls inside, so a queue never eats the conversation", () => {
  const box = rows(Array.from({ length: 5 }, (_, index) => ({ id: `${index}`, text: `message ${index}`, mode: "queue" as const, at: index })));
  const list = tagged(box, "pending-rows")[0]!;
  assert.match(list.className, /max-h-\[6\.75rem\]/);
  assert.match(list.className, /overflow-y-auto/);
  assert.equal(tagged(box, "pending-row").length, 5, "every waiting message is listed, the rest by scrolling");
});
