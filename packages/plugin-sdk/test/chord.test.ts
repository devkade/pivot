import { test } from "node:test";
import assert from "node:assert/strict";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createHost, defineFacet, keyedEntries } from "@earendil-works/chord/next";
import { createRegistry, defineExtension } from "@earendil-works/pi-durable";
import type { ExecutorPlugin } from "../src/index.ts";
import { DurableExtensions, definePivotPluginFacet, PivotPlugins } from "../src/chord.ts";

const executor: ExecutorPlugin = {
  kind: "executor",
  name: "demo-executor",
  description: "A test executor.",
  start: async () => {},
  deliver: async () => {},
  stop: async () => {},
};

const coreFacet = defineFacet((host) => {
  host.serve(PivotPlugins, {
    compose: (table, c) =>
      new Map(keyedEntries(table, (v) => v, c.report).entries().map(([k, item]) => [k, { plugin: item.plugin, value: item.value }])),
  });
  host.serve(DurableExtensions, {
    compose: (table) => {
      const registry = createRegistry();
      for (const entry of table) registry.install(entry.value);
      return registry.snapshot();
    },
  });
});

test("a plugin facet registers its plugin by name and its Durable extension through the shared tokens", async () => {
  const errors: unknown[] = [];
  const host = createHost({ onError: (e) => void errors.push(e) });
  const extension = defineExtension({ name: "demo-tools" });
  const report = await host.load(
    [
      { name: "@pivot/core", facet: coreFacet },
      { name: "@pivot/demo", facet: definePivotPluginFacet(executor, { durable: extension }) },
    ],
    BACKGROUND_CONTEXT,
  );
  assert.deepEqual(report.failed, []);
  const plugins = await host.registry(PivotPlugins, BACKGROUND_CONTEXT);
  assert.equal(plugins.value.get("demo-executor")?.value, executor);
  const durable = await host.registry(DurableExtensions, BACKGROUND_CONTEXT);
  assert.deepEqual(durable.value.installed().map((e) => e.name), ["demo-tools"]);
  assert.deepEqual(errors, []);
  await host.close(BACKGROUND_CONTEXT);
});

test("a plugin facet without a Durable extension contributes only to the plugin table", async () => {
  const host = createHost({ onError: () => {} });
  await host.load(
    [
      { name: "@pivot/core", facet: coreFacet },
      { name: "@pivot/demo", facet: definePivotPluginFacet(executor) },
    ],
    BACKGROUND_CONTEXT,
  );
  const durable = await host.registry(DurableExtensions, BACKGROUND_CONTEXT);
  assert.deepEqual(durable.value.installed(), []);
  await host.close(BACKGROUND_CONTEXT);
});
