// The panel's Models view: the paths it asks the server for, and the rows it draws from the answers. A route the server
// now validates but this view called without its query left the section a paragraph and an error, which no server-side
// test could see.

import assert from "node:assert/strict";
import fc from "fast-check";
import { after, test } from "node:test";
import { createElement } from "react";
import type * as ModelsModule from "../src/parts/models.tsx";
import { createClient } from "../src/state/client.ts";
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
  assert.equal(selects.length, 4, "a model and a thinking level per role");
  assert.deepEqual(selects.map((select) => select.getAttribute("aria-label")), ["Main 모델", "Main 사고 수준", "Executor (새 Ticket) 모델", "Executor (새 Ticket) 사고 수준"]);
  // The catalogue comes from the agents answer's `catalogue.items`, one <optgroup> per provider: read from the wrong
  // field, the list held only the "(not offered now)" row and no thinking level at all.
  const offered = walk(box).filter((node) => node.tagName === "optgroup").map((group) => group.getAttribute("label"));
  assert.deepEqual([...new Set(offered)], ["anthropic", "opencodex"], "both providers of the catalogue are offered");
  const options = walk(box).filter((node) => node.tagName === "option");
  assert.equal(options.some((option) => option.textContent.includes("현재 제공되지 않음")), false, "the file's models are in the catalogue");
  assert.deepEqual(
    options.map((option) => option.getAttribute("value")),
    ["anthropic/claude-opus-5-5", "opencodex/combo/deepseek-v4.1-flash", "", "off", "low", "medium", "high", "anthropic/claude-opus-5-5", "opencodex/combo/deepseek-v4.1-flash", "", "off", "high"],
  );
});

test("Executor shows inheritance and sends only its level, including clearing it", () => {
  const sent: unknown[] = [];
  const box = draw(createElement(models.ModelsView, {
    roles: [{ ...ROLES[1]!, inheritedThinkingLevel: "medium", thinkingLevel: "high", builtinThinkingLevel: "low" }],
    catalogue: CATALOGUE.map((item) => ({ ...item, cost: { input: 0, output: 0 } })), note: "", error: "", busy: false,
    send: async (role: string, change: unknown) => { sent.push({ role, change }); },
  }));
  const level = walk(box).find((node) => node.getAttribute("aria-label") === "Executor (새 Ticket) 사고 수준");
  assert.ok(level);
  assert.equal(level.props.value, "high");
  assert.match(level.textContent, /상속.*중간/);
  assert.match(box.textContent, /executors.builtin.thinking.*낮음/);
  const change = level.props.onChange as (event: { currentTarget: { value: string } }) => void;
  change({ currentTarget: { value: "off" } });
  change({ currentTarget: { value: "" } });
  assert.deepEqual(sent, [{ role: "executor", change: { thinkingLevel: "off" } }, { role: "executor", change: { thinkingLevel: null } }]);
});

test("the built-in model offers High while the Executor default stays selected (#535)", () => {
  const sent: unknown[] = [];
  const builtinModel = { provider: "sample", model: "strong" };
  const model = { provider: "sample", model: "basic" };
  const common = { contextWindow: 128_000, cost: { input: 0, output: 0 } };
  const roles = [{ ...ROLES[1]!, model, builtinModel, thinkingLevel: "high" }];
  const box = draw(createElement(models.ModelsView, {
    roles,
    catalogue: [{ ...common, ...model, thinkingLevels: ["off"] }, { ...common, ...builtinModel, thinkingLevels: ["off", "high"] }],
    note: "", error: "", busy: false,
    send: async (role: string, change: unknown) => { sent.push({ role, change }); },
  }));
  const [picker, level] = tagged(box, "model-select");
  assert.equal(picker!.props.value, "sample/basic");
  assert.equal(level!.props.value, "high");
  const high = walk(level!).find((node) => node.tagName === "option" && node.props.value === "high");
  assert.ok(high && !high.props.disabled);
  assert.match(box.textContent, /사고 수준.*sample\/strong/);
  const change = level!.props.onChange as (event: { currentTarget: { value: string } }) => void;
  change({ currentTarget: { value: "high" } });
  assert.deepEqual(sent, [{ role: "executor", change: { thinkingLevel: "high" } }]);
});

test("a built-in thinking override leaves the level picker on the role default", () => {
  const box = draw(createElement(models.ModelsView, {
    roles: [{ ...ROLES[1]!, builtinModel: ROLES[0]!.model, builtinThinkingLevel: "medium" }],
    catalogue: CATALOGUE.map((item) => ({ ...item, cost: { input: 0, output: 0 } })),
    note: "", error: "", busy: false, send: async () => undefined,
  }));
  const level = tagged(box, "model-select")[1]!;
  assert.deepEqual(walk(level).filter((node) => node.tagName === "option").map((node) => node.props.value), ["", "off", "high"]);
  assert.match(box.textContent, /executors.builtin.thinking.*중간/);
});

