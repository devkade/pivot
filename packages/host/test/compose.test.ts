import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { obj, str } from "@earendil-works/pi-schema";
import {
  definePivotExtension,
  definePivotExtensionDefinition,
  type HostServices,
  type StartJudge,
  type ThreadKey,
  type WatchdogExtension,
} from "@pivot/extension-api";
import { createFakeMessenger } from "@pivot/extension-api/testing";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createHost } from "@earendil-works/chord";
import { composeFromConfig } from "../src/compose.ts";
import type { LoadedConfig, LoadedEntry } from "../src/config.ts";
import { ConfigError } from "../src/config-error.ts";

const emptySchema = obj({});
const watchdogExtension: WatchdogExtension = definePivotExtension({ kind: "watchdog", name: "wd", start: async () => {} });
const executorExtension = definePivotExtension({ kind: "executor", name: "exec-extension", description: "A test executor.", maxSessions: 4, start: async () => {}, deliver: async () => {}, stop: async () => {} });

interface Seen {
  services: HostServices[];
  settings: unknown[];
  homeThreads: ThreadKey[];
}

function rig() {
  const seen: Seen = { services: [], settings: [], homeThreads: [] };
  const chat = createFakeMessenger({ name: "chat-extension" });
  const executorDefinition = definePivotExtensionDefinition({
    settingsSchema: emptySchema,
    create: (settings, services) => {
      seen.services.push(services);
      seen.settings.push(settings);
      return { executor: executorExtension };
    },
  });
  const messengerDefinition = definePivotExtensionDefinition({
    settingsSchema: obj({ room: str() }),
    create: (settings, services) => {
      seen.services.push(services);
      seen.settings.push(settings);
      assert.deepEqual(services.viewCatalogs?.(), []);
      return { trigger: chat, channel: chat };
    },
  });
  const watchdogDefinition = definePivotExtensionDefinition({
    settingsSchema: obj({ notify: str() }),
    create: (settings, services) => {
      seen.services.push(services);
      seen.settings.push(settings);
      seen.homeThreads.push(services.messenger(settings.notify).homeThread());
      return { watchdog: () => watchdogExtension };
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
    chat: entry("chat", "pkg-chat", messengerDefinition as LoadedEntry["definition"], { room: "r1" }),
    watchdog: entry("dog", "pkg-dog", watchdogDefinition as LoadedEntry["definition"], { notify: "chat" }),
  };
  const config = (list: LoadedEntry[]): Pick<LoadedConfig, "path" | "instance" | "entries"> => ({ path: "/unused", instance: "inst-1", entries: list });
  return { seen, chat, entries, config };
}

describe("composeFromConfig", () => {
  it("maps the kinds: the executors by entry id, the messengers, and the Watchdog factories", () => {
    const { entries, config } = rig();
    // Entries build once each, in settings order (sketch.ts's call site 1): the Watchdog's `notify` entry must come
    // first, since nothing classifies an entry as "a messenger" ahead of calling its own `create`.
    const composed = composeFromConfig({ config: config([entries.executor, entries.chat, entries.watchdog]), agentDir: "/agent" });
    assert.deepEqual(composed.executors, { exec: { extension: "exec", maxSessions: 4 } });
    assert.equal(composed.defaultExecutor, undefined, "no default named: the built-in Executor is the default");
    assert.deepEqual(composed.messengers, ["chat"]);
    assert.equal(composed.watchdogs.length, 1);
    assert.deepEqual(composed.extensions.map((p) => p.name).sort(), ["pkg-chat__chat", "pkg-exec__exec"]);
  });

  it("allows several executors, each under its entry id with its own description and model; a messenger is optional", () => {
    const { entries, config } = rig();
    const second = { ...entries.executor, entryId: "exec2", packageName: "pkg-exec2", description: "Second.", model: { provider: "prov", model: "mod" } };
    const several = composeFromConfig({ config: { ...config([entries.chat, entries.executor, second]), defaultExecutor: "exec2" }, agentDir: "/agent" });
    assert.deepEqual(several.executors, {
      exec: { extension: "exec", maxSessions: 4 },
      exec2: { extension: "exec2", description: "Second.", model: { provider: "prov", modelId: "mod" }, maxSessions: 4 },
    });
    assert.equal(several.defaultExecutor, "exec2");
    const noMessenger = composeFromConfig({ config: config([entries.executor]), agentDir: "/agent" });
    assert.deepEqual(noMessenger.messengers, []);
    const noExecutor = composeFromConfig({ config: config([entries.chat]), agentDir: "/agent" });
    assert.deepEqual(noExecutor.executors, {});
    assert.deepEqual(noExecutor.extensions.map((p) => p.name), ["pkg-chat__chat"]);
  });

  it("hands codemode on with a section budget of 0 by default, and off only when asked", () => {
    const { entries, config } = rig();
    const byDefault = composeFromConfig({ config: config([entries.chat]), agentDir: "/agent" });
    assert.equal(byDefault.builtinExecutor?.codemode, true, "on without a settings key");
    assert.equal(byDefault.builtinExecutor?.codemodeInlineBudget, 0, "the default lists no declarations");
    const off = composeFromConfig({ config: { ...config([entries.chat]), builtin: { codemode: false } }, agentDir: "/agent" });
    assert.equal(off.builtinExecutor?.codemode, undefined);
    const raised = composeFromConfig({ config: { ...config([entries.chat]), builtin: { codemode: true, codemodeInlineBudget: 3000 } }, agentDir: "/agent" });
    assert.equal(raised.builtinExecutor?.codemodeInlineBudget, 3000);
  });

  it("derives the built-in Executor's paths from agentDir", () => {
    const { entries, config } = rig();
    const composed = composeFromConfig({ config: config([entries.chat]), agentDir: "/agent" });
    assert.deepEqual(composed.builtinExecutor, { reportContract: "completion/1", workRoot: "/agent/tickets", agentHome: "/agent/home", codemode: true, codemodeInlineBudget: 0 });
  });

  it("builds a Watchdog after the messenger it notifies, so the notice thread is the messenger's homeThread", () => {
    const { seen, chat, entries, config } = rig();
    composeFromConfig({ config: config([entries.chat, entries.executor, entries.watchdog]), agentDir: "/agent" });
    assert.deepEqual(seen.homeThreads, [chat.homeThread()]);
  });

  it("an entry that asks for another declared later in the file is refused as not built yet", () => {
    const { entries, config } = rig();
    assert.throws(
      () => composeFromConfig({ config: config([entries.watchdog, entries.chat]), agentDir: "/agent" }),
      (error: Error) => error instanceof ConfigError && error.message.includes("not built yet"),
    );
  });

  it("a Watchdog that notifies a missing or non-messenger entry fails with its path", () => {
    const { entries, config } = rig();
    for (const notify of ["nope", "exec"]) {
      const watchdog = { ...entries.watchdog, settings: { notify } };
      assert.throws(
        () => composeFromConfig({ config: config([entries.executor, entries.chat, watchdog]), agentDir: "/agent" }),
        (error: Error) => error instanceof ConfigError && error.code === "extension" && error.message.startsWith("extensions.dog: ") && error.message.includes(`"${notify}"`),
      );
    }
  });

  it("gives each extension its own settings slice and a services object with no config tree", () => {
    const { seen, entries, config } = rig();
    composeFromConfig({ config: config([entries.executor, entries.chat, entries.watchdog]), agentDir: "/agent-dir" });
    assert.deepEqual(seen.settings.slice(0, 1), [{}]);
    assert.ok(seen.settings.some((s) => JSON.stringify(s) === JSON.stringify({ room: "r1" })));
    assert.ok(seen.settings.some((s) => JSON.stringify(s) === JSON.stringify({ notify: "chat" })));
    for (const services of seen.services) {
      assert.deepEqual(Object.keys(services).sort(), ["agentDir", "agentHome", "clock", "entryId", "instance", "messenger", "skillsDir", "timeZone", "viewCatalogs"]);
      assert.deepEqual(services.viewCatalogs?.(), []);
      assert.equal(services.instance, "inst-1");
      assert.equal(services.timeZone, "UTC");
      assert.equal(services.agentDir, "/agent-dir");
    }
    assert.deepEqual(seen.services.map((s) => s.entryId), ["exec", "chat", "dog"]);
  });

  it("publishes only public catalogs after compose, isolated from each reader", () => {
    const { entries, config, seen } = rig();
    const catalog = { id: "example.live", terms: [{ key: "Count", role: "metric" }] } as const;
    const source: LoadedEntry = {
      entryId: "sample", packageName: "pkg-view", settings: {},
      definition: definePivotExtensionDefinition({
        settingsSchema: emptySchema, contracts: { view: "view/1" },
        create: () => ({ view: { version: "view/1", catalogs: [catalog] } }),
      }),
    };
    for (const list of [[source, entries.chat], [entries.chat, source]]) {
      const set = composeFromConfig({ config: config(list), agentDir: "/agent",
        viewGrants: new Map([[source.entryId, { packageName: source.packageName, inputKinds: [] }]]) });
      const read = seen.services.at(-1)?.viewCatalogs;
      const snapshot = read?.();
      assert.deepEqual(snapshot, [catalog]);
      Object.assign(snapshot[0]!, { id: "changed" });
      assert.deepEqual(read?.(), [catalog]);
      assert.deepEqual(set.views.get("sample")?.catalogs, [catalog]);
    }
  });

  // Every shell that runs pnpm is told the store this host's install came from, so an Executor's HOME (the agent home)
  // does not send pnpm to a second store and then into rebuilding the tree it was handed.
  it("hands every entry's services the pnpm store the host read, and nothing when it read none", () => {
    const { seen, entries, config } = rig();
    composeFromConfig({ config: config([entries.executor, entries.chat, entries.watchdog]), agentDir: "/agent", pnpmStoreDir: "/m/pnpm/store/v11" });
    assert.deepEqual(
      seen.services.map((services) => services.pnpmStoreDir),
      ["/m/pnpm/store/v11", "/m/pnpm/store/v11", "/m/pnpm/store/v11"],
    );
    const without = rig();
    composeFromConfig({ config: without.config([without.entries.executor, without.entries.chat, without.entries.watchdog]), agentDir: "/agent" });
    for (const services of without.seen.services) assert.equal("pnpmStoreDir" in services, false);
  });

  it("boots two entries of one package: both connect, each keyed by its own entry id (02)", async () => {
    const { entries, config } = rig();
    const scoped = { ...entries.chat, packageName: "@pivot/extension-chat" };
    const second = { ...scoped, entryId: "chat2", settings: { room: "r2" } };
    const composed = composeFromConfig({ config: config([scoped, second]), agentDir: "/agent" });
    assert.deepEqual([...composed.messengers].sort(), ["chat", "chat2"]);
    assert.deepEqual(composed.extensions.map((p) => p.name).sort(), ["@pivot/extension-chat__chat", "@pivot/extension-chat__chat2"]);
    // Chord, not the composer, is what refuses a bad facet name: load the composed facets into a real host.
    const host = createHost({ onError: () => {} });
    const report = await host.load([...composed.extensions], BACKGROUND_CONTEXT);
    await host.close(BACKGROUND_CONTEXT);
    assert.deepEqual(report.failed, []);
    // Both entries share the package's fixed `name` ("chat-extension"): composing two of them never refuses by
    // itself (03). Only a stored row that actually asks to resolve that name would find it ambiguous.
    const ambiguous = composed.identity["chat-extension"];
    assert.deepEqual(ambiguous, { ambiguous: ["chat", "chat2"] });
  });

  it("resolves a stored package name to its entry (03): the entry id first, else the single messenger declaring it", () => {
    const { entries, config } = rig();
    const composed = composeFromConfig({ config: config([entries.chat, entries.executor]), agentDir: "/agent" });
    assert.equal(composed.identity.chat, "chat", "every configured entry resolves to itself");
    assert.equal(composed.identity["chat-extension"], "chat", "the single messenger named \"chat-extension\" resolves to it");
    assert.equal(composed.identity.nope, undefined, "a name nothing declares resolves to nothing");
  });

  it("an entry id that already equals the ambiguous name wins over the ambiguity", () => {
    const { entries, config } = rig();
    const scoped = { ...entries.chat, packageName: "@pivot/extension-chat", entryId: "chat-extension" };
    const second = { ...scoped, entryId: "chat2", settings: { room: "r2" } };
    const composed = composeFromConfig({ config: config([scoped, second]), agentDir: "/agent" });
    assert.equal(composed.identity["chat-extension"], "chat-extension", "the exact entry id match short-circuits the name search");
  });

  it("a disabled entry still resolves by its own id (the exact match does not need the entry to compose)", () => {
    const { entries, config } = rig();
    const off = { ...entries.executor, enabled: false };
    const composed = composeFromConfig({ config: config([off, entries.chat]), agentDir: "/agent" });
    assert.equal(composed.identity.exec, "exec");
  });

  it("enabled: false composes nothing for that entry, and leaves the rest serving", () => {
    const { entries, config } = rig();
    const off = { ...entries.executor, enabled: false };
    const composed = composeFromConfig({ config: config([off, entries.chat]), agentDir: "/agent" });
    assert.deepEqual(composed.executors, {});
    assert.deepEqual(composed.messengers, ["chat"]);
    assert.deepEqual(composed.extensions.map((p) => p.name), ["pkg-chat__chat"]);
  });

  it("a settings file with no enabled key behaves exactly as one that never named it", () => {
    const { entries, config } = rig();
    const withKey = composeFromConfig({ config: config([{ ...entries.chat, enabled: true }]), agentDir: "/agent" });
    const withoutKey = composeFromConfig({ config: config([entries.chat]), agentDir: "/agent" });
    assert.deepEqual(withKey.messengers, withoutKey.messengers);
    assert.deepEqual(
      withKey.extensions.map((p) => p.name),
      withoutKey.extensions.map((p) => p.name),
    );
  });

  it("provides restricts an entry to the attach points it names: trigger only drops the channel", () => {
    const { entries, config } = rig();
    const triggerOnly = { ...entries.chat, provides: ["trigger"] as const };
    const composed = composeFromConfig({ config: config([triggerOnly]), agentDir: "/agent" });
    assert.equal(composed.triggers.has("chat"), true);
    assert.equal(composed.channels.has("chat"), false);
    // The entry still has a trigger to start, even though `channels` does not carry it (issue 04 splits the two).
    assert.deepEqual(composed.messengers, ["chat"]);
  });

  it("naming an attach point create did not return is refused, never printing a value", () => {
    const { entries, config } = rig();
    const bad = { ...entries.executor, provides: ["webhook"] as const };
    assert.throws(
      () => composeFromConfig({ config: config([bad]), agentDir: "/agent" }),
      (error: Error) => error instanceof ConfigError && error.code === "invalid" && error.message === 'extensions.exec.provides: "webhook" was not returned by pkg-exec',
    );
  });

  it("a settings file without provides composes exactly what it did before (byte for byte)", () => {
    const { entries, config } = rig();
    const explicit = composeFromConfig({ config: config([{ ...entries.chat, provides: ["trigger", "channel"] as const }, entries.executor]), agentDir: "/agent" });
    const implicit = composeFromConfig({ config: config([entries.chat, entries.executor]), agentDir: "/agent" });
    assert.deepEqual(implicit.messengers, explicit.messengers);
    assert.deepEqual(implicit.executors, explicit.executors);
    assert.deepEqual([...implicit.triggers.keys()], [...explicit.triggers.keys()]);
    assert.deepEqual([...implicit.channels.keys()], [...explicit.channels.keys()]);
  });

  it("two entries providing the same judge are refused, naming both", () => {
    const { entries, config } = rig();
    const judge: StartJudge = { kind: "start", admit: () => "no", judge: async () => "drop" };
    const judgeDefinition = definePivotExtensionDefinition({ settingsSchema: emptySchema, create: () => ({ start: judge }) });
    const a = { ...entries.executor, entryId: "judge-a", definition: judgeDefinition };
    const b = { ...entries.executor, entryId: "judge-b", definition: judgeDefinition };
    assert.throws(
      () => composeFromConfig({ config: config([a, b]), agentDir: "/agent" }),
      (error: Error) => error instanceof ConfigError && error.message.includes("judge-a") && error.message.includes("judge-b"),
    );
  });

  it("only an executor entry takes a description or a model (moved from config.test.ts: needs what create() returned)", () => {
    const { entries, config } = rig();
    const described = { ...entries.chat, description: "x" };
    assert.throws(
      () => composeFromConfig({ config: config([described]), agentDir: "/agent" }),
      (error: Error) => error instanceof ConfigError && error.message === "extensions.chat: only an executor entry takes a description or a model",
    );
  });

  it("executors.default naming an entry that is not an executor is refused once what it provides is known", () => {
    const { entries, config } = rig();
    assert.throws(
      () => composeFromConfig({ config: { ...config([entries.chat]), defaultExecutor: "chat" }, agentDir: "/agent" }),
      (error: Error) => error instanceof ConfigError && error.message === "executors.default: names no executor entry",
    );
  });
});
