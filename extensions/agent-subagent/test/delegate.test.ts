import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createRegistry, Harness } from "@earendil-works/pi-durable";
import { NodeExecutionEnv } from "@earendil-works/pi-durable/env/node";
import { MemoryStorage } from "@earendil-works/pi-durable/storage/memory";
import { createModels } from "@earendil-works/pi-ai/models";
import { fauxAssistantMessage, fauxProvider, fauxText, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import type { Progress } from "@pivot/extension-api";
import { createFakeHostServices } from "@pivot/extension-api/testing";
import { delegateParameters, delegateTool, describeSubagents } from "../src/delegate.ts";
import { pivotExtension } from "../src/index.ts";
import { subagentFromText } from "../src/subagents.ts";
import { answerText } from "../src/transcript.ts";

const REVIEWER = subagentFromText(
  "---\nname: reviewer\ndescription: Judges a claim.\ntools: [read, bash]\nmaxTurns: 5\n---\nYou judge a claim.\n",
  "reviewer",
  "/x/reviewer.md",
).subagent!;
const SCOUT = subagentFromText("---\nname: scout\ndescription: Finds one answer.\ntools: [read]\nmaxTurns: 3\n---\nScout it.\n", "scout", "/x/scout.md").subagent!;
const LOADED = { subagents: [REVIEWER, SCOUT], warnings: [] };

test("describeSubagents lists every subagent, and says so plainly when there are none", () => {
  const described = describeSubagents(LOADED);
  assert.match(described, /- reviewer: Judges a claim\./);
  assert.match(described, /- scout: Finds one answer\./);
  assert.match(describeSubagents({ subagents: [], warnings: [] }), /No subagents are configured/);
});

test("an unknown role is refused and the available roles are named, so a typo cannot become a builder", async () => {
  const tool = delegateTool({ subagents: () => LOADED, removeExtensions: [] });
  const execute = tool.execute as unknown as (args: unknown, api: never, ctx: unknown) => Promise<{ isError?: boolean; output: readonly { text?: string }[] }>;
  const result = await execute({ subagent: "reviewr", task: "x" }, null as never, null);
  assert.equal(result.isError, true);
  assert.match(result.output[0]!.text ?? "", /Unknown subagent "reviewr"\. The subagents are: reviewer, scout\./);
});

test("with no roles configured, delegate says there is nothing to run rather than failing obscurely", async () => {
  const tool = delegateTool({ subagents: () => ({ subagents: [], warnings: [] }), removeExtensions: [] });
  const execute = tool.execute as unknown as (args: unknown, api: never, ctx: unknown) => Promise<{ isError?: boolean; output: readonly { text?: string }[] }>;
  const result = await execute({ subagent: "anything", task: "x" }, null as never, null);
  assert.equal(result.isError, true);
  assert.match(result.output[0]!.text ?? "", /No subagents are configured/);
});

test("the tool declares itself replay-safe, which is what lets a rerun find the same child", () => {
  const tool = delegateTool({ subagents: () => LOADED, removeExtensions: [] });
  assert.equal(tool.replay, "safe");
  assert.deepEqual(Object.keys(delegateParameters.properties ?? {}).sort(), ["node", "subagent", "task"]);
});

test("the entry offers delegate and review, and verdict, which is deferred so no Executor model is offered it, and always tells the session to review before ready", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pivot-subagent-"));
  const apis = pivotExtension.create({ subagentsDir: join(dir, "agents") }, createFakeHostServices({ entryId: "subagent", agentDir: dir }));
  assert.equal(apis.agent?.scope, "executor");
  assert.deepEqual((apis.agent?.durable.tools ?? []).map((tool) => tool.name), ["delegate", "review", "verdict"]);
  assert.deepEqual((apis.agent?.durable.wraps ?? []).map((wrap) => ("tool" in wrap ? wrap.tool : "")), ["report", "bash", "write", "edit", "codemode", "delegate", "review"]);
  const section = (apis.agent?.durable.sections ?? [])[0]!;
  const rendered = String(await section.render({ agent: { tools: [{ name: "delegate" }] } } as never, {} as never));
  assert.match(rendered, /call `review`/);
});

