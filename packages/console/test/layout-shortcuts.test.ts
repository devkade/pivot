import assert from "node:assert/strict";
import { test } from "node:test";
import { matchesShortcut, pageShortcut, type KeyEvent } from "../src/state/shortcuts.ts";

const cases: readonly { id: string; event: KeyEvent; fallback: KeyEvent }[] = [
  { id: "handle-report", event: { key: "ㄷ", code: "KeyE" }, fallback: { key: "e", code: "KeyD" } },
  { id: "close-tab", event: { key: "ㅈ", code: "KeyW", ctrlKey: true }, fallback: { key: "w", code: "Comma", ctrlKey: true } },
  { id: "focus-main", event: { key: "ㅡ", code: "KeyM", altKey: true }, fallback: { key: "m", code: "Semicolon", altKey: true } },
  { id: "palette", event: { key: "ㅏ", code: "KeyK", metaKey: true }, fallback: { key: "k", code: "KeyT", metaKey: true } },
  { id: "picture-fit", event: { key: "&", code: "Digit1" }, fallback: { key: "1", code: "Numpad1" } },
  { id: "picture-fit", event: { key: "à", code: "Digit0" }, fallback: { key: "0", code: "Numpad0" } },
];
for (const { id, event, fallback } of cases) {
  test(`${id} accepts physical keys and layout letters/digits without bypassing guards (${event.code})`, () => {
    assert.equal(matchesShortcut(id, event, true), true);
    assert.equal(matchesShortcut(id, fallback, true), true);
    for (const guard of [{ isComposing: true }, { keyCode: 229 }, { defaultPrevented: true }, { repeat: true }]) {
      assert.equal(matchesShortcut(id, { ...event, ...guard }, true), false);
    }
    for (const modifier of ["metaKey", "ctrlKey", "altKey", "shiftKey"] as const) {
      if (event[modifier] || (id === "handle-report" && modifier === "shiftKey")) continue;
      assert.equal(matchesShortcut(id, { ...event, [modifier]: true }, true), false, modifier);
    }
    if (id === "handle-report" || id === "close-tab" || id === "focus-main") {
      assert.equal(pageShortcut(event, { editable: true, composer: false, hasTab: true, hasReport: true }, true), undefined);
    }
  });
}
test("character shortcuts do not become physical punctuation shortcuts", () => {
  assert.equal(matchesShortcut("slash", { key: "?", code: "Slash" }), false);
  assert.equal(matchesShortcut("slash", { key: "/", code: "Period" }), true);
  assert.equal(matchesShortcut("escape", { key: "x", code: "Escape" }), false);
});
