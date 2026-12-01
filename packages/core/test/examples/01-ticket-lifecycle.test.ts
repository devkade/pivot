// Example 01: a Ticket from a person's message to Completed, through the core API only.
// It wires a Pivot the way the host does (the core's Chord facet, a messenger, an Executor), with fakes at the edges:
// a scripted model, an in-memory messenger and storage, and an external Executor that reports through `core.report`.
// Run it alone from the repository root:
//   node --test packages/core/test/examples/01-ticket-lifecycle.test.ts
// The unit suite (`npm run test:unit`, and CI) runs it with every other core test.
import assert from "node:assert/strict";
import { test } from "node:test";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createHost } from "@earendil-works/chord/next";
import { createModels } from "@earendil-works/pi-ai/models";
import { fauxAssistantMessage, fauxProvider, fauxText } from "@earendil-works/pi-ai/providers/faux";
import { registryReader } from "@earendil-works/pi-durable";
import { MemoryStorage } from "@earendil-works/pi-durable/storage/memory";
import { createPivotCore, type PivotEvent } from "@pivot/core";
import type { Assignment, ExecutorExtension } from "@pivot/extension-api";
import { DurableExtensions, definePivotExtensionFacet, PivotExtensions } from "@pivot/extension-api/chord";
import { createFakeExecutor, createFakeMessenger } from "@pivot/extension-api/testing";

test("example 01: a Ticket is created, reported Ready and ends Completed", { timeout: 30_000 }, async () => {
  const context = BACKGROUND_CONTEXT;

  // 1. The edges. The Main Session is a model; a faux provider answers every turn with a short text. The messenger
  //    and the Executor are the fakes extension authors test against.
  const models = createModels();
  const main = fauxProvider({ provider: "example", api: "example", models: [{ id: "main" }] });
  models.setProvider(main.provider);
  main.setResponses(Array.from({ length: 20 }, () => fauxAssistantMessage([fauxText("noted")])));
  const messenger = createFakeMessenger();
  // The Executor is external: the core hands it each Assignment through `start`, and it reports through the core API.
  // The wrapper tells the example when that hand-over happened, so it reports only after it, as a real one would.
  const fake = createFakeExecutor({ name: "example-executor" });
  const assigned = Promise.withResolvers<Assignment>();
  const executor: ExecutorExtension = {
    ...fake,
    async start(assignment, executorContext) {
      await fake.start(assignment, executorContext);
      assigned.resolve(assignment);
    },
  };

  // 2. The core. `onEvent` is the lifecycle stream the host logs; here it tells the example when the Ticket ended.
  const ended = Promise.withResolvers<PivotEvent>();
  const core = createPivotCore({
    models,
    mainModel: { provider: "example", modelId: "main" },
    executorModel: { provider: "example", modelId: "main" },
    executors: { example: { extension: executor.name } },
    defaultExecutor: "example",
    messengers: [messenger.name],
    outboxSweepMs: 0,
    onEvent: (event) => {
      if (event.kind === "ticket-finished") ended.resolve(event);
    },
  });

  // 3. Composition, as the host does it: load the facets into a Chord host, read the two registries, open on a storage.
  const host = createHost({ onError: (error) => console.error("chord host:", error) });
  const loaded = await host.load(
    [
      { name: "@pivot/core", facet: core.facet },
      { name: "example-messenger", facet: definePivotExtensionFacet(messenger, { entryId: messenger.name }) },
      { name: "example-executor", facet: definePivotExtensionFacet(executor, { entryId: executor.name }) },
    ],
    context,
  );
  assert.deepEqual(loaded.failed, [], "every facet loaded");
  await host.registry(PivotExtensions, context);
  const registry = registryReader(await host.registry(DurableExtensions, context), context);
  const running = await core.open({ storage: new MemoryStorage(), registry });
  const api = running.core;

  try {
    // 4. A person posts. The messenger hands the Trigger to `core.receive`, which records it and relays it to Main.
    const trigger = await messenger.emit({ text: "write the weekly summary", addressed: true });
    console.log("received:", trigger.source.entry, trigger.triggerId);

    // 5. Host code (or Main's create_ticket tool) starts a Ticket for that Trigger. The id is deterministic, so a
    //    repeat returns the same Ticket with `created: false`.
    const created = await api.createTicket({ source: trigger.source, triggerId: trigger.triggerId, brief: "Write the weekly summary" });
    const again = await api.createTicket({ source: trigger.source, triggerId: trigger.triggerId, brief: "Write the weekly summary" });
    console.log("created:", created.ticketId, created.created, "repeat:", again.created);
    assert.equal(created.created, true);
    assert.deepEqual(again, { ...created, created: false });

    // 6. The core hands the Executor its Assignment once the Ticket is committed. The Executor works and reports: an
    //    external one calls `core.report` itself; `ready` records the result and ends the period as Completed. The
    //    core does not judge the work.
    const assignment = await assigned.promise;
    console.log("assigned:", assignment.ticketId, "assignment", assignment.number);
    const report = await api.report({ ticketId: created.ticketId, state: "ready", text: "The summary is in summary.md", evidence: "wc -l summary.md printed 12" });
    console.log("report:", report);
    assert.equal(report.result, "accepted");

    // 7. Read the Ticket back once its period ended.
    console.log("finished:", await ended.promise);
    const view = await api.read({ kind: "ticket", ticketId: created.ticketId });
    console.log("stage:", view?.stage, "status:", view?.status);
    assert.equal(view?.stage, "completed");
    assert.equal((await api.read({ kind: "open-tickets" })).length, 0);
  } finally {
    await running.close();
    await host.close(context);
  }
});
