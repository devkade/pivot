import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { MemoryStorage } from "@earendil-works/pi-durable/storage/memory";
import { int, obj, oneOf, str } from "@earendil-works/pi-schema";
import { definePivotExtensionDefinition, type EntrySettings, type Panel, type PanelProjection } from "@pivot/extension-api";
import { startPivotHost } from "../src/assemble.ts";
import { composeFromConfig } from "../src/compose.ts";
import { loadPivotConfig } from "../src/config.ts";
import { ConfigError } from "../src/config-error.ts";
import { agentBundles } from "../src/agent-entries.ts";
import { createContributions, notificationSource, updateSource, type PanelSource } from "../src/panels/contributions.ts";
import { createEntriesPanel } from "../src/panels/entries-panel.ts";
import { updateOff } from "../src/panels/update-check.ts";
import { createSettingsFile } from "../src/settings-file.ts";
import { fauxModels, say, scripted, send } from "./kit.ts";

async function fixture(t: TestContext, interrupt = false) {
  const dir = await mkdtemp(join(tmpdir(), "pivot-panels-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, "config.json");
  const model = { provider: "test", model: "test" };
  const settings = { threshold: 3, credential: "private-store", internal: "private-text", mode: "low" };
  await writeFile(path, JSON.stringify({ version: 1, instance: "test", models: { main: model, executor: model }, extensions: {
    backup: { package: "sample", settings }, notifications: { package: "@pivot/extension-notify", settings: { mac: true } },
  } }));
  const field = { description: "Public value", editable: true };
  const schema = obj({ threshold: int({ ...field, minimum: 1, maximum: 10, default: 5 }), credential: str(field), internal: str(), mode: oneOf(["low", "high"], field) });
  const importPackage = async (name: string) => name === "sample" ? { pivotExtension: definePivotExtensionDefinition({ settingsSchema: schema, create: () => ({}) }) } : import(name);
  const entries = createEntriesPanel({ importPackage, settings: createSettingsFile({ path, backupDir: join(dir, "backups") }),
    validate: async candidate => {
      const config = await loadPivotConfig({ path: candidate, importPackage });
      agentBundles(composeFromConfig({ config, agentDir: dir }).agents);
    }, apply: () => "restart" });
  const calls: unknown[] = [];
  let count = 2;
  const sources: PanelSource[] = [
    { entry: "backup", inputKind: "backup", action: "archive", async read() {
      return { facts: { count }, target: { identity: "backup-1", async run() { calls.push("archive"); if (interrupt) throw new Error("private-detail"); return true; } } };
    } },
    notificationSource("notifications", entries.settings!),
    updateSource("update", async () => ({ ...updateOff(), kind: "checkout", channel: "dev", behind: 2, devUpdate: 2,
      detail: "private-update", versions: { installed: { commit: "a".repeat(40) }, newest: { commit: "b".repeat(40) } } }),
    async action => { calls.push(action); return { result: "started" }; }),
  ];
  const setup = sources.map(({ entry, inputKind, action }) => {
    const panel: PanelProjection = { key: "status", inputKind, project(facts) {
      return { summary: JSON.stringify(facts), intents: [{ id: action!, targetRef: String(facts.targetRef) }] };
    } };
    return { entryId: entry, packageName: "sample", settings: {}, definition: { settingsSchema: obj({}), contracts: { view: "view/1" as const },
      create: () => ({ view: { version: "view/1" as const, catalogs: [], panels: [panel] } }) } };
  });
  const compose = () => composeFromConfig({ agentDir: dir, config: { instance: "test", entries: setup },
    viewGrants: new Map(sources.map(s => [s.entry, { packageName: "sample", inputKinds: [s.inputKind] }])) });
  const host = await startPivotHost({ ...compose(), ...fauxModels(scripted(() => say("unused"))), openStorage: async () => new MemoryStorage(),
    panels: { sources, directory: join(dir, "requests") }, server: { entries, identity: { instance: "test", home: dir, defaultHome: false },
      door: { kind: "tailnet", dns: "test.invalid", allow: ["reader", "other"], port: 443 } } });
  t.after(() => host.close());
  const http = (url: string, body?: unknown, login = "reader", origin = true) => send(host.serverPort!, `/api/extensions/${url}`, {
    headers: { host: "test.invalid", "x-forwarded-for": "client", "tailscale-user-login": login, ...(origin && { origin: "https://test.invalid" }) },
    ...(body !== undefined && { method: "POST", body: JSON.stringify(body) }),
  });
  return { http, calls, path, change: () => count++, reload: () => host.reloadExtensions(compose()) };
}

test("settings HTTP projection hides private values, checks the whole candidate and serializes competing revisions", async t => {
  const { http, path } = await fixture(t);
  const route = "backup/settings";
  const response = await http(route);
  assert.equal(response.status, 200, response.text);
  assert.equal(response.headers["cache-control"], "no-store");
  assert.doesNotMatch(response.text, /private|credential|internal/);
  const current = response.json() as EntrySettings;
  assert.deepEqual(current.values, { threshold: 3, mode: "low" });
  const { version, entry, revision } = current;
  const edit = (patch: unknown) => http(route, { version, entry, revision, patch });
  assert.equal((await http(route, { version, entry, revision, enabled: false }, "reader", false)).status, 403);
  assert.equal((await edit({ threshold: 3 })).status, 200);
  assert.equal((await edit({ mode: "x".repeat(110_000) })).status, 400);
  for (const patch of [{ threshold: 12 }, { threshold: 2.5 }, { mode: "bad" }, { internal: "x" }, { credential: "x" }]) {
    const rejected = await edit(patch);
    assert.equal(rejected.status, 400);
    assert.doesNotMatch(rejected.text, /private|config.json|credential/);
  }
  const results = await Promise.all([edit({ threshold: 7 }), edit({ threshold: 7 })]);
  assert.deepEqual(results.map(r => r.status).sort(), [200, 409]);
  assert.equal((results.find(r => r.status === 200)!.json() as EntrySettings).applied, "restart");
  assert.deepEqual(JSON.parse(await readFile(path, "utf8")).extensions.backup.settings, { threshold: 7, credential: "private-store", internal: "private-text", mode: "low" });
});

const intent = (panel: Panel) => ({ version: "intent/1", entry: panel.entry, revision: panel.revision, ...panel.intents[0], requestId: randomUUID() });

test("only a person's separately approved, current target runs, once, through the Host", async t => {
  const { http, calls, change, reload } = await fixture(t);
  const route = "backup/panels/status";
  assert.equal((await http("other/panels/status")).status, 404);
  assert.equal((await http("backup/panels/missing")).status, 404);
  assert.equal((await http(route, undefined, "stranger")).status, 403);
  const response = await http(route);
  assert.equal(response.headers["cache-control"], "no-store");
  const body = intent(response.json() as Panel);
  assert.equal((await http(`${route}/request`, body)).status, 403);
  assert.equal((await http(`${route}/approve`, body, "other")).status, 409);
  assert.equal((await http(`${route}/approve`, body, "reader", false)).status, 403);
  for (const extra of [{ id: "exec" }, { targetRef: "false" }, { entry: "update" }, { revision: "old" }, { args: [] }, { requestId: "bad" }]) {
    assert.ok((await http(`${route}/approve`, { ...body, ...extra })).status >= 400);
  }
  assert.equal((await http(`${route}/approve`, body)).status, 200);
  change();
  assert.equal((await http(`${route}/request`, body)).status, 409);
  const stale = intent((await http(route)).json() as Panel);
  assert.equal((await http(`${route}/approve`, stale)).status, 200);
  await reload();
  assert.equal((await http(`${route}/request`, stale)).status, 409);
  assert.deepEqual(calls, []);
  const fresh = intent((await http(route)).json() as Panel);
  assert.equal((await http(`${route}/approve`, fresh)).status, 200);
  assert.deepEqual((await http(`${route}/request`, fresh)).json(), { status: "accepted" });
  await reload();
  assert.deepEqual((await http(`${route}/request`, fresh)).json(), { status: "accepted" });
  assert.deepEqual((await http(`${route}/requests/${fresh.requestId}`)).json(), { status: "accepted" });
  assert.equal((await http(`${route}/requests/${fresh.requestId}`, undefined, "other")).status, 404);
  assert.equal((await http(`${route}/request`, { ...fresh, id: "apply" })).status, 409);
  assert.deepEqual(calls, ["archive"]);
});

test("an uncertain outcome stays pending through reload, even when another request repeats the approval", async t => {
  const { http, calls, reload } = await fixture(t, true);
  const route = "backup/panels/status";
  const body = intent((await http(route)).json() as Panel);
  assert.equal((await http(`${route}/approve`, body)).status, 200);
  const result = await http(`${route}/request`, body);
  assert.equal(result.status, 503);
  assert.doesNotMatch(result.text, /private-detail/);
  await reload();
  assert.equal((await http(`${route}/approve`, body)).status, 409);
  assert.deepEqual((await http(`${route}/request`, body)).json(), { status: "pending" });
  assert.deepEqual(calls, ["archive"]);
});

test("update and notification snapshots expose only selected facts and bind existing dedicated operations", async t => {
  const { http, calls, path } = await fixture(t);
  for (const entry of ["update", "notifications"]) {
    const route = `${entry}/panels/status`;
    const response = await http(route);
    assert.equal(response.status, 200, response.text);
    assert.doesNotMatch(response.text, /private|config.json|credential/);
    const body = intent(response.json() as Panel);
    assert.equal((await http(`${route}/approve`, body)).status, 200);
    assert.equal(JSON.parse(await readFile(path, "utf8")).extensions.notifications.enabled, undefined);
    assert.equal(calls.length, entry === "update" ? 0 : 1);
    assert.deepEqual((await http(`${route}/request`, body)).json(), { status: "accepted" });
    if (entry === "update") assert.deepEqual(calls, [{ kind: "dev-v2", base: "a".repeat(40), target: "b".repeat(40), requestId: body.requestId }]);
  }
  assert.equal(JSON.parse(await readFile(path, "utf8")).extensions.notifications.enabled, false);
});

test("two sources cannot register the same privileged action on one entry", () => {
  const source = { entry: "x", action: "archive", read: async () => ({ facts: {} }) };
  assert.throws(() => createContributions([{ ...source, inputKind: "a" }, { ...source, inputKind: "b" }], "", async () => undefined, () => 0), ConfigError);
});
