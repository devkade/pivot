import assert from "node:assert/strict";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai/models";
import { fauxAssistantMessage, fauxProvider, fauxText, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { createRegistry, defineExtension, defineTool, Harness, type JsonObject } from "@earendil-works/pi-durable";
import { NodeExecutionEnv } from "@earendil-works/pi-durable/env/node";
import { MemoryStorage } from "@earendil-works/pi-durable/storage/memory";
import { createBashTool } from "@earendil-works/pi-durable/tools";
import { obj, opt, str } from "@earendil-works/pi-schema";
import { createFakeHostServices } from "@pivot/extension-api/testing";
import { CHECKS_TEXT, pivotExtension } from "../src/index.ts";

const ctx = BACKGROUND_CONTEXT;

type Step = { readonly tool: string; readonly args: JsonObject };

// allow-comment: a stand-in for the core's `report`, so the test sees exactly what the gate let through
function reportTool(reports: JsonObject[]) {
  return defineTool({
    name: "report",
    description: "report",
    parameters: obj({ state: str(), text: str(), evidence: opt(str()) }),
    async execute(args) {
      reports.push(args as JsonObject);
      return { output: [{ type: "text" as const, text: "report accepted" }] };
    },
  });
}

// allow-comment: plays the steps as the model's tool calls, one per turn, and returns every tool result the model saw
async function play(steps: readonly Step[], setup?: (work: string) => Promise<void>) {
  const work = await mkdtemp(join(tmpdir(), "pivot-checks-"));
  await setup?.(work);
  const models = createModels();
  const faux = fauxProvider({});
  models.setProvider(faux.provider);
  let seen: { text: string; isError: boolean }[] = [];
  faux.setResponses([
    ...steps.map((step) => () => fauxAssistantMessage([fauxToolCall(step.tool, step.args)], { stopReason: "toolUse" })),
    (context: unknown) => {
      const messages = (context as { messages: { role: string; content: { type: string; text?: string }[]; isError?: boolean }[] }).messages;
      seen = messages.filter((m) => m.role === "toolResult").map((m) => ({ text: m.content.map((p) => p.text ?? "").join("\n"), isError: m.isError === true }));
      return fauxAssistantMessage([fauxText("done")]);
    },
  ]);
  const reports: JsonObject[] = [];
  const checks = pivotExtension.create({}, createFakeHostServices({ entryId: "checks" })).agent!.durable;
  const tools = defineExtension({ name: "test.tools", tools: [createBashTool(), reportTool(reports) as never] });
  const extensions = [tools, checks];
  const registry = createRegistry();
  for (const extension of extensions) registry.install(extension);
  const harness = await Harness.open(new MemoryStorage(), { models, registry, env: (target) => new NodeExecutionEnv({ cwd: target.cwd ?? work }) }, ctx);
  try {
    const root = await harness.root(ctx, { agent: { model: { provider: "faux", modelId: "faux-1" }, extensions, cwd: work } });
    harness.resume();
    await (await root.submit({ type: "input", content: "do it" }, ctx)).wait(ctx);
    return { seen, reports, work };
  } finally {
    await harness.close(ctx);
  }
}

const withCheckFile = async (work: string) => writeFile(join(work, "check.sh"), "test -f done.txt\n");
const register: Step = { tool: "check", args: { file: "check.sh", command: "sh check.sh" } };
const fix: Step = { tool: "bash", args: { command: "touch done.txt" } };
const ready: Step = { tool: "report", args: { state: "ready", text: "done", evidence: "ran it" } };

test("a ready report with no registered check is refused and nothing is reported", async () => {
  const { seen, reports } = await play([ready]);
  assert.equal(seen[0]?.isError, true);
  assert.match(seen[0]!.text, /no check is registered/);
  assert.deepEqual(reports, []);
});

test("a check that already passes is refused, so it cannot prove the change", async () => {
  const { seen } = await play([register], async (work) => {
    await withCheckFile(work);
    await writeFile(join(work, "done.txt"), "");
  });
  assert.equal(seen[0]?.isError, true);
  assert.match(seen[0]!.text, /passes already/);
});

test("a check whose file does not exist is refused", async () => {
  const { seen } = await play([register]);
  assert.match(seen[0]!.text, /does not exist/);
});

test("a check that fails before the change and passes after it lets ready through, with the gate's line in the evidence", async () => {
  const { seen, reports } = await play([register, ready, fix, ready], withCheckFile);
  assert.match(seen[0]!.text, /check c1 registered/);
  assert.equal(seen[1]?.isError, true, "ready before the fix is refused");
  assert.match(seen[1]!.text, /no registered check passes yet/);
  assert.equal(reports.length, 1);
  assert.equal(reports[0]!.evidence, "ran it\n[check gate] passed: c1 `sh check.sh`");
});

test("changing a check's file after registering it is recorded in the report, not refused", async () => {
  const rewrite: Step = { tool: "bash", args: { command: "echo true > check.sh" } };
  const { reports } = await play([register, rewrite, ready], withCheckFile);
  assert.equal(reports.length, 1);
  assert.match(String(reports[0]!.evidence), /check file changed after registration: c1 \(check\.sh\)/);
});

test("with one check per reading, one passing reading is enough and the report names both", async () => {
  const second: Step = { tool: "check", args: { file: "check2.sh", command: "sh check2.sh", interpretation: "strict reading" } };
  const { reports } = await play([register, second, fix, ready], async (work) => {
    await withCheckFile(work);
    await writeFile(join(work, "check2.sh"), "test -f strict.txt\n");
  });
  assert.equal(reports.length, 1);
  assert.match(String(reports[0]!.evidence), /passed: c1 `sh check\.sh`/);
  assert.match(String(reports[0]!.evidence), /failed: c2 \(strict reading\) `sh check2\.sh`/);
});

test("other report states pass the gate untouched", async () => {
  const { reports } = await play([{ tool: "report", args: { state: "blocked", text: "no check can be written" } }]);
  assert.deepEqual(reports, [{ state: "blocked", text: "no check can be written" }]);
});

test("the Executor is told about the gate in its prompt", () => {
  assert.match(CHECKS_TEXT, /register it with `check`/);
});
