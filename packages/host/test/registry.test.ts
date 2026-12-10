import assert from "node:assert/strict";
import { test } from "node:test";
import { MemoryStorage } from "@earendil-works/pi-durable/storage/memory";
import { InMemoryTelemetryContext } from "@earendil-works/pi-telemetry";
import { entryId } from "@pivot/extension-api";
import { definePivotExtensionFacet } from "@pivot/extension-api/chord";
import { createFakeExecutor, createFakeMessenger, waitForValue, waitUntil } from "@pivot/extension-api/testing";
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
  assert.deepEqual(messenger.posts(messenger.openedThreads[0]!.threadKey), [], "creating the Ticket posted nothing: the core writes no start notice");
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
    await waitUntil(() => messenger.posts(messenger.channel).length > 0, "the answer in the channel");
    assert.deepEqual(messenger.posts(messenger.channel).map((post) => post.text), ["two"]);
  } finally {
    await host.close();
  }
});

// #449: exercise the real host-to-core handoff, including the omitted default.
for (const planApproval of [undefined, "on", "off"] as const) {
  test(`the host ${planApproval === "off" ? "starts a card-bearing Ticket with approval off" : `holds a card-bearing Ticket with approval ${planApproval ?? "omitted"}`}`, { timeout: 30_000 }, async () => {
    const { config, messenger, executor } = setup();
    const host = await startPivotHost({
      ...config,
      ...fauxModels(scripted(() => say("done"))),
      ...(planApproval === undefined ? {} : { planApproval }),
    });
    try {
      const running = host.current();
      assert.ok(running);
      const trigger = await messenger.emit({ text: "Write the note", addressed: false });
      const { ticketId } = await running.core.createTicket({
        source: { entry: entryId(messenger.name) },
        triggerId: trigger.triggerId,
        brief: "Write the note",
        card: {
          goal: "The note exists",
          deliverables: [{ path: "note.txt", kind: "file" }],
          criteria: [{ id: "C1", statement: "The note exists", kind: "artifact", check: { path: "note.txt" } }],
          stop: "The note exists",
        },
      });
      if (planApproval === "off") {
        await waitUntil(() => executor.started.length === 1, "the host to start the Assignment without approval");
        const view = await waitForValue(async () => {
          const seen = await running.core.read({ kind: "ticket", ticketId });
          return seen?.assignments === 1 ? seen : undefined;
        }, "the first Assignment");
        assert.equal(view.plan?.state, "approved");
      } else {
        const view = await running.core.read({ kind: "ticket", ticketId });
        assert.equal(view?.status, "approval");
        assert.equal(view?.plan?.state, "pending");
        assert.equal(view?.assignments, 0);
        assert.equal(executor.started.length, 0);
      }
    } finally {
      await host.close();
    }
  });
}