test("an unsupported explicit Executor level is shown honestly but cannot be selected", () => {
  const box = draw(createElement(models.ModelsView, {
    roles: [{ ...ROLES[1]!, thinkingLevel: "max", inheritedThinkingLevel: "medium" }],
    catalogue: CATALOGUE.map((item) => ({ ...item, cost: { input: 0, output: 0 } })),
    note: "", error: "", busy: false, send: async () => undefined,
  }));
  const level = walk(box).find((node) => node.getAttribute("aria-label") === "Executor (새 Ticket) 사고 수준");
  assert.ok(level);
  assert.equal(level.props.value, "max");
  const stale = walk(level).find((node) => node.tagName === "option" && node.getAttribute("value") === "max");
  assert.ok(stale);
  assert.equal(stale.props.disabled, true);
  assert.match(stale.textContent, /현재 지원되지 않음/);
});

test("a refused read throws the host's reason", async () => {
  const api = async (path: string) => {
    if (path === "/api/models") return { roles: ROLES };
    throw new Error("conversation must be main or a Ticket id");
  };
  await assert.rejects(models.readModels(api as never), /conversation must be main or a Ticket id/);
  // That the mounted section then shows it is a browser test (packages/e2e/test/console/mounted.e2e.test.ts).
});

test("97e305f5: both roles offer the models returned by the main agents route", async () => {
  const modelsByProvider = fc.uniqueArray(fc.tuple(fc.nat(4), fc.nat(99)), { selector: ([provider, model]) => `${provider}/${model}`, maxLength: 12 });
  await fc.assert(fc.asyncProperty(modelsByProvider, fc.constantFrom(undefined, "/api/models", "/api/agents"), fc.nat(), async (items, refused, code) => {
    const catalogue = items.map(([provider, model]) => ({
      provider: `provider-${provider}`,
      model: `family/model-${model}`,
      contextWindow: 128_000,
      cost: { input: 0, output: 0 },
    }));
    const reason = `The host refused ${refused} (${code})`;
    const api = createClient({
      origin: "https://console.test",
      EventSource: class { constructor() { throw new Error("models do not follow streams"); } } as never,
      async fetch(url) {
        const route = url.pathname + url.search;
        assert.ok(route === "/api/models" || route === "/api/agents?conversation=main", route);
        if (url.pathname === refused) return Response.json({ message: reason }, { status: 503 });
        return Response.json(route === "/api/models" ? { roles: ROLES } : { settings: {}, catalogue: { items: catalogue } });
      },
    }).request;
    if (refused !== undefined) {
      await assert.rejects(models.readModels(api), { message: reason, status: 503 });
      return;
    }
    const read = await models.readModels(api);
    const box = draw(createElement(models.ModelsView, { ...read, note: "", error: "", busy: false, send: async () => undefined }));
    const rows = tagged(box, "model-row");
    assert.equal(rows.length, 2);
    for (const row of rows) {
      const offered = walk(row).filter((node) => node.tagName === "optgroup").flatMap((group) =>
        group.children.map((option) => option.getAttribute("value")),
      );
      assert.deepEqual(offered.sort(), catalogue.map(({ provider, model }) => `${provider}/${model}`).sort());
    }
  }), { seed: 97, examples: [[[[0, 0]], undefined, 0]] });
});

test("a level-only change from a stale row sends the level alone, so the saved model stands (506)", async () => {
  // Main's row as a tab that has not refreshed draws it: model A, while the file already holds B, saved elsewhere.
  const sent: { role: string; change: unknown }[] = [];
  const box = draw(createElement(models.ModelsView, {
    roles: ROLES,
    catalogue: CATALOGUE.map((item) => ({ ...item, cost: { input: 0, output: 0 } })),
    note: "",
    error: "",
    busy: false,
    send: async (role: string, change: unknown) => {
      sent.push({ role, change });
    },
  }));
  const level = walk(box).find((node) => node.tagName === "select" && node.getAttribute("aria-label") === "Main 사고 수준");
  assert.ok(level !== undefined, "Main's level picker is drawn");
  const change = level.props.onChange as (event: { currentTarget: { value: string } }) => void;
  change({ currentTarget: { value: "high" } });
  change({ currentTarget: { value: "" } });
  assert.deepEqual(sent, [
    { role: "main", change: { thinkingLevel: "high" } },
    { role: "main", change: { thinkingLevel: null } },
  ], "no model travels with a level change: the host keeps the model the file holds");
});
