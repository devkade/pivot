import assert from "node:assert/strict";
import { test } from "node:test";
import type { MessengerExtension, ExtensionHandle, WatchdogFactory, WatchdogExtension } from "@pivot/extension-api";
import { definePivotExtensionFacet, PivotExtensions } from "@pivot/extension-api/chord";
import { createFakeExecutor, createFakeMessenger, type FakeMessenger } from "@pivot/extension-api/testing";
import type { PivotEvent } from "../src/index.ts";
import { ctx, say, scripted, startPivot, withTimeout } from "./kit.ts";

const OPTIONS = { timeout: 30_000 };

// The same fake, with each start and stop recorded under `label`.
function tracked(fake: FakeMessenger, label: string, log: string[]): FakeMessenger {
  const start: MessengerExtension["start"] = async (receive, context) => {
    log.push(`${label} start`);
    const handle = (await fake.start(receive, context)) as ExtensionHandle;
    return {
      stop: async () => {
        log.push(`${label} stop`);
        await handle.stop();
      },
    };
  };
  return Object.assign(Object.create(fake) as FakeMessenger, { start });
}

function watchdog(label: string, log: string[]): WatchdogFactory {
  return (): WatchdogExtension => ({
    kind: "watchdog",
    name: label,
    start: async () => {
      log.push(`${label} start`);
      return { stop: async () => void log.push(`${label} stop`) };
    },
  });
}

test("restartSources: after a Chord reload the new messenger takes the posts and the new Watchdogs run; old ones are stopped first", OPTIONS, async () => {
  const log: string[] = [];
  const events: PivotEvent[] = [];
  const first = createFakeMessenger();
  const pivot = await startPivot({
    main: scripted(() => say("noted")),
    executor: createFakeExecutor(),
    messenger: tracked(first, "m1", log),
    watchdogs: [watchdog("w1", log)],
    onEvent: (event) => void events.push(event),
  });
  try {
    await withTimeout(
      (async () => {
        while (!log.includes("w1 start")) await new Promise((resolve) => setImmediate(resolve));
      })(),
      "the first Watchdog to start",
    );
    const second = tracked(first.restart(), "m2", log);
    const report = await pivot.chord.reload(
      [
        { name: "@pivot/core", facet: pivot.pivot.facet },
        { name: "@pivot/test-messenger", facet: definePivotExtensionFacet(second, { entryId: second.name }) },
      ],
      ctx,
    );
    assert.deepEqual(report.failed, []);
    // Chord composes a registry when it is read: the host reads the extension table before it restarts the sources.
    void (await pivot.chord.registry(PivotExtensions, ctx)).value;
    await pivot.running.restartSources({ watchdogs: [watchdog("w2", log)] });
    await withTimeout(
      (async () => {
        while (!log.includes("w2 start")) await new Promise((resolve) => setImmediate(resolve));
      })(),
      "the second Watchdog to start",
    );
    assert.deepEqual(log, ["m1 start", "w1 start", "w1 stop", "m1 stop", "m2 start", "w2 start"]);

    const trigger = await second.emit({ text: "hello after the reload" });
    assert.ok(
      events.some((event) => event.kind === "trigger-received" && event.triggerId === trigger.triggerId),
      "the post reached the core through the reloaded messenger",
    );
  } finally {
    await pivot.stop();
  }
  assert.ok(log.includes("m2 stop") && log.includes("w2 stop"), "close stops what the reload started");
  assert.equal(log.filter((line) => line === "m1 stop").length, 1, "the old messenger is stopped once");
});

test("restartSources without watchdogs restarts the ones it started with, and refuses after close", OPTIONS, async () => {
  const log: string[] = [];
  const pivot = await startPivot({ main: scripted(() => say("noted")), executor: createFakeExecutor(), messenger: tracked(createFakeMessenger(), "m", log), watchdogs: [watchdog("w", log)] });
  try {
    await pivot.running.restartSources();
    await withTimeout(
      (async () => {
        while (log.filter((line) => line === "w start").length < 2) await new Promise((resolve) => setImmediate(resolve));
      })(),
      "the Watchdog to start again",
    );
    assert.deepEqual(log, ["m start", "w start", "w stop", "m stop", "m start", "w start"]);
  } finally {
    await pivot.stop();
  }
  await assert.rejects(pivot.running.restartSources(), /closing/);
});