test("the section names each role once the directory has one", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pivot-subagent-roles-"));
  await writeFile(join(dir, "scout.md"), "---\nname: scout\ndescription: Finds one answer.\ntools: [read]\n---\nScout.\n");
  await writeFile(join(dir, "judge.md"), "---\nname: judge\ndescription: Judges.\ntools: [read, verdict]\n---\nJudge.\n");
  const apis = pivotExtension.create({ subagentsDir: dir }, createFakeHostServices({ entryId: "subagent", agentDir: dir }));
  const section = (apis.agent?.durable.sections ?? [])[0]!;
  const rendered = String(await section.render({ agent: { tools: [{ name: "delegate" }] } } as never, {} as never));
  assert.match(rendered, /- scout: Finds one answer\./);
  assert.doesNotMatch(rendered, /- judge:/, "a judging subagent is not offered for delegation");
});

// A real Harness, because the claim under test is the harness's: a child created and configured from a role gets exactly
// the role's tools, and cannot call the tool that ends its parent's Ticket.
test("delegate runs a role child with exactly the role's tools, and the child cannot report", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pivot-delegate-"));
  const ctx = BACKGROUND_CONTEXT;
  const models = createModels();
  const faux = fauxProvider({});
  models.setProvider(faux.provider);
  const childSaw: string[] = [];
  faux.setResponses([
    () => fauxAssistantMessage([fauxToolCall("delegate", { subagent: "scout", task: "find the answer" })], { stopReason: "toolUse" }),
    // The child's first turn: try to end the parent's Ticket. It must not have that tool.
    () => fauxAssistantMessage([fauxToolCall("report", { state: "ready", text: "done" })], { stopReason: "toolUse" }),
    (context) => {
      for (const message of context.messages) {
        if (message.role !== "toolResult") continue;
        for (const part of message.content) if (part.type === "text") childSaw.push(part.text);
      }
      return fauxAssistantMessage([fauxText("child answer")]);
    },
    () => fauxAssistantMessage([fauxText("parent answer")]),
  ]);
  await writeFile(join(dir, "scout.md"), "---\nname: scout\ndescription: Finds one answer.\ntools: [read]\nmaxTurns: 4\n---\nScout it.\n");
  const apis = pivotExtension.create({ subagentsDir: dir }, createFakeHostServices({ entryId: "subagent", agentDir: dir }));
  const extension = apis.agent!.durable;
  const registry = createRegistry();
  registry.install(extension);
  const harness = await Harness.open(new MemoryStorage(), { models, registry, env: (target) => new NodeExecutionEnv({ cwd: target.cwd ?? dir }) }, ctx);
  try {
    const root = await harness.root(ctx, { agent: { model: { provider: "faux", modelId: "faux-1" }, extensions: [extension], cwd: dir } });
    harness.resume();
    await (await root.submit({ type: "input", content: "delegate it" }, ctx)).wait(ctx);
    assert.ok(
      childSaw.some((text) => /Tool report is not available/.test(text)),
      `the child must not be able to report; it saw: ${JSON.stringify(childSaw)}`,
    );
    const conversations = await harness.commit((tx) => tx.scanConversations({ order: "ascending" }, 10), ctx);
    const owned = conversations.items.filter((record) => record.owner !== undefined);
    assert.equal(owned.length, 1, "exactly one child conversation exists, owned by the delegate call");
    assert.notEqual(owned[0]!.id, root.id);
  } finally {
    await harness.close(ctx);
  }
});

