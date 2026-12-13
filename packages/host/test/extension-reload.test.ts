import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { pathToFileURL } from "node:url";
import { defineExtension, defineTool } from "@earendil-works/pi-durable";
import { obj } from "@earendil-works/pi-schema";
import { MemoryStorage } from "@earendil-works/pi-durable/storage/memory";
import { defineReplyPolicy, REPLY_POLICY_NAME, type ReplyPolicy, entryId, type SourceContext, type TriggerAPI, type WebhookAPI } from "@pivot/extension-api";
import { createSchedule, commitScheduleState, fireIdOf, readScheduleState } from "@pivot/extension-schedule";
import { createManualClock, NOTIFY_THREAD } from "@pivot/extension-schedule/testing";
import { defineAgentFacet, definePivotExtensionFacet } from "@pivot/extension-api/chord";
import { suggestReply } from "@pivot/reply-policy";
import { createFakeHostServices, createFakeExecutor, createFakeMessenger, type FakeMessenger } from "@pivot/extension-api/testing";
import { ReloadNeedsRestart, startPivotHost, type HostConfig } from "../src/assemble.ts";
import { extensionModules } from "../src/extension-modules.ts";
import { call, deferred, fauxModels, parseTrigger, say, scripted, send, withTimeout } from "./kit.ts";

const OPTIONS = { timeout: 30_000 };
const dir = await mkdtemp(join(tmpdir(), "pivot-extension-reload-"));
const builtinExecutor = { workRoot: join(dir, "work"), agentHome: join(dir, "home") };
after(() => rm(dir, { recursive: true, force: true }));

function setup() {
  const tickets: string[] = [];
  const created = deferred();
  const main = scripted((last) => {
    const trigger = parseTrigger(last.text);
    if (trigger) return call("create_ticket", { triggerRef: trigger.ref, brief: "do the thing" });
    if (last.text.startsWith("[ticket ")) {
      tickets.push(last.text);
      created.resolve();
    }
    return say("done");
  });
  const messenger = createFakeMessenger();
  const executor = createFakeExecutor();
  const config: HostConfig = {
    ...fauxModels(main),
    openStorage: async () => new MemoryStorage(),
    extensions: [
      { name: "@pivot/test-messenger", facet: definePivotExtensionFacet(messenger, { entryId: messenger.name }) },
      { name: "@pivot/test-executor", facet: definePivotExtensionFacet(executor, { entryId: executor.name }) },
    ],
    executors: { test: { extension: executor.name } },
    defaultExecutor: "test",
    messengers: [messenger.name],
  };
  return { config, messenger, executor, created, tickets };
}

const set = (config: HostConfig, messenger: FakeMessenger) => ({
  extensions: [{ name: "@pivot/test-messenger", facet: definePivotExtensionFacet(messenger, { entryId: messenger.name }) }, config.extensions[1]!],
  messengers: config.messengers,
  ...(config.executors ? { executors: config.executors } : {}),
});

test("reloadExtensions: the new messenger object takes the next post", OPTIONS, async () => {
  const { config, messenger, created } = setup();
  const host = await startPivotHost(config);
  try {
    const second: FakeMessenger = messenger.restart();
    await host.reloadExtensions(set(config, second));
    await second.emit({ text: "please do the thing" });
    await withTimeout(created.promise, "a Ticket from the post after the reload");
    assert.equal(second.openedThreads.length, 1, "the reloaded messenger opened the Ticket's thread");
  } finally {
    await host.close();
  }
});

