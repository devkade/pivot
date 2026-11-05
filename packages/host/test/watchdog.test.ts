import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import type { Storage } from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import type { RunningPivot } from "@pivot/core";
import { definePivotPluginFacet } from "@pivot/plugin-sdk/chord";
import { threadKey, type PluginHandle, type WatchdogPlugin } from "@pivot/plugin-sdk";
import { createFakeExecutor, createFakeMessenger } from "@pivot/plugin-sdk/testing";
import { startPivotHost } from "../src/assemble.ts";
import { attachWatchdogs, readOnlySourceContext, watchdogReaderOf, type WatchdogFactory } from "../src/watchdog.ts";
import { deferred, fauxModels, say, scripted, withTimeout } from "./kit.ts";

const dir = await mkdtemp(join(tmpdir(), "pivot-watchdog-"));
after(() => rm(dir, { recursive: true, force: true }));

function fakeRunning(closed: Promise<Awaited<RunningPivot["closed"]>>): RunningPivot {
  return { core: undefined as never, closed, close: async () => {} };
}

function plugin(name: string, begin: () => Promise<PluginHandle | void>): WatchdogPlugin {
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

test("H1: attach starts one Watchdog per open and stops it when that session closes", async () => {
  const closed = deferred<Awaited<RunningPivot["closed"]>>();
  const started = deferred();
  const stopped = deferred();
  let factoryCalls = 0;
  const factory: WatchdogFactory = () => {
    factoryCalls++;
    return plugin("fake-watchdog", async () => {
      started.resolve();
      return { stop: async () => stopped.resolve() };
    });
  };
  attachWatchdogs(fakeRunning(closed.promise), [factory], (error) => assert.fail(String(error)));
  await withTimeout(started.promise, "the Watchdog to start");
  assert.equal(factoryCalls, 1);
  closed.resolve({ kind: "closed" });
  await withTimeout(stopped.promise, "the Watchdog to stop");
});

test("H2: the reader makes only the four read queries", async () => {
  const kinds: string[] = [];
  const core = {
    read: async (query: { kind: string }) => {
      kinds.push(query.kind);
      return query.kind === "open-tickets" || query.kind === "health" ? [] : undefined;
    },
  };
  const reader = watchdogReaderOf(core as never);
  assert.deepEqual(Object.keys(reader).sort(), ["health", "openTickets", "receipt", "thread"]);
  await reader.health();
  await reader.openTickets();
  assert.equal(await reader.thread("discord:c1"), undefined);
  assert.equal(await reader.receipt("m1"), undefined);
  assert.deepEqual(kinds, ["health", "open-tickets", "thread", "receipt"]);
});

test("H3: the read-only context rejects every report and never lists or keeps cursors", async () => {
  const context = readOnlySourceContext();
  await assert.rejects(context.core.report(undefined as never), /no authority to report/);
  const source = { plugin: "discord", instance: "main" };
  assert.deepEqual(await context.cursors.list(source), []);
  await context.cursors.seed(source, threadKey("discord:c1"), "");
  assert.deepEqual(await context.cursors.list(source), []);
});

test("H4: a throw, a rejected start, and a rejected stop each reach onError while the other factories still run", async () => {
  const errors: unknown[] = [];
  const twoErrors = deferred();
  const threeErrors = deferred();
  const onError = (error: unknown) => {
    errors.push(error);
    if (errors.length === 2) twoErrors.resolve();
    if (errors.length === 3) threeErrors.resolve();
  };
  const goodStarted = deferred();
  const closed = deferred<Awaited<RunningPivot["closed"]>>();
  const throwing: WatchdogFactory = () => {
    throw new Error("factory threw");
  };
  const startRejects: WatchdogFactory = () =>
    plugin("start-rejects", async () => {
      throw new Error("start rejected");
    });
  const good: WatchdogFactory = () =>
    plugin("good", async () => {
      goodStarted.resolve();
      return { stop: async () => {} };
    });
  const stopRejects: WatchdogFactory = () =>
    plugin("stop-rejects", async () => ({
      stop: async () => {
        throw new Error("stop rejected");
      },
    }));

  attachWatchdogs(fakeRunning(closed.promise), [throwing, startRejects, good, stopRejects], onError);
  await withTimeout(twoErrors.promise, "the throw and the rejected start");
  await withTimeout(goodStarted.promise, "the later factory to start");
  closed.resolve({ kind: "closed" });
  await withTimeout(threeErrors.promise, "the rejected stop");
  assert.deepEqual(
    errors.map((error) => (error instanceof Error ? error.message : String(error))),
    ["factory threw", "start rejected", "stop rejected"],
  );
});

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
    return plugin(`watchdog-${id}`, async () => {
      note(`start:${id}`);
      return { stop: async () => note(`stop:${id}`) };
    });
  };
  const watchdogErrors: unknown[] = [];
  const host = await startPivotHost({
    openStorage: async () =>
      failingOnce(await openNodeSqliteStorage(path), (batches) => armed && JSON.stringify(batches).includes("second message")),
    ...fauxModels(main),
    plugins: [
      { name: "@pivot/test-messenger", facet: definePivotPluginFacet(messenger) },
      { name: "@pivot/test-executor", facet: definePivotPluginFacet(executor) },
    ],
    executors: { test: { plugin: executor.name } },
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