// The claim the design rests on, verified through the same query the tool makes: a child is found by the task id that
// owns it, so a `replay: "safe"` rerun reuses it rather than spawning a second. The investigator confirmed the harness
// persists and indexes `owner_task_id` on every storage backend and that a rerun keeps the same task id
// (`types.d.ts:742-747`, `session/transaction.js:130-148`, `storage/sqlite/migrations.js:20-25`, `scheduler.js:210-241`).
test("a child is found by the task id that owns it, which is what makes a rerun reuse it", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pivot-delegate-reuse-"));
  const ctx = BACKGROUND_CONTEXT;
  const models = createModels();
  const faux = fauxProvider({});
  models.setProvider(faux.provider);
  faux.setResponses([
    () => fauxAssistantMessage([fauxToolCall("delegate", { subagent: "scout", task: "find" })], { stopReason: "toolUse" }),
    () => fauxAssistantMessage([fauxText("child answer")]),
    () => fauxAssistantMessage([fauxText("parent answer")]),
  ]);
  await writeFile(join(dir, "scout.md"), "---\nname: scout\ndescription: Finds one answer.\ntools: [read]\nmaxTurns: 4\n---\nScout it.\n");
  const apis = pivotExtension.create({ subagentsDir: dir }, createFakeHostServices({ entryId: "subagent", agentDir: dir }));
  const extension = apis.agent!.durable;
  const registry = createRegistry();
  registry.install(extension);
  const harness = await Harness.open(new MemoryStorage(), { models, registry, env: (target) => new NodeExecutionEnv({ cwd: target.cwd ?? dir }) }, ctx);
  try {
    const root = await harness.root(ctx, { agent: { model: { provider: "faux", modelId: "faux-1" }, extensions: [extension], cwd: dir } });
    harness.resume();
    await (await root.submit({ type: "input", content: "delegate it" }, ctx)).wait(ctx);
    const found = await harness.commit(async (tx) => {
      const owned = (await tx.scanConversations({ order: "ascending" }, 10)).items.find((record) => record.owner !== undefined);
      if (owned === undefined) return { owned: 0, byOwner: 0, sameChild: false };
      // Exactly the query the tool makes before creating a child.
      const byOwner = await tx.scanConversations({ ownerTaskId: owned.owner!.taskId }, 1);
      return { owned: 1, byOwner: byOwner.items.length, sameChild: byOwner.items[0]?.id === owned.id };
    }, ctx);
    assert.equal(found.owned, 1, "the call made exactly one child conversation");
    assert.equal(found.byOwner, 1, "the query the tool makes on a rerun finds it");
    assert.equal(found.sameChild, true, "and it is the same conversation, so no second child is created");
  } finally {
    await harness.close(ctx);
  }
});

test("the tool description the model receives names the roles the directory has at create time, and the section agrees", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pivot-describe-"));
  await writeFile(join(dir, "builder.md"), "---\nname: builder\ndescription: Builds one piece.\ntools: [read]\n---\nBuild.\n");
  const apis = pivotExtension.create({ subagentsDir: dir }, createFakeHostServices({ entryId: "subagent", agentDir: dir }));
  const tool = (apis.agent?.durable.tools ?? []).find((entry) => entry.name === "delegate")!;
  assert.match(tool.description, /- builder: Builds one piece\./);
  assert.doesNotMatch(tool.description, /No subagents are configured/);
  const section = (apis.agent?.durable.sections ?? [])[0]!;
  const rendered = String(await section.render({ agent: { tools: [{ name: "delegate" }] } } as never, {} as never));
  assert.match(rendered, /- builder: Builds one piece\./);
});

// Shape read from a live run: the settled submission is { status: "done", answer: <entry id> }, and the answer is a
// `pi.assistant` entry in the child's conversation holding a thinking part and a text part.
test("answerText reads the answer entry the settled submission points at, skipping thinking", () => {
  const entry = (id: number, kind: string, content: unknown[]) => ({ id, conversationId: 69, kind, model: [{ role: "assistant", content }] }) as never;
  const entries = [
    entry(190, "pi.assistant", [{ type: "text", text: "earlier turn" }]),
    entry(197, "pi.assistant", [
      { type: "thinking", thinking: "plan the report" },
      { type: "text", text: "All checks pass." },
    ]),
  ];
  assert.equal(answerText(entries, 197 as never), "All checks pass.");
  assert.equal(answerText(entries, undefined), "All checks pass.", "without an answer id the last assistant entry answers");
  assert.equal(answerText([entry(5, "pi.assistant", [{ type: "thinking", thinking: "only thoughts" }])], 5 as never), "", "a child with no text says nothing");
});

