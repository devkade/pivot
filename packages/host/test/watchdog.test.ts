import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import type { Storage } from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { definePivotExtensionFacet } from "@pivot/extension-api/chord";
import type { ExtensionHandle, WatchdogFactory, WatchdogExtension } from "@pivot/extension-api";
import { createFakeExecutor, createFakeMessenger } from "@pivot/extension-api/testing";
import { startPivotHost } from "../src/assemble.ts";
import { fauxModels, say, scripted, withTimeout } from "./kit.ts";

const dir = await mkdtemp(join(tmpdir(), "pivot-watchdog-"));
after(() => rm(dir, { recursive: true, force: true }));

function extension(name: string, begin: () => Promise<ExtensionHandle | void>): WatchdogExtension {
  return { kind: "watchdog", name, start: () => begin() };
}

function failingOnce(inner: Storage, shouldFail: (batches: unknown) => boolean): Storage {
  return new Proxy(inner, {
    get(target, key) {
      if (key === "commit") {
        return async (...args: Parameters<Storage["commit"]>) => {
          if (shouldFail(args[0])) throw Object.assign(new Error("disk I/O error (injected)"), { code: "SQLITE_IOERR" });
          return target.commit(...args);
        };
      }
      const value = Reflect.get(target, key, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

test("H5: reopening the host stops the old Watchdog and starts a new one", { timeout: 60_000 }, async () => {
  const path = join(dir, "pivot.sqlite");
  const main = scripted(() => say("noted"));
  const messenger = createFakeMessenger();
  const executor = createFakeExecutor();
  let armed = false;
  const events: string[] = [];
  const waiters = new Map<string, () => void>();
  const note = (event: string) => {
    events.push(event);
    waiters.get(event)?.();
  };
  const seen = (event: string) =>
    new Promise<void>((resolve) => {
      if (events.includes(event)) resolve();
      else waiters.set(event, resolve);
    });
  let instances = 0;
  const watchdog: WatchdogFactory = () => {
    const id = ++instances;
    return extension(`watchdog-${id}`, async () => {
      note(`start:${id}`);
      return { stop: async () => note(`stop:${id}`) };
    });
  };
  const watchdogErrors: unknown[] = [];
  const host = await startPivotHost({
    openStorage: async () =>
      failingOnce(await openNodeSqliteStorage(path), (batches) => armed && JSON.stringify(batches).includes("second message")),
    ...fauxModels(main),
    extensions: [
      { name: "@pivot/test-messenger", facet: definePivotExtensionFacet(messenger, { entryId: messenger.name }) },
      { name: "@pivot/test-executor", facet: definePivotExtensionFacet(executor, { entryId: executor.name }) },
    ],
    executors: { test: { extension: executor.name } },
    defaultExecutor: "test",
    messengers: [messenger.name],
    watchdogs: [watchdog],
    onWatchdogError: (error) => watchdogErrors.push(error),
    loop: { sleep: async () => {} },
  });
  try {
    await withTimeout(seen("start:1"), "the first Watchdog to start");
    armed = true;
    await messenger.emit({ text: "second message" });
    await withTimeout(seen("stop:1"), "the first Watchdog to stop");
    armed = false;
    await withTimeout(seen("start:2"), "the second Watchdog to start");
    assert.equal(instances, 2);
    assert.deepEqual([...events].sort(), ["start:1", "start:2", "stop:1"]);
    assert.deepEqual(watchdogErrors, []);
  } finally {
    await host.close();
  }
  await host.done;
});
