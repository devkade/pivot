import assert from "node:assert/strict";
import { test } from "node:test";
import { createHost } from "@earendil-works/chord/next";
import { createModels } from "@earendil-works/pi-ai/models";
import { fauxProvider } from "@earendil-works/pi-ai/providers/faux";
import { registryReader } from "@earendil-works/pi-durable";
import { MemoryStorage } from "@earendil-works/pi-durable/storage/memory";
import type { ExtensionHandle, TriggerAPI } from "@pivot/extension-api";
import { definePivotExtensionFacet, DurableExtensions, PivotExtensions } from "@pivot/extension-api/chord";
import { createFakeExecutor, createFakeMessenger, type FakeMessenger } from "@pivot/extension-api/testing";
import { createPivotCore } from "../src/index.ts";
import type { PivotProbe, RunningPivot } from "../src/index.ts";
import { ctx, observedTelemetry, say, scripted, type ObservedTelemetry } from "./kit.ts";

const OPTIONS = { timeout: 30_000 };

const repeat = <T>(item: T, count = 200): T[] => Array.from({ length: count }, () => item);

function tracked(fake: FakeMessenger, label: string, log: string[]): FakeMessenger {
  const start: TriggerAPI["start"] = async (receive, context) => {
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

function refusing(fake: FakeMessenger): FakeMessenger {
  const start: TriggerAPI["start"] = async () => {
    throw new Error("the messenger cannot connect");
  };
  return Object.assign(Object.create(fake) as FakeMessenger, { start });
}

interface World {
  readonly core: ReturnType<typeof createPivotCore>;
  readonly probes: readonly PivotProbe[];
  open(): Promise<RunningPivot>;
  close(): Promise<void>;
}

// kit.ts's startPivot loads one messenger and owns `onOpen`; these tests need two messengers and the hook, so this is
// the same wiring with both.
async function assemble(config: {
  readonly messengers: readonly FakeMessenger[];
  readonly telemetry?: ObservedTelemetry;
  readonly outboxSweepMs?: number;
  readonly onOpen?: () => void;
}): Promise<World> {
  const models = createModels();
  const faux = fauxProvider({ provider: "faux-main", api: "faux-main", models: [{ id: "main-1" }] });
  models.setProvider(faux.provider);
  faux.setResponses(repeat(scripted(() => say("noted")).factory));
  const probes: PivotProbe[] = [];
  const executor = createFakeExecutor();
  const core = createPivotCore({
    models,
    mainModel: { provider: "faux-main", modelId: "main-1" },
    executorModel: { provider: "faux-main", modelId: "main-1" },
    executors: { test: { extension: executor.name } },
    defaultExecutor: "test",
    messengers: config.messengers.map((messenger) => messenger.name),
    ...(config.telemetry ? { telemetry: config.telemetry } : {}),
    outboxSweepMs: config.outboxSweepMs ?? 0,
    testHooks: {
      onOpen: (probe) => {
        probes.push(probe);
        config.onOpen?.();
      },
    },
  });
  const host = createHost({ onError: () => {} });
  const report = await host.load(
    [
      { name: "@pivot/core", facet: core.facet },
      { name: "@pivot/test-executor", facet: definePivotExtensionFacet(executor, { entryId: executor.name }) },
      ...config.messengers.map((messenger) => ({
        name: `@pivot/test-${messenger.name}`,
        facet: definePivotExtensionFacet(messenger as never, { entryId: messenger.name }),
      })),
    ],
    ctx,
  );
  if (report.failed.length > 0) throw new Error(`facets failed to load: ${JSON.stringify(report.failed)}`);
  await host.registry(PivotExtensions, ctx);
  const registry = registryReader(await host.registry(DurableExtensions, ctx), ctx);
  const storage = new MemoryStorage();
  return { core, probes, open: () => core.open({ storage, registry }), close: () => host.close(ctx) };
}

test("a messenger that cannot start rolls the open back: the handles it took stop and no sweeper is left running", OPTIONS, async () => {
  const log: string[] = [];
  const telemetry = observedTelemetry();
  const world = await assemble({
    messengers: [tracked(createFakeMessenger({ name: "first-messenger" }), "m1", log), refusing(createFakeMessenger({ name: "second-messenger" }))],
    telemetry,
    outboxSweepMs: 5,
  });
  try {
    await assert.rejects(world.open(), /cannot connect/);
    assert.deepEqual(log, ["m1 start", "m1 stop"]);
    await new Promise((resolve) => setTimeout(resolve, 60));
    assert.equal(telemetry.endedCount("pivot.recovery.outbox"), 0, "no outbox sweep ran after the failed open");
  } finally {
    await world.close();
  }
});

test("the running core is in place before Durable resumes, so no tool call can reach runtimeOf() first", OPTIONS, async () => {
  const suffix = "\n\nthe layer a reconfigure applied during open";
  const during: Promise<void>[] = [];
  // `onOpen` is the last point of `open` before `harness.resume()`, and `reconfigure` reads the running core
  // synchronously: the suffix reaches the Main Session only when that core is already in place here.
  const world: World = await assemble({
    messengers: [createFakeMessenger()],
    onOpen: () => void during.push(world.core.reconfigure({ mainPromptSuffix: suffix })),
  });
  const running = await world.open();
  try {
    await Promise.all(during);
    assert.equal(during.length, 1);
    assert.ok((await world.probes[0]!.mainPrompt())?.endsWith(suffix), "the open runtime was reachable before Durable resumed");
  } finally {
    await running.close();
    await world.close();
  }
});