test("delegate returns the child's final assistant text", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pivot-delegate-text-"));
  const ctx = BACKGROUND_CONTEXT;
  const models = createModels();
  const faux = fauxProvider({});
  models.setProvider(faux.provider);
  faux.setResponses([
    () => fauxAssistantMessage([fauxToolCall("delegate", { subagent: "scout", task: "find" })], { stopReason: "toolUse" }),
    () => fauxAssistantMessage([fauxText("child answer")]),
    () => fauxAssistantMessage([fauxText("parent answer")]),
  ]);
  await writeFile(join(dir, "scout.md"), "---\nname: scout\ndescription: Finds one answer.\ntools: [read]\nmaxTurns: 4\n---\nScout it.\n");
  const apis = pivotExtension.create({ subagentsDir: dir }, createFakeHostServices({ entryId: "subagent", agentDir: dir }));
  const extension = apis.agent!.durable;
  const registry = createRegistry();
  registry.install(extension);
  const harness = await Harness.open(new MemoryStorage(), { models, registry, env: (target) => new NodeExecutionEnv({ cwd: target.cwd ?? dir }) }, ctx);
  try {
    const root = await harness.root(ctx, { agent: { model: { provider: "faux", modelId: "faux-1" }, extensions: [extension], cwd: dir } });
    harness.resume();
    await (await root.submit({ type: "input", content: "delegate it" }, ctx)).wait(ctx);
    const page = await harness.commit((tx) => tx.scanEntries({ conversationId: root.id, order: "ascending" }, 50), ctx);
    const results = page.items.filter((entry) => entry.kind === "pi.tool-result").flatMap((entry) => entry.model ?? []);
    const text = JSON.stringify(results);
    assert.match(text, /child answer/);
    assert.doesNotMatch(text, /finished without an answer/);
  } finally {
    await harness.close(ctx);
  }
});

type Responses = Parameters<ReturnType<typeof fauxProvider>["setResponses"]>[0];

async function delegated(options: { graph?: unknown; node?: string; responses: (dir: string) => Responses; before?: (dir: string) => Promise<void> }) {
  const dir = await mkdtemp(join(tmpdir(), "pivot-delegate-node-"));
  const roles = await mkdtemp(join(tmpdir(), "pivot-delegate-roles-"));
  await writeFile(join(roles, "scout.md"), "---\nname: scout\ndescription: Finds one answer.\ntools: [read]\nmaxTurns: 4\n---\nScout it.\n");
  if (options.graph !== undefined) {
    await mkdir(join(dir, ".pivot"), { recursive: true });
    await writeFile(join(dir, ".pivot", "graph.json"), JSON.stringify(options.graph));
  }
  await options.before?.(dir);
  const ctx = BACKGROUND_CONTEXT;
  const models = createModels();
  const faux = fauxProvider({});
  models.setProvider(faux.provider);
  faux.setResponses(options.responses(dir));
  const apis = pivotExtension.create({ subagentsDir: roles }, createFakeHostServices({ entryId: "subagent", agentDir: roles }));
  const extension = apis.agent!.durable;
  const registry = createRegistry();
  registry.install(extension);
  const harness = await Harness.open(new MemoryStorage(), { models, registry, env: (target) => new NodeExecutionEnv({ cwd: target.cwd ?? dir }) }, ctx);
  try {
    const root = await harness.root(ctx, { agent: { model: { provider: "faux", modelId: "faux-1" }, extensions: [extension], cwd: dir } });
    harness.resume();
    await (await root.submit({ type: "input", content: "delegate it" }, ctx)).wait(ctx);
    const page = await harness.commit((tx) => tx.scanEntries({ conversationId: root.id, order: "ascending" }, 50), ctx);
    const results = page.items.filter((entry) => entry.kind === "pi.tool-result").flatMap((entry) => entry.model ?? []);
    const progress = await readFile(join(dir, ".pivot", "progress.json"), "utf8").then((text) => JSON.parse(text) as Progress, (): Progress => ({}));
    return { dir, progress, text: JSON.stringify(results) };
  } finally {
    await harness.close(ctx);
  }
}

