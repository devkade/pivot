import assert from "node:assert/strict";
import { test } from "node:test";
import { defineExtension } from "@earendil-works/pi-durable";
import { MemoryStorage } from "@earendil-works/pi-durable/storage/memory";
import { obj } from "@earendil-works/pi-schema";
import { entryId, type ExtensionAPIs, type ExtensionContracts, type ViewAPI, type WebhookAPI } from "@pivot/extension-api";
import { VIEW_LIMITS } from "@pivot/extension-api/render";
import { BOUNDS } from "../src/server/request-fields.ts";
import { ReloadNeedsRestart, startPivotHost } from "../src/assemble.ts";
import { SURFACE_LIMITS as SHARED_LIMITS } from "@pivot/extension-api/surface";
import { SURFACE_LIMITS as CORE_LIMITS } from "@pivot/core/surface";
import { composeFromConfig, SURFACE_LIMITS } from "../src/compose.ts";
import type { LoadedEntry } from "../src/config.ts";
import { ConfigError } from "../src/config-error.ts";
import { extensionContract } from "../src/extension-modules.ts";
import { mountWebhooks, WebhookMountError } from "../src/server/webhooks.ts";
import { deferred, fauxModels, say, scripted, send } from "./kit.ts";

test("Host, Core and the page share extension-api's surface budget", () => {
  assert.equal(SURFACE_LIMITS, SHARED_LIMITS);
  assert.equal(CORE_LIMITS, SHARED_LIMITS);
  const { id, text, body } = BOUNDS;
  assert.deepEqual(VIEW_LIMITS, { ...SHARED_LIMITS, id, text, body });
});

function entry(id: string, apis: ExtensionAPIs, contracts: ExtensionContracts = {}): LoadedEntry {
  return { entryId: id, packageName: "sample", settings: {}, definition: {
    settingsSchema: obj({}), contracts, create: () => apis,
  } };
}

const grants = new Map(["one", "two"].map(id => [id, { packageName: "sample", inputKinds: ["health"] }]));
const compose = (...entries: LoadedEntry[]) => composeFromConfig({
  config: { instance: "test", entries }, agentDir: process.cwd(), viewGrants: grants,
});
const invalid = (error: unknown) => error instanceof ConfigError && error.code === "invalid";
const panel = { key: "summary", inputKind: "health", project: () => ({ summary: "ok", intents: [] }) };
const slot = { version: "slot/1", entry: entryId("one"), key: "box", panelKey: panel.key, slot: "settings" } as const;
const view: ViewAPI = { version: "view/1", catalogs: [], panels: [panel], slots: [slot] };
const provider = (value: ViewAPI, id = "one") => entry(id, { view: value }, { view: "view/1" });

test("view admission requires a version, the installed package, entry and allowed facts", () => {
  const source = provider(view);
  assert.throws(() => compose(entry("one", { view })), invalid);
  assert.throws(() => compose(entry("one", {}, { view: "view/1" })), invalid);
  assert.throws(() => compose(entry("one", { view }, { view: "view/2" } as unknown as ExtensionContracts)), invalid);
  assert.throws(() => compose(entry("one", { execute: () => {} } as ExtensionAPIs)), invalid);
  assert.throws(() => compose({ ...source, packageName: "other" }), invalid);
  assert.throws(() => composeFromConfig({ config: { instance: "test", entries: [source] }, agentDir: process.cwd() }), invalid);
  assert.throws(() => compose(provider({ ...view, panels: [{ ...panel, inputKind: "private" }] })), invalid);
  assert.equal(compose({ ...source, enabled: false }).views.size, 0);
  assert.equal(compose({ ...source, provides: [] }).views.size, 0);
  assert.deepEqual([...compose(source).views.keys()], ["one"]);
});

test("catalog claims and budgets span entries, panel and slot ownership stays local", () => {
  const catalog = { id: "sample.catalog", terms: [{ key: "metric", role: "metric" as const }] };
  const first = provider({ ...view, catalogs: [catalog] });
  const second = provider({ version: "view/1", catalogs: [catalog] }, "two");
  assert.throws(() => compose(first, second), /two.*sample.catalog.*one/);
  assert.throws(() => compose(first, first), invalid);
  assert.throws(() => compose(provider({ ...view, panels: [panel, panel] })), invalid);
  assert.throws(() => compose(provider({ ...view, slots: [slot, { ...slot, key: "other" }] })), invalid);
  assert.throws(() => compose(provider(view, "two")), invalid);
  assert.throws(() => compose(provider({ ...view, panels: [] })), invalid);
  const status = { ...slot, slot: "status" as const };
  assert.throws(() => compose(provider({ ...view, slots: [status, status] })), invalid);
  const many = (id: string) => provider({ version: "view/1", catalogs: [{ id, terms: Array.from({ length: 65 }, (_, i) => ({ key: `k${i}`, role: "group" })) }] }, id);
  assert.equal(compose(many("one")).views.size, 1);
  assert.throws(() => compose(many("one"), many("two")), invalid);
});

