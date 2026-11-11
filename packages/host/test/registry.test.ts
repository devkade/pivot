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
    // The Ticket note reaches Main after the createTicket commit, the thread and the ack.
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
      { name: "@pivot/test-messenger", facet: definePivotExtensionFacet(messenger) },
      { name: "@pivot/test-executor", facet: definePivotExtensionFacet(executor) },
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
  assert.equal(messenger.posts(messenger.openedThreads[0]!.threadKey).length, 1, "one ack");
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

test("the host hands replyGuard to the core: a text answer to an addressed message is nudged, then sent", { timeout: 30_000 }, async () => {
  const nudged = deferred();
  const main = scripted((last) => {
    if (last.text.startsWith("[no reply sent for trigger ")) {
      nudged.resolve();
      return say("still two");
    }
    return parseTrigger(last.text) ? say("two") : say("");
  });
  const { config, messenger } = setup();
  const host = await startPivotHost({ ...config, ...fauxModels(main), replyGuard: true });
  try {
    await messenger.emit({ text: "how many?" });
    await withTimeout(nudged.promise, "the nudge to reach Main");
    assert.match(main.calls[0]!.text, /\(call the reply tool; text you write here is not delivered\)/, "the card carries the guard's line");
    for (let i = 0; i < 100 && messenger.posts(messenger.channel).length === 0; i++) await new Promise((resolve) => setTimeout(resolve, 20));
    assert.deepEqual(messenger.posts(messenger.channel).map((post) => post.text), ["still two"]);
  } finally {
    await host.close();
  }
});