const GRAPH = {
  items: [{ id: "1", text: "do it" }],
  nodes: [
    { id: "cs", serves: ["1"], scenario: "s", passCondition: "p", expectedEvidence: "e", dependsOn: [], writes: ["tools/csvsum.py"] },
    { id: "ui", serves: ["1"], scenario: "s", passCondition: "p", expectedEvidence: "e", dependsOn: [], writes: ["ui/"] },
  ],
  changes: [],
};
const delegateCall = (args: Record<string, string>) => () => fauxAssistantMessage([fauxToolCall("delegate", args)], { stopReason: "toolUse" });

test("delegate with a node records it in_progress while the child runs and claimed with the child's answer after", async () => {
  let during: string | undefined;
  const run = await delegated({
    graph: GRAPH,
    responses: (dir) => [
      delegateCall({ subagent: "scout", task: "go", node: "cs" }),
      () => {
        during = readFileSync(join(dir, ".pivot", "progress.json"), "utf8");
        return fauxAssistantMessage([fauxText("child answer")]);
      },
      () => fauxAssistantMessage([fauxText("parent answer")]),
    ],
  });
  assert.deepEqual(JSON.parse(during ?? "{}"), { cs: { status: "in_progress", note: "delegated to scout" } });
  assert.deepEqual(run.progress, { cs: { status: "claimed", note: "child answer" } });
});

test("the claimed note is the first 300 characters of the child's answer", async () => {
  const run = await delegated({
    graph: GRAPH,
    responses: () => [delegateCall({ subagent: "scout", task: "go", node: "cs" }), () => fauxAssistantMessage([fauxText("x".repeat(500))]), () => fauxAssistantMessage([fauxText("done")])],
  });
  assert.equal(run.progress.cs?.note, "x".repeat(300));
});

test("a child that errors at the provider leaves its node failed with the reason", async () => {
  const run = await delegated({
    graph: GRAPH,
    responses: () => [
      delegateCall({ subagent: "scout", task: "go", node: "cs" }),
      () => fauxAssistantMessage([], { stopReason: "error", errorMessage: "provider down" }),
      () => fauxAssistantMessage([fauxText("done")]),
    ],
  });
  assert.equal(run.progress.cs?.status, "failed");
  assert.ok((run.progress.cs?.note ?? "") !== "");
});

test("an unknown node is refused with the ids, and nothing runs or is written", async () => {
  const run = await delegated({
    graph: GRAPH,
    responses: () => [delegateCall({ subagent: "scout", task: "go", node: "csv" }), () => fauxAssistantMessage([fauxText("done")])],
  });
  assert.match(run.text, /There is no node \\"csv\\"\. The nodes are: cs, ui\./);
  assert.deepEqual(run.progress, {});
});

test("a node with no graph is refused so a typo stays visible", async () => {
  const run = await delegated({
    responses: () => [delegateCall({ subagent: "scout", task: "go", node: "cs" }), () => fauxAssistantMessage([fauxText("done")])],
  });
  assert.match(run.text, /has no readable graph/);
  assert.deepEqual(run.progress, {});
});

test("delegate without a node touches no progress file", async () => {
  const run = await delegated({
    graph: GRAPH,
    responses: () => [delegateCall({ subagent: "scout", task: "go" }), () => fauxAssistantMessage([fauxText("child answer")]), () => fauxAssistantMessage([fauxText("done")])],
  });
  assert.deepEqual(run.progress, {});
});
