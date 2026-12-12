import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { ExtensionHandle, Trigger } from "@pivot/extension-api";
import { createMemoryCursors, createMemoryStore } from "@pivot/extension-api/testing";
import { createDiscordMessenger, discordThreadKey, nonceFor } from "../src/index.ts";
import { DiscordGoneError } from "../src/transport.ts";
import { BOT_ID, CHANNEL_ID, createFakeTransport, sentEvidence, testConfig } from "./fake-transport.ts";

async function started() {
  const transport = createFakeTransport();
  const extension = createDiscordMessenger(testConfig(), transport);
  const triggers: Trigger[] = [];
  const handle = (await extension.start(async (t) => {
    triggers.push(t);
  }, { core: { report: async () => {} }, cursors: createMemoryCursors(), store: createMemoryStore() })) as ExtensionHandle;
  await extension.whenIdle();
  return { transport, extension, triggers, handle };
}

describe("discord messenger", () => {
  it("drops messages authored by its own bot", async () => {
    const { transport, triggers, handle } = await started();
    await transport.post(CHANNEL_ID, { content: "mine", author: { id: BOT_ID } });
    await transport.post(CHANNEL_ID, { content: "theirs" });
    assert.deepEqual(triggers.map((t) => t.text), ["theirs"]);
    await handle.stop();
  });

  it("uses discord:<id> thread keys and ignores channels outside the watched one", async () => {
    const { transport, triggers, handle } = await started();
    transport.addChannel("999");
    transport.addChannel("555", CHANNEL_ID);
    await transport.post("999", { content: "elsewhere", mentions: [BOT_ID] });
    await transport.post("555", { content: "sub-thread" });
    assert.deepEqual(triggers.map((t) => [t.text, t.threadKeys[0]]), [["sub-thread", "discord:555"]]);
    await handle.stop();
  });

  it("pin: a channel watched through a thread parent (inScope) stays watched for a later message too", async () => {
    const { transport, triggers, handle } = await started();
    transport.addChannel("777", CHANNEL_ID);
    await transport.post("777", { content: "first in thread" });
    await transport.post("777", { content: "second in thread" });
    assert.deepEqual(triggers.map((t) => t.text), ["first in thread", "second in thread"]);
    assert.equal(triggers[0]!.threadKeys[0], discordThreadKey("777"));
    await handle.stop();
  });

  it("addressed: mention, reply to a bot message, reply to the bot author, or any message in a Pivot thread", async () => {
    const { transport, extension, triggers, handle } = await started();
    await transport.post(CHANNEL_ID, { content: "plain" });
    await transport.post(CHANNEL_ID, { content: "mention", mentions: [BOT_ID] });
    await extension.send(discordThreadKey(CHANNEL_ID), "bot says", "m-1");
    const botMessage = transport.messagesIn(CHANNEL_ID).find((m) => m.author.id === BOT_ID)!;
    await transport.post(CHANNEL_ID, { content: "reply-by-id", reference: { messageId: botMessage.id } });
    await transport.post(CHANNEL_ID, { content: "reply-by-author", reference: { messageId: "x", authorId: BOT_ID } });
    await transport.post(CHANNEL_ID, { content: "reply-other", reference: { messageId: "y", authorId: "someone" } });
    const start = triggers.find((t) => t.text === "mention")!;
    const key = await extension.openThread!(start, "Ticket");
    assert.equal(key, discordThreadKey(start.triggerId));
    await transport.post(start.triggerId, { content: "in pivot thread" });
    const addressed = Object.fromEntries(triggers.map((t) => [t.text, t.addressed]));
    assert.deepEqual(addressed, {
      plain: false,
      mention: true,
      "reply-by-id": true,
      "reply-by-author": true,
      "reply-other": false,
      "in pivot thread": true,
    });
    await handle.stop();
  });

  it("replyTo: an embedded target, a target read over REST, a failed read, a forward, and Pivot's own message", async () => {
    const { transport, extension, triggers, handle } = await started();
    const earlier = await transport.post(CHANNEL_ID, { content: "the original question", author: { id: "person-2", name: "Bea" } });
    await transport.post(CHANNEL_ID, {
      content: "embedded",
      reference: { messageId: earlier.id, authorId: "person-2", message: { author: { id: "person-2", name: "Bea" }, content: "the original question" } },
    });
    await transport.post(CHANNEL_ID, { content: "looked-up", reference: { messageId: earlier.id } });
    transport.failNextMessageLookup(new Error("fake Discord: 503"));
    await transport.post(CHANNEL_ID, { content: "lookup-failed", reference: { messageId: earlier.id, authorId: "person-2" } });
    await transport.post(CHANNEL_ID, { content: "deleted", reference: { messageId: "gone-1", message: null } });
    await transport.post(CHANNEL_ID, { content: "forwarded", reference: { messageId: earlier.id, forward: true } });
    await extension.send(discordThreadKey(CHANNEL_ID), "bot says", "m-1");
    const botMessage = transport.messagesIn(CHANNEL_ID).find((m) => m.author.id === BOT_ID)!;
    await transport.post(CHANNEL_ID, { content: "to-pivot", reference: { messageId: botMessage.id } });
    await transport.post(CHANNEL_ID, { content: "plain" });
    const replyTo = Object.fromEntries(triggers.map((t) => [t.text, t.replyTo]));
    const bea = { messageId: earlier.id, author: { id: "person-2", name: "Bea" }, text: "the original question" };
    assert.deepEqual(replyTo, {
      "the original question": undefined,
      embedded: bea,
      "looked-up": bea,
      "lookup-failed": { messageId: earlier.id, author: { id: "person-2" } },
      deleted: { messageId: "gone-1" },
      forwarded: undefined,
      "to-pivot": { messageId: botMessage.id, author: { id: BOT_ID, name: "Pivot" }, text: "bot says", fromPivot: true },
      plain: undefined,
    });
    assert.deepEqual(
      transport.messageReads.map((read) => read.messageId),
      [earlier.id, earlier.id, botMessage.id],
      "only a reply without an embedded target is read, and a deleted one is not",
    );
    assert.equal(triggers.find((t) => t.text === "lookup-failed")!.addressed, false, "a failed read still delivers the message");
    await handle.stop();
  });

  it("requireMention false: a person's message in the watched channel is addressed unless it mentions only others; bots still need a mention", async () => {
    const run = async (extra: { requireMention?: boolean; ignoreNoMention?: boolean }) => {
      const transport = createFakeTransport();
      const extension = createDiscordMessenger({ ...testConfig(), ...extra }, transport);
      const triggers: Trigger[] = [];
      const handle = (await extension.start(async (t) => void triggers.push(t), { core: { report: async () => {} }, cursors: createMemoryCursors(), store: createMemoryStore() })) as ExtensionHandle;
      await extension.whenIdle();
      await transport.post(CHANNEL_ID, { content: "plain" });
      await transport.post(CHANNEL_ID, { content: "to-other", mentions: ["someone"] });
      await transport.post(CHANNEL_ID, { content: "from-bot", author: { id: "other-bot", bot: true } });
      await handle.stop();
      return Object.fromEntries(triggers.map((t) => [t.text, t.addressed]));
    };
    assert.deepEqual(await run({}), { plain: false, "to-other": false, "from-bot": false }, "default: a mention is required");
    assert.deepEqual(await run({ requireMention: false }), { plain: true, "to-other": false, "from-bot": false });
    assert.deepEqual(await run({ requireMention: false, ignoreNoMention: false }), { plain: true, "to-other": true, "from-bot": false });
  });

  it("watches extra channels like the home one: threads open from them, freeResponseChannelIds skip the mention, history before the first start is skipped", async () => {
    const transport = createFakeTransport();
    for (const id of ["200", "300", "999"]) transport.addChannel(id);
    await transport.post("200", { content: "old" });
    const extension = createDiscordMessenger({ ...testConfig(), extraChannelIds: ["200", "300"], freeResponseChannelIds: ["200"] }, transport);
    const triggers: Trigger[] = [];
    const handle = (await extension.start(async (t) => void triggers.push(t), { core: { report: async () => {} }, cursors: createMemoryCursors(), store: createMemoryStore() })) as ExtensionHandle;
    await extension.whenIdle();
    await transport.post("200", { content: "free" });
    await transport.post("300", { content: "needs-mention" });
    await transport.post("300", { content: "mentioned", mentions: [BOT_ID] });
    await transport.post("999", { content: "elsewhere", mentions: [BOT_ID] });
    assert.deepEqual(
      Object.fromEntries(triggers.map((t) => [t.text, t.addressed])),
      { free: true, "needs-mention": false, mentioned: true },
    );
    const mentioned = triggers.find((t) => t.text === "mentioned")!;
    assert.equal(await extension.openThread!(mentioned, "Ticket"), discordThreadKey(mentioned.triggerId));
    assert.equal(extension.attachable!(discordThreadKey("300")), false);
    assert.equal(extension.attachable!(discordThreadKey("555")), true);
    assert.equal(extension.homeThread(), discordThreadKey(CHANNEL_ID));
    await handle.stop();
  });

  it("derives a stable nonce of at most 25 chars from messageId", async () => {
    assert.equal(nonceFor("r_abc"), nonceFor("r_abc"));
    assert.notEqual(nonceFor("r_abc"), nonceFor("r_abd"));
    assert.ok(nonceFor(`ack:${"x".repeat(200)}`).length <= 25);
    const { transport, extension, handle } = await started();
    const thread = discordThreadKey(CHANNEL_ID);
    await extension.send(thread, "hi", "ack:t1");
    assert.deepEqual(transport.sends.map((s) => s.nonce), [nonceFor("ack:t1")]);
    await handle.stop();
  });

  it("send maps gone to 'gone' and rethrows other failures", async () => {
    const { transport, extension, handle } = await started();
    const thread = discordThreadKey(CHANNEL_ID);
    transport.failNextSend(new DiscordGoneError());
    assert.equal(await extension.send(thread, "x", "a"), "gone");
    transport.failNextSend(new Error("rate limited"));
    await assert.rejects(extension.send(thread, "x", "b"), /rate limited/);
    const posted = await extension.send(thread, "x", "b");
    assert.deepEqual(posted, sentEvidence(transport.messagesIn(CHANNEL_ID)[0]!));
    await handle.stop();
  });

  it("confirms delivery without evidence when the transport supplies no timestamp", async () => {
    const transport = createFakeTransport();
    const post = transport.sendMessage.bind(transport);
    transport.sendMessage = async (...args) => ({ id: (await post(...args)).id });
    const extension = createDiscordMessenger(testConfig(), transport);
    const thread = discordThreadKey(CHANNEL_ID);
    assert.equal(await extension.send(thread, "hi", "legacy"), "sent");
    assert.equal(await extension.send(thread, "hi", "legacy"), "sent");
    assert.deepEqual(transport.messagesIn(CHANNEL_ID).map((message) => message.content), ["hi"]);
  });

  it("latestPost reads actual messages, including a newer person post at the same timestamp", async (t) => {
    const { transport, extension, handle } = await started();
    t.after(() => handle.stop());
    const thread = discordThreadKey(CHANNEL_ID);
    const sent = await extension.send(thread, "earlier", "first");
    assert.ok(typeof sent === "object");
    assert.deepEqual(await extension.latestPost(thread), sent.post);

    transport.advance(-1);
    const person = await transport.post(CHANNEL_ID, { content: "newer" });
    const latest = await extension.latestPost(thread);
    assert.ok(latest);
    assert.deepEqual(latest, { order: person.id, postedAt: person.timestamp });
    assert.equal(latest.postedAt, sent.post.postedAt);
    assert.ok(BigInt(latest.order) > BigInt(sent.post.order));
  });

  it("latestPost cannot distinguish a Discord empty result from hidden history", async () => {
    const extension = createDiscordMessenger(testConfig(), createFakeTransport());
    assert.equal(await extension.latestPost(discordThreadKey(CHANNEL_ID)), undefined);
  });

  it("uses a fresh channel marker when history alone cannot prove emptiness", async () => {
    const transport = createFakeTransport();
    const extension = createDiscordMessenger(testConfig(), transport);
    const thread = discordThreadKey(CHANNEL_ID);
    const previous = await transport.post(CHANNEL_ID, { content: "earlier" });
    transport.getMessages = async () => [];
    transport.lastMessageId = async () => previous.id;
    assert.deepEqual(await extension.latestPost(thread), { order: previous.id, postedAt: previous.timestamp });
    transport.lastMessageId = async () => null;
    assert.equal(await extension.latestPost(thread), null);
  });

  it("latestPost propagates unknown history rather than calling it empty", async () => {
    const transport = createFakeTransport();
    const extension = createDiscordMessenger(testConfig(), transport);
    const error = new Error("history unavailable");
    transport.getMessages = async () => {
      throw error;
    };
    await assert.rejects(extension.latestPost(discordThreadKey(CHANNEL_ID)), error);
  });

  it("opens one thread per start Trigger even when asked twice", async () => {
    const { transport, extension, triggers, handle } = await started();
    await transport.post(CHANNEL_ID, { content: "go", mentions: [BOT_ID] });
    const a = await extension.openThread!(triggers[0]!, "x".repeat(300));
    const b = await extension.openThread!(triggers[0]!, "x");
    assert.equal(a, b);
    assert.equal(transport.threadCreates.length, 1);
    assert.equal(transport.threadCreates[0]!.name.length, 100);
    await handle.stop();
  });

  it("a Ticket started from a message inside a thread starts in that thread instead of opening a new one", async () => {
    const { transport, extension, triggers, handle } = await started();
    await transport.post(CHANNEL_ID, { content: "first", mentions: [BOT_ID] });
    const first = await extension.openThread!(triggers[0]!, "First");
    await transport.post(triggers[0]!.triggerId, { content: "other work", mentions: [BOT_ID] });
    const inThread = triggers.find((t) => t.text === "other work")!;
    assert.equal(await extension.openThread!(inThread, "Second"), first);
    assert.equal(transport.threadCreates.length, 1);
    await handle.stop();
  });

  it("a throwing receive leaves the listener running and the rejected message is retried first", async () => {
    const transport = createFakeTransport();
    const extension = createDiscordMessenger(testConfig(), transport);
    const seen: string[] = [];
    const errors: unknown[] = [];
    const original = console.error;
    console.error = (...args: unknown[]) => void errors.push(args);
    try {
      const handle = (await extension.start(async (t) => {
        seen.push(t.text);
        if (seen.length === 1) throw new Error("boom");
      }, { core: { report: async () => {} }, cursors: createMemoryCursors(), store: createMemoryStore() })) as ExtensionHandle;
      await extension.whenIdle();
      await transport.post(CHANNEL_ID, { content: "one" });
      await transport.post(CHANNEL_ID, { content: "two" });
      await extension.whenIdle();
      await handle.stop();
    } finally {
      console.error = original;
    }
    // The retry catches up from the seed cursor (the test's cursors never record), so "one" comes again, then "two".
    assert.deepEqual(seen.slice(0, 3), ["one", "one", "two"]);
    assert.equal(errors.length, 1);
  });

  it("health follows connected, error and disconnected", async () => {
    const { transport, extension, handle } = await started();
    assert.equal(extension.health()[0]!.status, "ok");
    assert.deepEqual(extension.health().map((e) => e.key), ["connection", "catch-up"]);
    transport.handlers!.connection("error", "socket reset");
    assert.equal(extension.health()[0]!.status, "degraded");
    transport.handlers!.connection("disconnected");
    assert.equal(extension.health()[0]!.status, "down");
    transport.handlers!.connection("connected");
    assert.equal(extension.health()[0]!.status, "ok");
    await extension.whenIdle();
    await handle.stop();
  });
});

describe("discord messenger acknowledgement and replies", () => {
  it("reacts to an addressed message and answers it with a reply, once", async () => {
    const { transport, extension, handle } = await started();
    transport.addChannel("555", CHANNEL_ID);
    const call = await transport.post("555", { content: "hey pivot", mentions: [BOT_ID] });
    assert.deepEqual(transport.reactions, [{ channelId: "555", messageId: call.id, emoji: "\u{1F440}" }]);
    await extension.send(discordThreadKey("555"), "first", "m-a");
    await extension.send(discordThreadKey("555"), "second", "m-b");
    assert.equal(transport.sends[0]!.replyTo, call.id);
    assert.equal(transport.sends[1]!.replyTo, undefined);
    await handle.stop();
  });

  it("leaves unaddressed messages alone, and a refused reaction does not block delivery", async () => {
    const { transport, triggers, handle } = await started();
    await transport.post(CHANNEL_ID, { content: "chatter" });
    assert.equal(transport.reactions.length, 0);
    transport.failReactions(true);
    await transport.post(CHANNEL_ID, { content: "hi", mentions: [BOT_ID] });
    assert.deepEqual(triggers.map((t) => t.text), ["chatter", "hi"]);
    await handle.stop();
  });
});
