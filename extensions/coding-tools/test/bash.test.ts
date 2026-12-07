import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createRegistry, Harness } from "@earendil-works/pi-durable";
import { NodeExecutionEnv } from "@earendil-works/pi-durable/env/node";
import { MemoryStorage } from "@earendil-works/pi-durable/storage/memory";
import { createModels } from "@earendil-works/pi-ai/models";
import { fauxAssistantMessage, fauxProvider, fauxText, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { createFakeHostServices } from "@pivot/extension-api/testing";
import { pivotExtension, shellEnv } from "../src/index.ts";

function bashExtension(options: { readonly agentHome: string; readonly extraEnv?: readonly string[] }) {
  const apis = pivotExtension.create(
    { tool: "bash", scope: "executor", ...(options.extraEnv === undefined ? {} : { extraEnv: [...options.extraEnv] }) },
    createFakeHostServices({ agentHome: options.agentHome }),
  );
  return apis.agent!.durable;
}

const SECRET = "planted-secret-value-7f3a";

test("shellEnv keeps only the allowlist plus extraEnv and forces HOME", () => {
  const env = shellEnv(
    {
      PATH: "/bin",
      HOME: "/Users/me",
      LANG: "C",
      TMPDIR: "/t",
      PIVOT_TEST_SECRET: SECRET,
      EXTRA: "x",
      OTHER: "y",
      PIVOT_CHECK_LOCK_PORT: "4999",
      PIVOT_TEST_CONCURRENCY: "2",
      PIVOT_CHECK_LOCK: "off",
    },
    { agentHome: "/agent", extraEnv: ["EXTRA", "MISSING"] },
  );
  // The host's own test settings pass so a Ticket's check queues on the same slot; the mode that would skip it does not.
  assert.deepEqual(env, {
    PATH: "/bin",
    HOME: "/agent",
    LANG: "C",
    TMPDIR: "/t",
    EXTRA: "x",
    PIVOT_CHECK_LOCK_PORT: "4999",
    PIVOT_TEST_CONCURRENCY: "2",
    PIVOT_AGENT_SESSION: "1",
  });
});

test("a faux session's bash call runs env without the planted secret", async () => {
  const work = await mkdtemp(join(tmpdir(), "pivot-l3-"));
  process.env.PIVOT_TEST_SECRET = SECRET;
  const ctx = BACKGROUND_CONTEXT;
  const toolOutputs: string[] = [];
  const models = createModels();
  const faux = fauxProvider({});
  models.setProvider(faux.provider);
  faux.setResponses([
    () => fauxAssistantMessage([fauxToolCall("bash", { command: "env" })], { stopReason: "toolUse" }),
    (context) => {
      for (const message of context.messages) {
        if (message.role !== "toolResult") continue;
        for (const part of message.content) if (part.type === "text") toolOutputs.push(part.text);
      }
      return fauxAssistantMessage([fauxText("done")]);
    },
  ]);
  const extension = bashExtension({ agentHome: work });
  const registry = createRegistry();
  registry.install(extension);
  const harness = await Harness.open(
    new MemoryStorage(),
    { models, registry, env: (target) => new NodeExecutionEnv({ cwd: target.cwd ?? work }) },
    ctx,
  );
  try {
    const root = await harness.root(ctx, { agent: { model: { provider: "faux", modelId: "faux-1" }, extensions: [extension], cwd: work } });
    harness.resume();
    await (await root.submit({ type: "input", content: "run env" }, ctx)).wait(ctx);
    const output = toolOutputs.join("\n");
    assert.match(output, /PATH=/, "env ran and printed the allowlist");
    assert.match(output, new RegExp(`HOME=${work}`));
    assert.match(output, /^PIVOT_AGENT_SESSION=1$/m);
    assert.ok(!output.includes("PIVOT_TEST_SECRET"), "planted key absent");
    assert.ok(!output.includes(SECRET), "planted value absent");
  } finally {
    delete process.env.PIVOT_TEST_SECRET;
    await harness.close(ctx);
  }
});

test("the package is one tool named after it, on the Executor's bundle", () => {
  const apis = pivotExtension.create({ tool: "bash" }, createFakeHostServices({ agentHome: "/agent/home" }));
  assert.equal(apis.agent?.scope, "both");
  assert.equal(apis.agent?.durable.name, "pivot.tool.bash");
  assert.deepEqual((apis.agent?.durable.tools ?? []).map((tool) => tool.name), ["bash"]);
});
