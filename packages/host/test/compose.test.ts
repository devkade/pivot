import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { InMemoryCredentialStore } from "@earendil-works/pi-ai";
import { obj, str } from "@earendil-works/pi-schema";
import {
  definePivotPlugin,
  definePivotPluginDefinition,
  type HostServices,
  type MessengerPlugin,
  type ThreadKey,
  type WatchdogPlugin,
} from "@pivot/plugin-sdk";
import { createFakeMessenger } from "@pivot/plugin-sdk/testing";
import { AuthError } from "../src/auth.ts";
import { composeFromConfig } from "../src/compose.ts";
import { ConfigError, type LoadedConfig, type LoadedEntry } from "../src/config.ts";

const SECRET = "secret-value-0123456789";
const emptySchema = obj({});
const watchdogPlugin: WatchdogPlugin = definePivotPlugin({ kind: "watchdog", name: "wd", start: async () => {} });

interface Seen {
  services: HostServices[];
  settings: unknown[];
  homeThreads: ThreadKey[];
  pending: Promise<void>[];
}

function rig() {
  const seen: Seen = { services: [], settings: [], homeThreads: [], pending: [] };
  const chat = createFakeMessenger({ name: "chat-plugin" });
  const executorDefinition = definePivotPluginDefinition({
    kind: "executor",
    settingsSchema: emptySchema,
    create: (settings, services) => {
      seen.services.push(services);
      seen.settings.push(settings);
      return { plugin: definePivotPlugin({ kind: "executor", name: "exec-plugin", start: async () => {}, deliver: async () => {}, stop: async () => {} }) };
    },
  });
  const messengerDefinition = definePivotPluginDefinition({
    kind: "messenger",
    settingsSchema: obj({ credential: str(), room: str() }),
    create: (settings, services) => {
      seen.services.push(services);
      seen.settings.push(settings);
      seen.pending.push(
        services.credential(settings.credential).then(
          (value) => void seen.settings.push({ resolved: value }),
          (error: unknown) => void seen.settings.push({ failed: error }),
        ),
      );
      return chat as MessengerPlugin;
    },
  });
  const watchdogDefinition = definePivotPluginDefinition({
    kind: "watchdog",
    settingsSchema: obj({ notify: str() }),
    create: (settings, services) => {
      seen.services.push(services);
      seen.settings.push(settings);
      seen.homeThreads.push(services.messenger(settings.notify).homeThread());
      return () => watchdogPlugin;
    },
  });
  const entry = (entryId: string, packageName: string, definition: LoadedEntry["definition"], settings: unknown): LoadedEntry => ({
    entryId,
    packageName,
    definition,
    settings,
  });
  const entries = {
    executor: entry("exec", "pkg-exec", executorDefinition as LoadedEntry["definition"], {}),
    chat: entry("chat", "pkg-chat", messengerDefinition as LoadedEntry["definition"], { credential: "cred", room: "r1" }),
    watchdog: entry("dog", "pkg-dog", watchdogDefinition as LoadedEntry["definition"], { notify: "chat" }),
  };
  const config = (list: LoadedEntry[]): LoadedConfig => ({ path: "/unused", instance: "inst-1", entries: list });
  const credentials = new InMemoryCredentialStore();
  return { seen, chat, entries, config, credentials };
}

async function store(credentials: InMemoryCredentialStore, name: string, key: string): Promise<void> {
  await credentials.modify(name, async () => ({ type: "api_key", key }));
}