test("a reply policy reload leaves one final reply per run and changes only the next reminder", OPTIONS, async () => {
  const { config, messenger } = setup();
  const started = deferred();
  const release = deferred();
  const main = scripted((last) => {
    const threadKey = last.text.split("\nthreads: ")[1];
    if (threadKey) return call("reply", { threadKey, text: "Delivered" });
    return say(parseTrigger(last.text) ? "Undelivered" : "");
  });
  const models = fauxModels({ ...main, async factory(...args) {
    started.resolve();
    await release.promise;
    return main.factory(...args);
  } });
  const install = (target: FakeMessenger, policy: ReplyPolicy) => {
    const agent = defineReplyPolicy(policy).create({}, createFakeHostServices({ entryId: "reply-policy" })).agent!;
    const base = set(config, target);
    return { ...base, extensions: [...base.extensions, { name: "policy", facet: defineAgentFacet(agent.durable) }] };
  };
  const host = await startPivotHost({ ...config, ...models, ...install(messenger, suggestReply), mainExtensions: [REPLY_POLICY_NAME] });
  try {
    await messenger.emit({ text: "first" });
    await withTimeout(started.promise, "first request");
    const next = messenger.restart();
    const reload = host.reloadExtensions(install(next, () => "New reminder"));
    await new Promise<void>((resolve) => setImmediate(resolve));
    release.resolve();
    await reload;
    assert.match(main.calls[1]!.text, /^\[pivot\] Your last message was not delivered/);
    await next.emit({ text: "second" });
    await main.whenCalls(6);
    await host.current()!.drain(AbortSignal.timeout(5_000));
    assert.equal(main.calls[4]!.text, `[pivot] New reminder\nthreads: ${next.channel}`);
    assert.deepEqual(next.sent.map(({ threadKey, text }) => [threadKey, text]), [[next.channel, "Delivered"], [next.channel, "Delivered"]]);
  } finally {
    release.resolve();
    await host.close();
  }
});

test("a running Pi tool returns its old result before the next call uses the replacement", OPTIONS, async () => {
  const started = deferred();
  const finish = deferred();
  const main = scripted((last) => last.role === "toolResult" ? say("done") : call("generation", {}));
  const set = (version: string) => {
    const tool = defineTool({
      name: "generation", description: "Read the version", parameters: obj({}),
      async execute() {
        started.resolve();
        await finish.promise;
        return { output: [{ type: "text" as const, text: version }] };
      },
    });
    const facet = defineAgentFacet(defineExtension({ name: "version", tools: [tool] }));
    return { extensions: [{ name: "version", facet }], messengers: [] };
  };
  const host = await startPivotHost({ builtinExecutor, ...set("old"), ...fauxModels(main), mainExtensions: ["version"], openStorage: async () => new MemoryStorage() });
  try {
    const running = host.current()!;
    const ask = (id: string) => running.core.receive({
      source: { entry: entryId("test") }, triggerId: id, text: "which version?", author: { id: "me" },
      threadKeys: [NOTIFY_THREAD], addressed: true, receivedAt: Date.now(), raw: {},
    });
    await ask("first");
    await withTimeout(started.promise, "old tool started");
    const reload = host.reloadExtensions(set("new"));
    await new Promise<void>((resolve) => setImmediate(resolve));
    await assert.rejects(ask("during"), /handing over/);
    finish.resolve();
    await reload;
    assert.equal(host.current(), running);
    assert.equal(main.calls[1]!.text, "old");
    await ask("second");
    await main.whenCalls(4);
    assert.equal(main.calls[3]!.text, "new");
  } finally {
    finish.resolve();
    await host.close();
  }
});

test("a webhook holds its generation until its handler returns", OPTIONS, async () => {
  const { config, messenger } = setup();
  const started = deferred();
  const finish = deferred();
  const hooks = (version: string) => new Map<string, WebhookAPI>([["sample", { kind: "webhook", routes: [{
    path: "/version", methods: ["GET"], trust: "door",
    async handle() {
      started.resolve();
      await finish.promise;
      return { status: 200, body: { version } };
    },
  }] }]]);
  const host = await startPivotHost({ ...config, server: {
    identity: { instance: "test", home: dir, defaultHome: false }, door: { kind: "loopback", port: 0 }, webhooks: hooks("one"),
  } });
  const read = () => send(host.serverPort!, "/webhooks/sample/version", { headers: { host: `127.0.0.1:${host.serverPort}` } });
  try {
    const first = read();
    await withTimeout(started.promise, "webhook running");
    const reload = host.reloadExtensions({ ...set(config, messenger.restart()), webhooks: hooks("two") });
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal((await read()).status, 503);
    finish.resolve();
    assert.deepEqual(JSON.parse((await first).text), { version: "one" });
    await reload;
    assert.deepEqual(JSON.parse((await read()).text), { version: "two" });
  } finally {
    finish.resolve();
    await host.close();
  }
});

