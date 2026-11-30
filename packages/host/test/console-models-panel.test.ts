// The panel's Models view is browser code (static/parts/models.js, no build), so it is driven here against the DOM stand-in:
// the paths it asks the server for, and the rows it draws from the answers. A route the server now validates but this
// view called without its query left the section a paragraph and an error, which no server-side test could see.

import assert from "node:assert/strict";
import { test } from "node:test";
import { installDocument, tagged, walk, type Fake } from "./console-kit.ts";
import { mountModels } from "../src/server/static/parts/models.js";

installDocument();

const ROLES = [
  { role: "main", model: { provider: "anthropic", model: "claude-opus-5-5" }, thinkingLevel: "medium", source: "settings", path: "/h/bot/config.json", inEffect: true },
  { role: "executor", model: { provider: "opencodex", model: "combo/deepseek-v4.1-flash" }, source: "settings", path: "/h/bot/config.json", inEffect: true },
];
const CATALOGUE = [
  { provider: "anthropic", model: "claude-opus-5-5", contextWindow: 200_000, thinkingLevels: ["off", "low", "medium", "high"] },
  { provider: "opencodex", model: "combo/deepseek-v4.1-flash", contextWindow: 128_000, thinkingLevels: ["off", "high"] },
];
const mount = mountModels as unknown as (box: Fake, api: (path: string, init?: unknown) => Promise<unknown>) => () => Promise<void>;
const create = (globalThis as unknown as { document: { createElement(tag: string): Fake } }).document.createElement;

test("the Models panel asks /api/agents with the conversation its route requires, and draws a row per role", async () => {
  const paths: string[] = [];
  const api = async (path: string) => {
    paths.push(path);
    if (path === "/api/models") return { roles: ROLES };
    if (path.startsWith("/api/agents")) return { settings: {}, catalogue: { items: CATALOGUE } };
    throw new Error(`unexpected ${path}`);
  };
  const box = create("div");
  await mount(box, api)();
  assert.deepEqual(paths, ["/api/models", "/api/agents?conversation=main"], "the same two reads, both acceptable to the server");
  assert.equal(tagged(box, "ext-error").length, 0, "no refusal is drawn");
  const selects = tagged(box, "model-select");
  assert.equal(selects.length, 3, "a model per role and Main's level; the Executor's level is its own entry's");
  assert.deepEqual(selects.map((select) => select.getAttribute("aria-label")), ["Main model", "Main thinking level", "Executor (new Tickets) model"]);
  // The catalogue comes from the agents answer's `catalogue.items`, one <optgroup> per provider: read from the wrong
  // field, the list held only the "(not offered now)" row and no thinking level at all.
  const offered = walk(box).filter((node) => node.tagName === "optgroup").map((group) => (group as unknown as { label: string }).label);
  assert.deepEqual([...new Set(offered)], ["anthropic", "opencodex"], "both providers of the catalogue are offered");
  assert.equal(walk(box).filter((node) => node.tagName === "option").some((option) => option.textContent.includes("not offered now")), false, "the file's models are in the catalogue");
  assert.deepEqual(walk(box).filter((node) => node.tagName === "option").map((option) => (option as unknown as { value: string }).value), ["anthropic/claude-opus-5-5", "opencodex/combo/deepseek-v4.1-flash", "", "off", "low", "medium", "high", "anthropic/claude-opus-5-5", "opencodex/combo/deepseek-v4.1-flash"]);
});

test("a refused read shows the host's reason instead of an empty section", async () => {
  const api = async (path: string) => {
    if (path === "/api/models") return { roles: ROLES };
    throw new Error("conversation must be main or a Ticket id");
  };
  const box = create("div");
  await mount(box, api)();
  assert.match(box.textContent, /conversation must be main or a Ticket id/);
});
