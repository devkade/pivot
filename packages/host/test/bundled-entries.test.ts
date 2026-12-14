import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { obj } from "@earendil-works/pi-schema";
import { definePivotExtensionDefinition } from "@pivot/extension-api";
import { createFakeMessenger } from "@pivot/extension-api/testing";
import { createManualClock, sourceRecorder } from "@pivot/extension-schedule/testing";
import { agentBundles } from "../src/agent-entries.ts";
import { startPivotHost } from "../src/assemble.ts";
import { openSqliteStorage } from "../src/storage.ts";
import { call, fauxModels, say, scripted, send } from "./kit.ts";
import { composeFromConfig } from "../src/compose.ts";
import { loadPivotConfig } from "../src/config.ts";
import { createEntriesPanel, EntryChangeError } from "../src/panels/entries-panel.ts";
import { createSettingsFile } from "../src/settings-file.ts";

test("settings/1 discovers defaults, preserves old notification edits and restricts schedule references", async t => {
  const { panel, saved } = await fixture(t, { chat: room });
  const notifications = await panel.settings!("notifications");
  assert.equal(notifications.enabled, false);
  assert.equal(notifications.fields.find(f => f.key === "browser")?.default, true);
  assert.equal(notifications.fields.find(f => f.key === "mac")?.default, false);
  const edit = { version: "settings/1", entry: "notifications", revision: notifications.revision, enabled: true, patch: { mac: true } };
  assert.equal((await panel.settings!("notifications", edit)).applied, "restart");
  await panel.set("notifications", { preferences: { quiet: "22:00-07:30" } });
  assert.deepEqual((await panel.settings!("notifications")).values, { mac: true, quiet: "22:00-07:30" });
  const schedule = await panel.settings!("schedule");
  assert.deepEqual(schedule.fields.map(field => field.type === "entry" && field.choices), [["chat"]]);
  const setup = { ...edit, entry: "schedule", revision: schedule.revision };
  await assert.rejects(panel.settings!("schedule", { ...setup, patch: { notify: "notifications" } }), EntryChangeError);
  await panel.settings!("schedule", { ...setup, patch: { notify: "chat" } });
  assert.deepEqual((await saved()).schedule.settings, { notify: "chat" });
  assert.doesNotMatch(JSON.stringify(await panel.settings!("chat")), /private-bot/);
});

test("notification preferences are optional, validated, and survive disabling and re-enabling", async (t) => {
  const { panel, boot, saved } = await fixture(t, {});
  assert.equal((await boot()).triggers.has("notifications"), false);
  const id = "notifications";
  const preferences = { mac: true, browser: false, quiet: "22:00-07:30", resources: true };
  await panel.set(id, { enabled: true, preferences });
  assert.ok((await boot()).webhooks.has(id));
  assert.equal((await panel.set(id, { preferences })).applied, "unchanged");
  await assert.rejects(panel.set(id, { preferences: { privateKey: "invalid" } }), EntryChangeError);
  await assert.rejects(panel.set(id, { preferences: { quiet: "25:99" } }), EntryChangeError);
  await assert.rejects(panel.set("schedule", { enabled: true, preferences }), EntryChangeError);
  await panel.set(id, { enabled: false });
  assert.equal((await boot()).triggers.has(id), false);
  await panel.set(id, { enabled: true });
  assert.deepEqual((await saved())[id].settings, preferences);
  assert.deepEqual((await panel.list()).find((row) => row.id === id)?.preferences, preferences);
});

test("the enrollment route serves the same public key after a code reload and a fresh host open", async (t) => {
  const { boot, dir } = await fixture(t, { alerts: { package: "@pivot/extension-notify", settings: {} } });
  let first: string | undefined;
  for (let generation = 0; generation < 2; generation++) {
    const set = await boot();
    const host = await startPivotHost({
      ...fauxModels(scripted(() => say(""))),
      openStorage: () => openSqliteStorage(join(dir, "state.sqlite")),
      extensions: set.extensions, messengers: set.messengers, builtinExecutor: set.builtinExecutor,
      server: { webhooks: set.webhooks, identity: { instance: "test", home: dir, defaultHome: false }, door: { kind: "loopback", port: 0 } },
    });
    try {
      const key = async () => {
        const response = await send(host.serverPort!, "/webhooks/alerts/devices", { headers: { host: `127.0.0.1:${host.serverPort}`, "sec-fetch-site": "same-origin", "x-pivot-device": "1" } });
        assert.equal(response.status, 200, response.text);
        const body = JSON.parse(response.text);
        assert.deepEqual(Object.keys(body), ["publicKey"]);
        assert.equal(body.publicKey.length, 87);
        return body.publicKey;
      };
      const current = await key();
      first ??= current;
      assert.equal(current, first);
      await host.reloadExtensions(await boot());
      assert.equal(await key(), first);
    } finally {
      await host.close();
    }
  }
});

test("two enabled notification aliases cannot deliver twice", async (t) => {
  const entry = { package: "@pivot/extension-notify", settings: {} };
  const { boot } = await fixture(t, { alerts: entry, devices: entry });
  await assert.rejects(boot(), /extensions.devices: duplicate notifications/);
});