test("reload waits for delivery and commit, then only the new schedule receives the next slot", OPTIONS, async () => {
  const due = 1_765_000_000_000;
  const clock = createManualClock(due);
  const delivered = deferred();
  const finish = deferred();
  const calls: string[] = [];
  let store!: SourceContext["store"];
  const generation = (label: string) => {
    const source = createSchedule({ entry: "schedule", clock, notifyThread: NOTIFY_THREAD, config: { tickMs: 3_600_000 } });
    const triggerApi: TriggerAPI = {
      name: source.name,
      async start(receive, context) {
        assert.equal(clock.pending(), 0);
        store = context.store;
        return source.start(async (trigger) => {
          await receive(trigger);
          calls.push(`${label} ${trigger.triggerId}`);
          delivered.resolve();
          await finish.promise;
        }, context);
      },
    };
    const facet = definePivotExtensionFacet({ name: "schedule", kind: "surface", triggerApi }, { entryId: "schedule" });
    return { source, messengers: ["schedule"], extensions: [{ name: "schedule", facet }] };
  };
  const first = generation("old");
  const second = generation("new");
  const main = scripted(() => say("done"));
  const host = await startPivotHost({ builtinExecutor, ...first, ...fauxModels(main), openStorage: async () => new MemoryStorage() });
  try {
    await commitScheduleState(store, (state) => ({ ...state, seq: 1, items: [{
      id: "s1", name: "slot", request: "check", zone: "UTC", brief: "check", target: { kind: "main" },
      state: "active", failures: 0, createdAt: due, updatedAt: due, nextDueMs: due,
      rule: { kind: "interval", everyMs: 600_000, anchorMs: due },
    }] }));
    const beforeCommit = await readScheduleState(store);
    const sweep = first.source.sweep();
    await withTimeout(delivered.promise, "first delivery");
    const reload = host.reloadExtensions(second);
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal(clock.pending(), 1);
    assert.equal((await readScheduleState(store)).items[0]!.nextDueMs, due);
    finish.resolve();
    await Promise.all([sweep, reload]);
    assert.equal((await readScheduleState(store)).items[0]!.lastDueMs, due);
    await second.source.sweep();
    assert.deepEqual(calls, [`old ${fireIdOf("s1", due)}`]);
    // Simulate loss of the source commit while the receipt in Core survives.
    await commitScheduleState(store, () => beforeCommit);
    await second.source.sweep();
    assert.deepEqual(calls, [`old ${fireIdOf("s1", due)}`, `new ${fireIdOf("s1", due)}`]);
    const last = generation("last");
    await host.reloadExtensions(last);
    assert.equal(main.calls.length, 1, "the replay did not reach Main a second time");
    clock.advance(600_000);
    await last.source.sweep();
    assert.equal(calls[2], `last ${fireIdOf("s1", due + 600_000)}`);
    await main.whenCalls(2);
  } finally {
    finish.resolve();
    await host.close();
  }
  assert.equal(clock.pending(), 0);
});

test("reloadExtensions refuses a change of shape with ReloadNeedsRestart and leaves the extensions as they were", OPTIONS, async () => {
  const { config, messenger, created } = setup();
  const host = await startPivotHost(config);
  try {
    await assert.rejects(host.reloadExtensions({ ...set(config, messenger.restart()), messengers: ["another"] }), ReloadNeedsRestart);
    await messenger.emit({ text: "please do the thing" });
    await withTimeout(created.promise, "a Ticket through the messenger that was never swapped");
  } finally {
    await host.close();
  }
});

test("reloadExtensions puts the previous extensions back when the new messenger fails to start", OPTIONS, async () => {
  const { config, messenger, created } = setup();
  const host = await startPivotHost(config);
  try {
    const broken = Object.assign(Object.create(messenger.restart()) as FakeMessenger, {
      start: async () => {
        throw new Error("cannot connect");
      },
    });
    await assert.rejects(host.reloadExtensions(set(config, broken)), /cannot connect/);
    await messenger.emit({ text: "please do the thing" });
    await withTimeout(created.promise, "a Ticket through the restored messenger");
  } finally {
    await host.close();
  }
});

