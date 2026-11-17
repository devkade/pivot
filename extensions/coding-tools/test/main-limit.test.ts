// Main's shell limit (`.scratch/main-never-blocks/issues/03`): a command Main runs holds it for at most
// `mainCommandSeconds`, a longer explicit timeout is refused, and an Executor's command is not limited.
import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createRegistry, defineExtension, Harness } from "@earendil-works/pi-durable";
import { NodeExecutionEnv } from "@earendil-works/pi-durable/env/node";
import { MemoryStorage } from "@earendil-works/pi-durable/storage/memory";
import { createModels } from "@earendil-works/pi-ai/models";
import { fauxAssistantMessage, fauxProvider, fauxText, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { CORE_EXTENSION_NAMES } from "@pivot/extension-api";
import { createFakeHostServices } from "@pivot/extension-api/testing";
import { MAIN_COMMAND_SECONDS, pivotExtension } from "../src/index.ts";

const ctx = BACKGROUND_CONTEXT;

function bashExtension(settings: { readonly mainCommandSeconds?: number }, agentHome: string) {
  return pivotExtension.create({ tool: "bash", ...settings }, createFakeHostServices({ agentHome })).agent!.durable;
}

// Runs one bash call in a conversation that selects the core's extension of `role` (none: outside Pivot) and returns
// the tool result's text, its error flag and how long the run took.
async function runBash(options: {
  readonly role: "main" | "executor" | undefined;
  readonly args: { readonly command: string; readonly timeout?: number };
  readonly mainCommandSeconds?: number;
}) {
  const work = await mkdtemp(join(tmpdir(), "pivot-main-limit-"));
  const models = createModels();
  const faux = fauxProvider({});
  models.setProvider(faux.provider);
  let result: { text: string; isError: boolean } | undefined;
  faux.setResponses([
    () => fauxAssistantMessage([fauxToolCall("bash", options.args)], { stopReason: "toolUse" }),
    (context) => {
      for (const message of context.messages) {
        if (message.role !== "toolResult") continue;
        result = {
          text: message.content.map((part) => (part.type === "text" ? part.text : "")).join("\n"),
          isError: message.isError,
        };
      }
      return fauxAssistantMessage([fauxText("done")]);
    },
  ]);
  const bash = bashExtension(options.mainCommandSeconds === undefined ? {} : { mainCommandSeconds: options.mainCommandSeconds }, work);
  const core = options.role === undefined ? [] : [defineExtension({ name: CORE_EXTENSION_NAMES[options.role] })];
  const registry = createRegistry();
  for (const extension of [...core, bash]) registry.install(extension);
  const harness = await Harness.open(new MemoryStorage(), { models, registry, env: (target) => new NodeExecutionEnv({ cwd: target.cwd ?? work }) }, ctx);
  try {
    const root = await harness.root(ctx, { agent: { model: { provider: "faux", modelId: "faux-1" }, extensions: [...core, bash], cwd: work } });
    harness.resume();
    const started = Date.now();
    await (await root.submit({ type: "input", content: "run it" }, ctx)).wait(ctx);
    assert.ok(result, "the model saw a tool result");
    return { ...result, ms: Date.now() - started };
  } finally {
    await harness.close(ctx);
  }
}

test("the default limit is 30 seconds and names itself in the schema", () => {
  assert.equal(MAIN_COMMAND_SECONDS, 30);
  const schema = pivotExtension.settingsSchema as { properties: Record<string, { description?: string }> };
  assert.match(schema.properties.mainCommandSeconds?.description ?? "", /Default 30\./);
  const apis = pivotExtension.create({ tool: "bash" }, createFakeHostServices({ agentHome: "/agent" }));
  assert.equal(apis.agent?.scope, "both", "one entry still serves both roles");
});

test("in Main, a command past the limit is stopped and the result says why", async () => {
  const { text, isError, ms } = await runBash({ role: "main", args: { command: "echo started; sleep 10" }, mainCommandSeconds: 1 });
  assert.ok(ms < 5000, `stopped after ${ms} ms, not 10 s`);
  assert.equal(isError, true);
  assert.match(text, /started/, "the output before the stop is kept");
  assert.match(text, /Main's commands stop after 1 s/);
  assert.match(text, /create_ticket/);
});

test("in Main, an explicit timeout above the limit is refused without running", async () => {
  const { text, isError } = await runBash({ role: "main", args: { command: "echo ran", timeout: 60 }, mainCommandSeconds: 1 });
  assert.equal(isError, true);
  assert.match(text, /^Refused: Main's commands stop after 1 s/);
  assert.doesNotMatch(text, /ran/);
});

test("in Main, a command within the limit runs as before", async () => {
  const { text, isError } = await runBash({ role: "main", args: { command: "echo fine" }, mainCommandSeconds: 5 });
  assert.equal(isError, false);
  assert.match(text, /fine/);
});

test("an Executor's command is not limited", async () => {
  const { text, isError, ms } = await runBash({ role: "executor", args: { command: "sleep 2; echo executor-done" }, mainCommandSeconds: 1 });
  assert.equal(isError, false);
  assert.match(text, /executor-done/);
  assert.ok(ms >= 2000);
});

test("a conversation outside Pivot is not limited", async () => {
  const { isError } = await runBash({ role: undefined, args: { command: "sleep 2" }, mainCommandSeconds: 1 });
  assert.equal(isError, false);
});

test("mainCommandSeconds 0 leaves the tool exactly as before", async () => {
  const off = bashExtension({ mainCommandSeconds: 0 }, "/agent");
  const tool = off.tools![0]!;
  const { createBashTool } = await import("@earendil-works/pi-durable/tools");
  const plain = createBashTool();
  assert.equal(tool.name, plain.name);
  assert.equal(tool.description, plain.description);
  assert.deepEqual(tool.parameters, plain.parameters);
  const { isError } = await runBash({ role: "main", args: { command: "sleep 2" }, mainCommandSeconds: 0 });
  assert.equal(isError, false, "Main is not limited when the setting is 0");
});
