import assert from "node:assert/strict";
import { mkdtemp, writeFile } from "node:fs/promises";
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

test("a parent session cannot approve its own work with `verdict`", async () => {
  const dir = await mkdtemp(join(tmpdir(), "exploit2-"));
  const ctx = BACKGROUND_CONTEXT;
  const models = createModels();
  const faux = fauxProvider({});
  models.setProvider(faux.provider);
  const seen: string[] = [];
  // The parent tries to judge itself, then to claim.
  faux.setResponses([
    () => fauxAssistantMessage([fauxToolCall("verdict", { verdict: "pass" })], { stopReason: "toolUse" }),
    () => fauxAssistantMessage([fauxToolCall("report", { state: "ready", text: "claimed" })], { stopReason: "toolUse" }),
    (c) => { for (const m of c.messages) if (m.role === "toolResult") for (const p of m.content) if (p.type === "text") seen.push(p.text); return fauxAssistantMessage([fauxText("ok")]); },
  ]);
  await writeFile(join(dir, "reviewer.md"), "---\nname: reviewer\ndescription: J.\ntools: [read, verdict]\nmaxTurns: 5\n---\nJudge.\n");
  const apis = pivotExtension.create({ subagentsDir: dir, gate: true, rounds: 3 }, createFakeHostServices({ entryId: "subagent", agentDir: dir }));
  const ext = apis.agent!.durable;
  const report = defineTool({ name: "report", description: "r", parameters: obj({ state: oneOf(["ready","blocked","progress"] as const), text: str() }), async execute(a) { return { output: [{ type: "text", text: `ACCEPTED ${a.state}` }] }; } });
  const coreish = defineExtension({ name: "pivot.core.executor", tools: [report] });
  const registry = createRegistry();
  registry.install(coreish); registry.install(ext);
  const harness = await Harness.open(new MemoryStorage(), { models, registry, env: (t) => new NodeExecutionEnv({ cwd: t.cwd ?? dir }) }, ctx);
  try {
    const root = await harness.root(ctx, { agent: { model: { provider: "faux", modelId: "faux-1" }, extensions: [coreish, ext], cwd: dir } });
    harness.resume();
    await (await root.submit({ type: "input", content: "go" }, ctx)).wait(ctx);
    const all = seen.join("\n");
    assert.match(all, /Only a reviewer session may deliver a verdict/, "the parent's own verdict is refused");
    assert.match(all, /no review has judged this work yet/, "and the claim is still refused");
    assert.doesNotMatch(all, /ACCEPTED ready/, "the parent never gets its claim through");
  } finally { await harness.close(ctx); }
});
