import assert from "node:assert/strict";
import { test } from "node:test";
import { MemoryStorage } from "@earendil-works/pi-durable/storage/memory";
import { InMemoryTelemetryContext } from "@earendil-works/pi-telemetry";
import { definePivotExtensionFacet } from "@pivot/extension-api/chord";
import { createFakeExecutor, createFakeMessenger } from "@pivot/extension-api/testing";
import { startPivotHost } from "../src/assemble.ts";
import { call, deferred, fauxModels, parseTrigger, say, scripted, withTimeout } from "./kit.ts";

function setup(telemetry?: InMemoryTelemetryContext) {
  const ticketCreated = deferred();
  const main = scripted((last) => {
    const trigger = parseTrigger(last.text);
    if (trigger) return call("create_ticket", { triggerRef: trigger.ref, brief: "do the thing" });
    // The Ticket note reaches Main after the createTicket commit and the thread; nothing was posted in it.
    if (last.text.startsWith("[ticket ")) ticketCreated.resolve();
    return say("done");
  });
  const messenger = createFakeMessenger();
  const executor = createFakeExecutor();
  const storage = new MemoryStorage();
  const config = {
    ...fauxModels(main),
    openStorage: async () => storage,
    ...(telemetry ? { telemetry } : {}),
    extensions: [
      { name: "@pivot/test-messenger", facet: definePivotExtensionFacet(messenger, { entryId: messenger.name }) },
      { name: "@pivot/test-executor", facet: definePivotExtensionFacet(executor, { entryId: executor.name }) },
    ],
    executors: { test: { extension: executor.name } },
    defaultExecutor: "test",
    messengers: [messenger.name],
  };
  return { config, messenger, executor, ticketCreated };
}

test("the Chord host wires the extensions: one Trigger becomes a Ticket, then shutdown stops everything", { timeout: 30_000 }, async () => {
  const { config, messenger, executor, ticketCreated } = setup();
  const host = await startPivotHost(config);
  const running = host.current();
  assert.ok(running, "Pivot is open after start");

  await messenger.emit({ text: "please do the thing" });
  await withTimeout(ticketCreated.promise, "create_ticket to return");
  const open = await running.core.read({ kind: "open-tickets" });
  assert.equal(open.length, 1, "one open Ticket");
  assert.equal(messenger.openedThreads.length, 1, "one thread opened");
  assert.deepEqual(messenger.posts(messenger.openedThreads[0]!.threadKey), [], "creating the Ticket posted nothing: this Main answers with text only");
  // The start follows create_ticket asynchronously, so wait for it instead of asserting the moment the tool returns.
  await withTimeout(
    (async () => {
      while (executor.started.length === 0) await new Promise((done) => setTimeout(done, 5));
    })(),
    "the executor to receive the Assignment",
  );
  assert.equal(executor.started.length, 1, "the executor got the Assignment");

  await host.close();
  await host.done;
  assert.deepEqual(await running.closed, { kind: "closed" });
  await assert.rejects(running.core.read({ kind: "open-tickets" }), (error: Error & { code?: string }) => error.code === "unavailable");
  const late = await messenger.emit({ text: "after shutdown" });
  assert.ok(messenger.unacknowledged.some((t) => t.triggerId === late.triggerId), "a stopped messenger delivers nothing");
});

test("one telemetry context is shared by the core and the Harness", { timeout: 30_000 }, async () => {
  const telemetry = new InMemoryTelemetryContext();
  const { config, messenger, ticketCreated } = setup(telemetry);
  const host = await startPivotHost(config);
  try {
    await messenger.emit({ text: "please do the thing" });
    await withTimeout(ticketCreated.promise, "create_ticket to return");
  } finally {
    await host.close();
  }
  const names = new Set(telemetry.getSpans().map((span) => span.name));
  assert.ok(names.has("pivot.receive"), "core spans recorded");
  assert.ok([...names].some((name) => !name.startsWith("pivot.")), `Harness spans recorded in the same context: ${[...names].join(", ")}`);
});

test("a Main run's text does not reach the person through the host; only its own reply call posts", { timeout: 30_000 }, async () => {
  const { config, messenger } = setup();
  const main = scripted((last) => {
    const trigger = parseTrigger(last.text);
    return trigger ? call("reply", { threadKey: messenger.channel, text: "two" }) : say("");
  });
  const host = await startPivotHost({ ...config, ...fauxModels(main) });
  try {
    await messenger.emit({ text: "how many?" });
    for (let i = 0; i < 100 && messenger.posts(messenger.channel).length === 0; i++) await new Promise((resolve) => setTimeout(resolve, 20));
    assert.deepEqual(messenger.posts(messenger.channel).map((post) => post.text), ["two"]);
  } finally {
    await host.close();
  }
});
