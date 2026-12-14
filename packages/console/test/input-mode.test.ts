// The panel's Input view: how a person's own message reaches a turn that is already going. The path it asks the server
// for, the rows it draws from the answer, and the one word it writes back.
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { createElement } from "react";
import type * as InputModeModule from "../src/parts/input-mode.tsx";
import { closeLoader, draw, load, only, walk } from "./tree.ts";

const part = await load<typeof InputModeModule>("parts/input-mode.tsx");
after(closeLoader);

const ROW = { mode: "queue", source: "settings", path: "/h/bot/config.json", inEffect: true };

test("the Input panel reads the mode from /api/input and draws the two choices with the file's name", async () => {
  const paths: string[] = [];
  const api = async (path: string) => {
    paths.push(path);
    return { input: ROW };
  };
  assert.deepEqual(await part.readInputMode(api as never), ROW);
  assert.deepEqual(paths, ["/api/input"]);

  const sent: string[] = [];
  const box = draw(createElement(part.InputModeView, { row: ROW, note: "", error: "", busy: false, send: async (mode: string) => void sent.push(mode) }));
  const select = only(box, "input-mode-select");
  assert.equal(select.getAttribute("aria-label"), "입력 기본 방식");
  assert.equal(select.props.value, "queue");
  assert.deepEqual(
    walk(select).filter((node) => node.tagName === "option").map((option) => option.getAttribute("value")),
    ["queue", "steer"],
  );
  assert.match(box.textContent, /대기 \(queue\)/, "the mode the file holds is named in words");
  assert.match(box.textContent, /\/h\/bot\/config.json.*적용 중/, "and where it lives, and that the running Pivot took it");
  assert.match(box.textContent, /지금까지의 동작입니다/, "queue says it is what Pivot always did");

  const change = select.props.onChange as (event: { currentTarget: { value: string } }) => void;
  change({ currentTarget: { value: "steer" } });
  assert.deepEqual(sent, ["steer"], "picking the other mode writes it back");
});

test("steer says where the message lands, and an unapplied choice says so", () => {
  const box = draw(createElement(part.InputModeView, { row: { ...ROW, mode: "steer", inEffect: false }, note: "", error: "", busy: false, send: async () => undefined }));
  assert.match(box.textContent, /다음 도구 호출 경계에서 곧바로 들어가/, "the mode explains when the message is read");
  assert.match(box.textContent, /아직 적용되지 않음/);
  assert.equal(only(box, "input-mode-select").getAttribute("disabled"), undefined);
});

test("a refused read or write shows the host's reason", async () => {
  const api = async () => {
    throw new Error("the settings file's input does not load; fix /h/bot/config.json by hand or run check-config");
  };
  await assert.rejects(part.readInputMode(api as never), /check-config/);
});
