import assert from "node:assert/strict";
import { test } from "node:test";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai/models";
import { fauxAssistantMessage, fauxProvider, fauxText, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { createRegistry, Harness } from "@earendil-works/pi-durable";
import { NodeExecutionEnv } from "@earendil-works/pi-durable/env/node";
import { MemoryStorage } from "@earendil-works/pi-durable/storage/memory";
import { entryId, type ExtensionHandle } from "@pivot/extension-api";
import { createMemoryCursors, createMemoryStore } from "@pivot/extension-api/testing";
import { createDiscordMessenger, type DiscordMessenger } from "../src/index.ts";
import { CHANNEL_ID, createFakeTransport, testConfig } from "./fake-transport.ts";

async function readHistory(messenger: DiscordMessenger, args: Parameters<typeof fauxToolCall>[1]) {
  const models = createModels();
  const faux = fauxProvider({});
  models.setProvider(faux.provider);
  let result: { text: string; isError: boolean } | undefined;
  faux.setResponses([
    () => fauxAssistantMessage([fauxToolCall("discord_read_history_test", args)], { stopReason: "toolUse" }),
    (context) => {
      for (const message of context.messages) {
        if (message.role !== "toolResult") continue;
        result = { text: message.content.filter((part) => part.type === "text").map((part) => part.text).join("\n"), isError: message.isError === true };
      }
      return fauxAssistantMessage([fauxText("read")]);
    },
  ]);
  const registry = createRegistry();
  registry.install(messenger.agent.durable);
  const ctx = BACKGROUND_CONTEXT;
  const harness = await Harness.open(new MemoryStorage(), { models, registry, env: () => new NodeExecutionEnv({ cwd: process.cwd() }) }, ctx);
  try {
    const root = await harness.root(ctx, { agent: { model: { provider: "faux", modelId: "faux-1" }, extensions: [messenger.agent.durable] } });
    harness.resume();
    await (await root.submit({ type: "input", content: "Read the prior discussion before the handoff." }, ctx)).wait(ctx);
    assert.ok(result, "the model received the history tool's result");
    return result;
  } finally {
    await harness.close(ctx);
  }
}

test("Main reads unmentioned discussion in order and pages backward without posting", async (t) => {
  const transport = createFakeTransport();
  const messenger = createDiscordMessenger(testConfig({ requireMention: true }), transport);
  const first = await transport.post(CHANNEL_ID, { content: "User: add a history tool", author: { id: "user", name: "User" } });
  const second = await transport.post(CHANNEL_ID, { content: "Dev: reuse the REST transport", author: { id: "dev", name: "Dev" }, reference: { messageId: first.id } });
  const handoff = await transport.post(CHANNEL_ID, { content: "Pivot, take this on", mentions: ["bot-1"] });
  const cursors = createMemoryCursors();
  const handle = await messenger.start(async () => {}, { core: { report: async () => {} }, cursors, store: createMemoryStore() }) as ExtensionHandle;
  t.after(() => handle.stop());
  const source = { entry: entryId("test") };
  const before = await cursors.list(source);
  const latest = await readHistory(messenger, { channelId: CHANNEL_ID, limit: 2 });
  assert.equal(latest.isError, false);
  assert.deepEqual(JSON.parse(latest.text), { channelId: CHANNEL_ID, messages: [second, handoff], nextBefore: second.id });
  const earlier = await readHistory(messenger, { channelId: CHANNEL_ID, limit: 2, before: second.id });
  assert.equal(earlier.isError, false);
  assert.deepEqual(JSON.parse(earlier.text), { channelId: CHANNEL_ID, messages: [first] });
  assert.deepEqual(transport.sends, []);
  assert.deepEqual(transport.reactions, []);
  assert.deepEqual(transport.threadCreates, []);
  assert.deepEqual(await cursors.list(source), before);
});

test("history defaults to the latest 50 messages and reads child threads and extra channels", async () => {
  const transport = createFakeTransport();
  transport.addChannel("200", CHANNEL_ID);
  transport.addChannel("300");
  const messenger = createDiscordMessenger(testConfig({ extraChannelIds: ["300"] }), transport);
  const messages = [];
  for (let i = 0; i < 51; i++) messages.push(await transport.post(CHANNEL_ID, { content: `discussion ${i}` }));
  const latest = await readHistory(messenger, { channelId: CHANNEL_ID });
  assert.equal(latest.isError, false);
  assert.deepEqual(JSON.parse(latest.text), { channelId: CHANNEL_ID, messages: messages.slice(1), nextBefore: messages[1]!.id });
  const child = await transport.post("200", { content: "thread discussion" });
  const threaded = await readHistory(messenger, { channelId: "200" });
  assert.equal(threaded.isError, false);
  assert.deepEqual(JSON.parse(threaded.text), { channelId: "200", messages: [child] });
  const extra = await transport.post("300", { content: "extra channel discussion" });
  const additional = await readHistory(messenger, { channelId: "300" });
  assert.equal(additional.isError, false);
  assert.deepEqual(JSON.parse(additional.text), { channelId: "300", messages: [extra] });
});

test("history refuses unrelated channels and their threads before reading messages", async () => {
  const transport = createFakeTransport();
  transport.addChannel("900");
  transport.addChannel("901", "900");
  const messenger = createDiscordMessenger(testConfig(), transport);
  transport.getMessages = async () => { throw new Error("must not read an unrelated channel"); };
  for (const channelId of ["900", "901"]) {
    const result = await readHistory(messenger, { channelId });
    assert.equal(result.isError, true);
    assert.match(result.text, /only available in configured channels/);
  }
});

test("history uses Harness integer coercion and validates IDs and bounds before touching Discord", async () => {
  const transport = createFakeTransport();
  const messenger = createDiscordMessenger(testConfig(), transport);
  await transport.post(CHANNEL_ID, { content: "earlier" });
  const latest = await transport.post(CHANNEL_ID, { content: "latest" });
  const coerced = await readHistory(messenger, { channelId: CHANNEL_ID, limit: 1.5 });
  assert.equal(coerced.isError, false);
  assert.deepEqual(JSON.parse(coerced.text), { channelId: CHANNEL_ID, messages: [latest], nextBefore: latest.id });
  transport.getMessages = async () => { throw new Error("unexpected history request"); };
  transport.getChannel = async () => { throw new Error("unexpected channel request"); };
  const invalidArgs: Parameters<typeof fauxToolCall>[1][] = [
    { channelId: "../channels/900" },
    { channelId: CHANNEL_ID, before: "20&after=1" },
    { channelId: CHANNEL_ID, limit: 0 },
    { channelId: CHANNEL_ID, limit: 101 },
  ];
  for (const args of invalidArgs) {
    const result = await readHistory(messenger, args);
    assert.equal(result.isError, true);
    assert.doesNotMatch(result.text, /unexpected/);
  }
});

test("history returns an empty channel but surfaces Discord failures as tool errors", async () => {
  const transport = createFakeTransport();
  const messenger = createDiscordMessenger(testConfig(), transport);
  const empty = await readHistory(messenger, { channelId: CHANNEL_ID });
  assert.equal(empty.isError, false);
  assert.deepEqual(JSON.parse(empty.text), { channelId: CHANNEL_ID, messages: [] });
  transport.getMessages = async () => { throw new Error("Discord denied message history"); };
  const failed = await readHistory(messenger, { channelId: CHANNEL_ID });
  assert.equal(failed.isError, true);
  assert.match(failed.text, /Discord denied message history/);
});