test("update, notifications and a virtual backup share status keys without sharing inputs", () => {
  const entries = ["update", "notifications", "backup"].map(id => provider({
    version: "view/1", catalogs: [], panels: [{ ...panel, inputKind: id }],
    slots: [{ ...slot, slot: "status", entry: entryId(id) }],
  }, id));
  const viewGrants = new Map(entries.map(({ entryId, packageName }) => [entryId, { packageName, inputKinds: [entryId] }]));
  const config = { instance: "test", entries };
  const set = composeFromConfig({ config, agentDir: process.cwd(), viewGrants });
  assert.deepEqual([...set.views].map(([id, api]) => [id, api.panels?.[0]?.inputKind]), entries.map(e => [e.entryId, e.entryId]));
  viewGrants.set("backup", { packageName: "sample", inputKinds: ["update"] });
  assert.throws(() => composeFromConfig({ config, agentDir: process.cwd(), viewGrants }), invalid);
});

test("role collisions, duplicate selections and a wider agent scope fail in compose", () => {
  const agent = { kind: "agent", scope: "main", durable: defineExtension({ name: "example" }) } as const;
  const first = entry("one", { agent });
  assert.throws(() => compose(first, entry("two", { agent })), invalid);
  assert.throws(() => compose({ ...first, provides: ["agent", "agent"] }), invalid);
  assert.throws(() => compose({ ...first, settings: { scope: "executor" } }), invalid);
  assert.equal(compose(first, entry("two", { agent: { ...agent, scope: "executor" } })).agents.size, 2);
  const settings = { scope: "executor" };
  assert.throws(() => compose({ ...first, settings, definition: { ...first.definition, create() {
    settings.scope = "main";
    return { agent };
  } } }), invalid);
});

function webhook(version: string): WebhookAPI {
  return { kind: "webhook", routes: [{ path: "/read", trust: "door", methods: ["GET"], async handle() {
    return { status: 200, body: { version } };
  } }] };
}

test("webhook paths fail both at compose and at mount", () => {
  const api = webhook("one");
  for (const routes of [[...api.routes, ...api.routes], [{ ...api.routes[0]!, path: "/../other" as const }]]) {
    const bad = { ...api, routes };
    assert.throws(() => compose(entry("one", { webhook: bad })), invalid);
    assert.throws(() => mountWebhooks(new Map([["one", bad]])), WebhookMountError);
  }
});

function generation(version: string, fail = false) {
  const source = entry("one", {
    trigger: { async start() { if (fail) throw new Error("cannot start"); } },
    webhook: webhook(version),
    view: { ...view, panels: [{ ...panel, project: facts => {
      assert.deepEqual(Object.keys(facts), ["count"]);
      assert.ok(Object.isFrozen(facts));
      return { summary: `${version} ${facts.count}`, intents: [] };
    } }] },
  }, { view: "view/1", trigger: "trigger/1" });
  return compose(source);
}

test("reload drains the pinned read, publishes the next implementation and restores both tables on failure", { timeout: 30_000 }, async () => {
  const first = generation("old");
  const next = generation("new");
  assert.equal(extensionContract([], first), extensionContract([], next));
  const changed = compose(provider({ ...view, slots: [] }));
  assert.notEqual(extensionContract([], first), extensionContract([], { ...first, views: changed.views }));
  const host = await startPivotHost({
    ...first, ...fauxModels(scripted(() => say("unused"))), openStorage: async () => new MemoryStorage(),
    server: { identity: { instance: "test", home: process.cwd(), defaultHome: false }, door: { kind: "loopback", port: 0 }, webhooks: first.webhooks },
  });
  const started = deferred();
  const release = deferred();
  const read = () => host.readPanel("one", "summary", async (owner, kind) => {
    assert.deepEqual([owner, kind], ["one", "health"]);
    started.resolve();
    await release.promise;
    return { revision: "r1", facts: { count: 3 } };
  });
  try {
    await assert.rejects(host.reloadExtensions({ ...first, views: changed.views }), ReloadNeedsRestart);
    assert.equal(await host.readPanel("other", "summary", async () => assert.fail("unknown entry")), undefined);
    const pending = read();
    await started.promise;
    const reload = host.reloadExtensions(next);
    await new Promise<void>(resolve => setImmediate(resolve));
    await assert.rejects(read(), /handing over/);
    release.resolve();
    assert.equal((await pending)?.summary, "old 3");
    await reload;
    assert.equal((await read())?.summary, "new 3");
    await assert.rejects(host.reloadExtensions(generation("broken", true), () => generation("restored")), /cannot start/);
    assert.equal((await read())?.summary, "restored 3");
    const response = await send(host.serverPort!, "/webhooks/one/read", { headers: { host: `127.0.0.1:${host.serverPort}` } });
    assert.deepEqual(response.json(), { version: "restored" });
  } finally {
    release.resolve();
    await host.close();
  }
});
