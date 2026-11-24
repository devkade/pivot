import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createRegistry, Harness, defineExtension, defineTool } from "@earendil-works/pi-durable";
import { NodeExecutionEnv } from "@earendil-works/pi-durable/env/node";
import { obj, oneOf, str } from "@earendil-works/pi-schema";
import { MemoryStorage } from "@earendil-works/pi-durable/storage/memory";
import { createModels } from "@earendil-works/pi-ai/models";
import { fauxAssistantMessage, fauxProvider, fauxText, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { createFakeHostServices } from "@pivot/extension-api/testing";
import { pivotExtension } from "../src/index.ts";
import { writeGraph } from "@pivot/extension-api";

async function run(plan: "none" | "uncovered"): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "dag-gate-"));
  const ctx = BACKGROUND_CONTEXT;
  const models = createModels();
  const faux = fauxProvider({});
  models.setProvider(faux.provider);
  const seen: string[] = [];
  faux.setResponses([
    () => fauxAssistantMessage([fauxToolCall("report", { state: "ready", text: "claimed" })], { stopReason: "toolUse" }),
    (context) => {
      for (const message of context.messages) {
        if (message.role !== "toolResult") continue;
        for (const part of message.content) if (part.type === "text") seen.push(part.text);
      }
      return fauxAssistantMessage([fauxText("ok")]);
    },
  ]);
  if (plan === "uncovered") {
    await writeGraph(dir, {
      items: [{ id: "1", text: "a" }, { id: "2", text: "b" }],
      nodes: [{ id: "schema", serves: ["1"], scenario: "s", passCondition: "p", expectedEvidence: "e" }],
      changes: [],
    });
  }
  const apis = pivotExtension.create({}, createFakeHostServices({ entryId: "dag", agentDir: dir }));
  const extension = apis.agent!.durable;
  const report = defineTool({
    name: "report",
    description: "the core's report",
    parameters: obj({ state: oneOf(["ready", "blocked", "progress"] as const), text: str() }),
    async execute(args) {
      return { output: [{ type: "text" as const, text: `accepted ${args.state}` }] };
    },
  });
  const coreExecutor = defineExtension({ name: "pivot.core.executor", tools: [report] });
  const registry = createRegistry();
  registry.install(coreExecutor);
  registry.install(extension);
  const harness = await Harness.open(new MemoryStorage(), { models, registry, env: (target) => new NodeExecutionEnv({ cwd: target.cwd ?? dir }) }, ctx);
  try {
    const root = await harness.root(ctx, { agent: { model: { provider: "faux", modelId: "faux-1" }, extensions: [coreExecutor, extension], cwd: dir } });
    harness.resume();
    await (await root.submit({ type: "input", content: "go" }, ctx)).wait(ctx);
    return seen.join("\n");
  } finally {
    await harness.close(ctx);
  }
}

test("a ready with no graph passes through report unchanged", async () => {
  assert.equal(await run("none"), "accepted ready");
});

test("a ready with a graph that leaves an item without a node passes through report unchanged", async () => {
  assert.equal(await run("uncovered"), "accepted ready");
});
