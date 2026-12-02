// The panel's Models view: the paths it asks the server for, and the rows it draws from the answers. A route the server
// now validates but this view called without its query left the section a paragraph and an error, which no server-side
// test could see.

import assert from "node:assert/strict";
import { after, test } from "node:test";
import { createElement } from "react";
import type * as ModelsModule from "../src/parts/models.tsx";
import { closeLoader, draw, load, tagged, walk } from "./tree.ts";

const models = await load<typeof ModelsModule>("parts/models.tsx");
after(closeLoader);

const ROLES = [
  { role: "main", model: { provider: "anthropic", model: "claude-opus-5-5" }, thinkingLevel: "medium", source: "settings", path: "/h/bot/config.json", inEffect: true },
  { role: "executor", model: { provider: "opencodex", model: "combo/deepseek-v4.1-flash" }, source: "settings", path: "/h/bot/config.json", inEffect: true },
];
const CATALOGUE = [
  { provider: "anthropic", model: "claude-opus-5-5", contextWindow: 200_000, thinkingLevels: ["off", "low", "medium", "high"] },
  { provider: "opencodex", model: "combo/deepseek-v4.1-flash", contextWindow: 128_000, thinkingLevels: ["off", "high"] },
];

test("the Models panel asks /api/agents with the conversation its route requires, and draws a row per role", async () => {
  const paths: string[] = [];
  const api = async (path: string) => {
    paths.push(path);
    if (path === "/api/models") return { roles: ROLES };
    if (path.startsWith("/api/agents")) return { settings: {}, catalogue: { items: CATALOGUE } };
    throw new Error(`unexpected ${path}`);
  };
  const read = await models.readModels(api as never);
  assert.deepEqual(paths, ["/api/models", "/api/agents?conversation=main"], "the same two reads, both acceptable to the server");

  const box = draw(createElement(models.ModelsView, { ...read, note: "", error: "", busy: false, send: async () => undefined }));
  assert.equal(tagged(box, "ext-error").length, 0, "no refusal is drawn");
  const selects = tagged(box, "model-select");
  assert.equal(selects.length, 3, "a model per role and Main's level; the Executor's level is its own entry's");
  assert.deepEqual(selects.map((select) => select.getAttribute("aria-label")), ["Main 모델", "Main 사고 수준", "Executor (새 Ticket) 모델"]);
  // The catalogue comes from the agents answer's `catalogue.items`, one <optgroup> per provider: read from the wrong
  // field, the list held only the "(not offered now)" row and no thinking level at all.
  const offered = walk(box).filter((node) => node.tagName === "optgroup").map((group) => group.getAttribute("label"));
  assert.deepEqual([...new Set(offered)], ["anthropic", "opencodex"], "both providers of the catalogue are offered");
  const options = walk(box).filter((node) => node.tagName === "option");
  assert.equal(options.some((option) => option.textContent.includes("현재 제공되지 않음")), false, "the file's models are in the catalogue");
  assert.deepEqual(
    options.map((option) => option.getAttribute("value")),
    ["anthropic/claude-opus-5-5", "opencodex/combo/deepseek-v4.1-flash", "", "off", "low", "medium", "high", "anthropic/claude-opus-5-5", "opencodex/combo/deepseek-v4.1-flash"],
  );
});

test("a refused read throws the host's reason, which the section shows instead of an empty one", async () => {
  const api = async (path: string) => {
    if (path === "/api/models") return { roles: ROLES };
    throw new Error("conversation must be main or a Ticket id");
  };
  await assert.rejects(models.readModels(api as never), /conversation must be main or a Ticket id/);
  const box = draw(createElement(models.ModelsView, { roles: [], catalogue: [], note: "", error: "conversation must be main or a Ticket id", busy: false, send: async () => undefined }));
  assert.match(box.textContent, /conversation must be main or a Ticket id/);
});
