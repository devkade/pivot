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
import { shellEnv } from "../src/builtin-env.ts";
import { builtinExecutorExtension } from "../src/builtin-executor.ts";

const SECRET = "planted-secret-value-7f3a";

test("shellEnv keeps only the allowlist plus extraEnv and forces HOME", () => {
  const env = shellEnv(
    { PATH: "/bin", HOME: "/Users/me", LANG: "C", TMPDIR: "/t", PIVOT_TEST_SECRET: SECRET, EXTRA: "x", OTHER: "y" },
    { agentHome: "/agent", extraEnv: ["EXTRA", "MISSING"] },
  );
  assert.deepEqual(env, { PATH: "/bin", HOME: "/agent", LANG: "C", TMPDIR: "/t", EXTRA: "x" });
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
  const extension = builtinExecutorExtension({ workRoot: work, agentHome: work });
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
    assert.ok(!output.includes("PIVOT_TEST_SECRET"), "planted key absent");
    assert.ok(!output.includes(SECRET), "planted value absent");
  } finally {
    delete process.env.PIVOT_TEST_SECRET;
    await harness.close(ctx);
  }
});