describe("composeFromConfig", () => {
  it("maps the kinds: one executor, the messengers, and the Watchdog factories", () => {
    const { entries, config, credentials } = rig();
    const composed = composeFromConfig({ config: config([entries.watchdog, entries.chat, entries.executor]), credentials, agentDir: "/agent" });
    assert.equal(composed.executor, "exec-plugin");
    assert.deepEqual(composed.messengers, ["chat-plugin"]);
    assert.equal(composed.watchdogs.length, 1);
    assert.deepEqual(composed.plugins.map((p) => p.name).sort(), ["pkg-chat", "pkg-exec"]);
  });

  it("requires exactly one executor and at least one messenger", () => {
    const { entries, config, credentials } = rig();
    for (const list of [[entries.chat], [entries.chat, entries.executor, { ...entries.executor, entryId: "exec2" }], [entries.executor]]) {
      assert.throws(() => composeFromConfig({ config: config(list), credentials, agentDir: "/agent" }), ConfigError);
    }
  });

  it("builds Watchdogs after messengers, so the notice thread is the messenger's homeThread", () => {
    const { seen, chat, entries, config, credentials } = rig();
    composeFromConfig({ config: config([entries.watchdog, entries.chat, entries.executor]), credentials, agentDir: "/agent" });
    assert.deepEqual(seen.homeThreads, [chat.homeThread()]);
  });

  it("a Watchdog that notifies a missing or non-messenger entry fails with its path", () => {
    const { entries, config, credentials } = rig();
    for (const notify of ["nope", "exec"]) {
      const watchdog = { ...entries.watchdog, settings: { notify } };
      assert.throws(
        () => composeFromConfig({ config: config([entries.executor, entries.chat, watchdog]), credentials, agentDir: "/agent" }),
        (error: Error) => error instanceof ConfigError && error.code === "plugin" && error.message.startsWith("plugins.dog: ") && error.message.includes(`"${notify}"`),
      );
    }
  });

  it("gives each plugin its own settings slice and a services object with no config tree", () => {
    const { seen, entries, config, credentials } = rig();
    composeFromConfig({ config: config([entries.executor, entries.chat, entries.watchdog]), credentials, agentDir: "/agent-dir" });
    assert.deepEqual(seen.settings.slice(0, 1), [{}]);
    assert.ok(seen.settings.some((s) => JSON.stringify(s) === JSON.stringify({ credential: "cred", room: "r1" })));
    assert.ok(seen.settings.some((s) => JSON.stringify(s) === JSON.stringify({ notify: "chat" })));
    for (const services of seen.services) {
      assert.deepEqual(Object.keys(services).sort(), ["agentDir", "clock", "credential", "entryId", "instance", "messenger"]);
      assert.equal(services.instance, "inst-1");
      assert.equal(services.agentDir, "/agent-dir");
    }
    assert.deepEqual(seen.services.map((s) => s.entryId), ["exec", "chat", "dog"]);
  });

  it("serves a credential by the name from the plugin's settings, and names the entry when it is missing", async () => {
    const found = rig();
    await store(found.credentials, "cred", SECRET);
    composeFromConfig({ config: found.config([found.entries.executor, found.entries.chat]), credentials: found.credentials, agentDir: "/agent" });
    await Promise.all(found.seen.pending);
    assert.ok(found.seen.settings.some((s) => (s as { resolved?: string }).resolved === SECRET));

    const missing = rig();
    composeFromConfig({ config: missing.config([missing.entries.executor, missing.entries.chat]), credentials: missing.credentials, agentDir: "/agent" });
    await Promise.all(missing.seen.pending);
    const failure = missing.seen.settings.map((s) => (s as { failed?: unknown }).failed).find((e) => e !== undefined);
    assert.ok(failure instanceof AuthError);
    assert.match(failure.message, /^plugins\.chat: .*"cred"/);
    assert.ok(!failure.message.includes(SECRET));
  });

  it("lets a script wrap a messenger before it is registered", () => {
    const { entries, config, credentials } = rig();
    const wrapped: MessengerPlugin = { ...createFakeMessenger({ name: "wrapped-plugin" }) };
    const composed = composeFromConfig({
      config: config([entries.executor, entries.chat]),
      credentials,
      agentDir: "/agent",
      wrapMessenger: () => wrapped,
    });
    assert.deepEqual(composed.messengers, ["wrapped-plugin"]);
  });
});