const room = { package: "@pivot/extension-messenger", settings: { botId: "private-bot", guildId: "1", channelId: "100" } };
const schedule = "@pivot/extension-schedule";

async function fixture(t: TestContext, extensions: Record<string, unknown>) {
  const dir = await mkdtemp(join(tmpdir(), "pivot-bundled-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, "config.json");
  const model = { provider: "test", model: "test" };
  await writeFile(path, JSON.stringify({ version: 1, instance: "test", models: { main: model, executor: model }, extensions }));
  const clock = createManualClock(Date.UTC(2026, 1, 1));
  const importPackage = async (name: string) => {
    if (name === "custom-channel") return {
      pivotExtension: definePivotExtensionDefinition({ settingsSchema: obj({}), create: () => ({ channel: createFakeMessenger() }) }),
    };
    return import(name);
  };
  const boot = async (candidate = path) => composeFromConfig({ config: await loadPivotConfig({ path: candidate, importPackage }), agentDir: dir, clock });
  const panel = createEntriesPanel({
    importPackage,
    settings: createSettingsFile({ path, backupDir: join(dir, "backups") }),
    validate: async (candidate) => void agentBundles((await boot(candidate)).agents),
    apply: () => "restart",
  });
  return { dir, panel, clock, boot, saved: async () => JSON.parse(await readFile(path, "utf8")).extensions };
}

test("first activation binds a messenger, restart installs only Main's three tools and stopping releases the store and timer", async (t) => {
  const { panel, clock, boot, saved } = await fixture(t, { chat: room });
  const recorder = sourceRecorder();
  const start = async () => {
    const { agents, triggers } = await boot();
    const agent = agents.get("schedule")!;
    assert.ok(agentBundles(agents).main.includes(agent.durable.name));
    assert.ok(!agentBundles(agents).executor.includes(agent.durable.name));
    const tools = agent.durable.tools ?? [];
    assert.deepEqual(tools.map((tool) => tool.name), ["schedule_set", "schedule_list", "schedule_cancel"]);
    const handle = await triggers.get("schedule")!.start(recorder.receive, recorder.context);
    assert.ok(handle);
    assert.equal(clock.pending(), 1);
    const call = async (name: string, args: Record<string, unknown> = {}) => {
      const tool = tools.find((candidate) => candidate.name === name)!;
      const result = await tool.execute(args as never, {} as never, BACKGROUND_CONTEXT) as { output: { text: string }[] };
      return JSON.parse(result.output[0]!.text);
    };
    return { call, handle };
  };
  assert.equal((await boot()).triggers.has("schedule"), false);
  assert.ok(!JSON.stringify(await panel.list()).includes("private-bot"));
  assert.equal((await panel.set("schedule", { enabled: true })).applied, "restart");
  assert.deepEqual(await saved(), { chat: room, schedule: { package: schedule, settings: { notify: "chat" } } });
  const first = await start();
  assert.equal((await first.call("schedule_set", { when: "in 30m", brief: "check" })).id, "s1");
  await assert.rejects(panel.set("chat", { enabled: false }), EntryChangeError);
  await panel.set("schedule", { enabled: false });
  await first.handle.stop();
  assert.equal(clock.pending(), 0);
  await assert.rejects(first.call("schedule_list"), /not running/);
  const off = await boot();
  assert.equal(off.agents.has("schedule"), false);
  assert.equal(off.triggers.has("schedule"), false);
  await panel.set("schedule", { enabled: true });
  const second = await start();
  assert.equal((await second.call("schedule_list")).schedules[0].id, "s1");
  assert.equal((await second.call("schedule_cancel", { id: "s1" })).endReason, "cancelled");
  assert.deepEqual((await second.call("schedule_list")).schedules, []);
  await second.handle.stop();
  assert.equal(clock.pending(), 0);
});

test("Main can use Schedule across host restarts and source reload with the same SQLite store", { timeout: 30_000 }, async (t) => {
  // A channel alone supplies a real home thread without opening a network listener.
  const { dir, panel, boot, clock } = await fixture(t, { chat: { ...room, provides: ["channel"] } });
  await panel.set("schedule", { enabled: true, notify: "chat" });
  for (const [name, args] of [["schedule_set", { when: "in 30m", brief: "check" }], ["schedule_list", {}], ["schedule_cancel", { id: "s1" }]] as const) {
    const set = await boot();
    const bundles = agentBundles(set.agents);
    const main = scripted((last) => last.role === "toolResult" ? say("done") : call(name, args));
    const host = await startPivotHost({
      ...fauxModels(main),
      openStorage: () => openSqliteStorage(join(dir, "state.sqlite")),
      extensions: set.extensions,
      messengers: set.messengers,
      mainExtensions: bundles.main,
      builtinExecutor: { ...set.builtinExecutor, agentExtensions: bundles.executor },
      server: { identity: { instance: "test", home: dir, defaultHome: false }, door: { kind: "loopback", port: 0 } },
    });
    try {
      if (name === "schedule_list") await host.reloadExtensions(await boot());
      assert.equal(clock.pending(), 1);
      const port = host.serverPort!;
      const origin = `http://127.0.0.1:${port}`;
      const response = await send(port, "/api/say", {
        method: "POST", headers: { host: `127.0.0.1:${port}`, origin, "content-type": "application/json" },
        body: JSON.stringify({ text: name, clientMessageId: name }),
      });
      assert.ok(response.status < 300, response.text);
      await main.whenCalls(2);
      const answer = JSON.parse(main.calls[1]!.text);
      if (name === "schedule_list") assert.deepEqual(answer.schedules.map((item: { id: string }) => item.id), ["s1"]);
      else assert.equal(answer.id, "s1");
      if (name === "schedule_cancel") assert.equal(answer.endReason, "cancelled");
    } finally {
      await host.close();
    }
    assert.equal(clock.pending(), 0);
  }
});

test("a broken notification reference can be repaired by re-enabling the channel or disabling the source", async (t) => {
  for (const source of ["schedule", "watchdog"]) {
    const { panel, boot, saved } = await fixture(t, {
      chat: { ...room, enabled: false },
      [source]: { package: `@pivot/extension-${source}`, settings: { notify: "chat" } },
    });
    await assert.rejects(boot(), /does not exist/);
    const rows = await panel.list();
    assert.equal(rows.find((row) => row.id === source)?.enabled, true);
    assert.equal(rows.find((row) => row.id === "chat")?.enabled, false);
    const pending = rows.find((row) => row.setup === "notify")!;
    assert.equal(pending.channels, undefined);
    await assert.rejects(panel.set(pending.id, { enabled: true }), /repair the extension configuration/);
    assert.ok(!JSON.stringify(rows).includes("private-bot"));
    const before = await saved();
    await assert.rejects(panel.set("tool-bash", { enabled: false }), EntryChangeError);
    assert.deepEqual(await saved(), before);
    if (source === "schedule") await panel.set("chat", { enabled: true });
    else await panel.set(source, { enabled: false });
    assert.equal((await boot()).channels.has("chat"), source === "schedule");
    assert.deepEqual((await saved())[source].settings, { notify: "chat" });
  }
});

test("a custom channel with implicit provides can receive the first Schedule and Watchdog notifications", async (t) => {
  const channel = { package: "custom-channel", settings: {} };
  const { panel, saved, boot } = await fixture(t, { custom: channel, disabled: { ...channel, enabled: false } });
  const channels = [...(await boot()).channels.keys()];
  assert.deepEqual(channels, ["custom"]);
  for (const id of ["schedule", "watchdog"]) {
    assert.deepEqual((await panel.list()).find((row) => row.id === id)?.channels, channels);
    await panel.set(id, { enabled: true, notify: "custom" });
    assert.deepEqual((await saved())[id].settings, { notify: "custom" });
  }
});

test("choose between enabled channels without replacing a custom id or accepting an arbitrary package", async (t) => {
  const extensions = { schedule: room, other: room, off: { ...room, enabled: false }, source: { ...room, provides: ["trigger"] } };
  const { panel, saved } = await fixture(t, extensions);
  const row = (await panel.list()).find((entry) => entry.package === schedule)!;
  assert.equal(row.id, "schedule-2");
  assert.deepEqual(row.channels, ["schedule", "other"]);
  await assert.rejects(panel.set(row.id, { enabled: true }), EntryChangeError);
  await assert.rejects(panel.set(row.id, { enabled: true, notify: "off" }), EntryChangeError);
  await assert.rejects(panel.set("external", { enabled: true }), EntryChangeError);
  assert.deepEqual(await saved(), extensions);
  await panel.set(row.id, { enabled: true, notify: "other" });
  await panel.set("watchdog", { enabled: true, notify: "schedule" });
  assert.deepEqual((await saved())[row.id], { package: schedule, settings: { notify: "other" } });
  assert.deepEqual((await saved()).schedule, room);
  assert.equal((await saved()).watchdog.settings.notify, "schedule");
  assert.equal((await panel.list()).filter((entry) => entry.package === schedule).length, 1);
});

test("configured aliases, scopes, custom settings and disablement win over bundled entries", async (t) => {
  const extensions = {
    chat: room,
    reminders: { package: "../../../extensions/schedule/src/index.ts", settings: { notify: "chat", tickMs: 12345 }, enabled: false },
    library: { package: "@pivot/agent-skills", settings: { scope: "main" } },
    shell: { package: "@pivot/coding-tools", settings: { tool: "bash", scope: "executor" } },
  };
  const { panel, saved, boot } = await fixture(t, extensions);
  const rows = await panel.list();
  assert.deepEqual(rows.filter((row) => ["skills", "tool-bash", "schedule", "messenger"].includes(row.id)), []);
  assert.equal(rows.find((row) => row.id === "reminders")?.enabled, false);
  await panel.set("reminders", { enabled: true });
  assert.deepEqual((await boot()).agents.get("reminders")?.durable.tools?.map((tool) => tool.name), ["schedule_set_reminders", "schedule_list_reminders", "schedule_cancel_reminders"]);
  await panel.set("reminders", { enabled: false });
  assert.deepEqual(await saved(), extensions);
});
