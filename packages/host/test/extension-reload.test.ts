import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { pathToFileURL } from "node:url";
import { MemoryStorage } from "@earendil-works/pi-durable/storage/memory";
import { definePivotExtensionFacet } from "@pivot/extension-api/chord";
import { createFakeExecutor, createFakeMessenger, type FakeMessenger } from "@pivot/extension-api/testing";
import { ReloadNeedsRestart, startPivotHost, type HostConfig } from "../src/assemble.ts";
import { extensionModules } from "../src/extension-modules.ts";
import { call, deferred, fauxModels, parseTrigger, say, scripted, withTimeout } from "./kit.ts";

const OPTIONS = { timeout: 30_000 };
const dir = await mkdtemp(join(tmpdir(), "pivot-extension-reload-"));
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
});