test("a Watchdog startup failure rolls back the sources", OPTIONS, async () => {
  const { config, messenger, created } = setup();
  let starts = 0;
  const watchdogs: NonNullable<HostConfig["watchdogs"]> = [() => ({
    kind: "watchdog", name: "ok", async start() { starts++; },
  })];
  const host = await startPivotHost({ ...config, watchdogs, onWatchdogError() {} });
  try {
    await assert.rejects(host.reloadExtensions({ ...set(config, messenger.restart()), watchdogs: [() => ({
      kind: "watchdog", name: "broken", async start() { throw new Error("cannot start"); },
    })] }), /Watchdog startup failed/);
    assert.equal(starts, 2);
    await messenger.emit({ text: "please do the thing" });
    await withTimeout(created.promise, "restored messenger");
  } finally {
    await host.close();
  }
});

// #107: a generation with incomplete cleanup cannot be replaced in this process, even by a rollback.
test("reloadExtensions requests a restart when Watchdog cleanup prevents rollback", OPTIONS, async () => {
  const { config, messenger } = setup();
  const failure = new Error("watchdog could not stop");
  const errors: unknown[] = [];
  let healthyStarts = 0;
  let healthyStops = 0;
  const watchdogs: NonNullable<HostConfig["watchdogs"]> = [
    () => ({
      kind: "watchdog",
      name: "broken",
      start: async () => ({
        stop: async () => {
          throw failure;
        },
      }),
    }),
    () => ({
      kind: "watchdog",
      name: "healthy",
      start: async () => {
        healthyStarts++;
        return {
          stop: async () => {
            healthyStops++;
          },
        };
      },
    }),
  ];
  const host = await startPivotHost({ ...config, watchdogs, onWatchdogError: (error) => errors.push(error) });
  try {
    await assert.rejects(host.reloadExtensions({ ...set(config, messenger.restart()), watchdogs }), ReloadNeedsRestart);
    assert.equal(healthyStarts, 1, "no overlapping Watchdog generation starts");
    assert.equal(healthyStops, 1, "a failed peer does not prevent healthy cleanup");
    assert.deepEqual(errors, [failure]);
  } finally {
    await host.close().catch(() => undefined); // Shutdown reports the same incomplete cleanup.
  }
});

test("extensionModules: after bump a marked package and the files it imports load anew; other packages stay shared", OPTIONS, async () => {
  const root = join(dir, "extension");
  const shared = join(dir, "shared");
  await mkdir(join(root, "src"), { recursive: true });
  await mkdir(shared, { recursive: true });
  await writeFile(join(root, "package.json"), `{"type":"module"}\n`);
  await writeFile(join(shared, "package.json"), `{"type":"module"}\n`);
  await writeFile(join(shared, "counter.ts"), "export const loads = { count: 0 };\nloads.count++;\n");
  await writeFile(join(root, "src", "value.ts"), 'export const value: string = "v1";\n');
  const entry = join(root, "src", "index.ts");
  await writeFile(entry, `import { loads } from ${JSON.stringify(pathToFileURL(join(shared, "counter.ts")).href)};\nexport { value } from "./value.ts";\nexport const sharedLoads = loads;\n`);

  const modules = extensionModules((specifier) => specifier);
  const url = pathToFileURL(entry).href;
  modules.mark(url);
  const first = (await import(url)) as { value: string; sharedLoads: { count: number } };
  assert.equal(first.value, "v1");

  await writeFile(join(root, "src", "value.ts"), 'export const value: string = "v2";\n');
  modules.bump();
  const second = (await import(url)) as { value: string; sharedLoads: { count: number } };
  assert.equal(second.value, "v2", "the file the entry imports is loaded anew");
  assert.equal(first.value, "v1", "the old generation keeps its own values");
  assert.equal(second.sharedLoads, first.sharedLoads, "a module outside the package root is one shared copy");
  assert.equal(second.sharedLoads.count, 1);
  modules.rollback();
  assert.equal(await import(url), first);
  modules.bump();
  assert.notEqual(await import(url), second, "a rejected candidate is never reused");
  const dependencies = modules.dependencies(root);
  await writeFile(join(root, "package.json"), '{"type":"module","dependencies":{"shared":"2"}}');
  assert.notEqual(modules.dependencies(root), dependencies);
});
