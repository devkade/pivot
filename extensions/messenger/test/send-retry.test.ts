import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { ExtensionHandle } from "@pivot/extension-api";
import { createFakeSourceContext } from "@pivot/extension-api/testing";
import fc from "fast-check";
import { createDiscordMessenger, discordThreadKey } from "../src/index.ts";
import { DiscordGoneError } from "../src/transport.ts";
import { BOT_ID, CHANNEL_ID, createFakeTransport, sentEvidence, testConfig, type FakeTransport } from "./fake-transport.ts";

const thread = discordThreadKey(CHANNEL_ID);

// An extension on the fake platform's clock, so the nonce window and the history lookup see one time.
async function startOn(transport: FakeTransport) {
  const extension = createDiscordMessenger(testConfig({ now: () => transport.now() }), transport);
  const handle = (await extension.start(async () => {}, createFakeSourceContext())) as ExtensionHandle;
  await extension.whenIdle();
  return { extension, handle };
}

const botTexts = (transport: FakeTransport) =>
  transport.messagesIn(CHANNEL_ID).filter((m) => m.author.id === BOT_ID).map((m) => m.content);

describe("discord messenger restart-safe send", () => {
  it("inside the nonce window resends with the same nonce and Discord returns the landed message", async () => {
    const transport = createFakeTransport();
    const a = await startOn(transport);
    const at = transport.now();
    await a.extension.send(thread, "ack", "ack:t1");
    const original = transport.messagesIn(CHANNEL_ID)[0]!;
    await a.handle.stop();
    transport.advance(1_000);
    await transport.post(CHANNEL_ID, { content: "newer message" });
    const b = await startOn(transport);
    const readsBefore = transport.historyReads.length;
    transport.getMessages = async () => {
      throw new Error("nonce deduplication must not read channel history");
    };
    transport.failNextMessageLookup(new Error("nonce deduplication must not read the posted message"));
    assert.deepEqual(await b.extension.send(thread, "ack", "ack:t1", { earlierAttemptAt: at }), sentEvidence(original));
    assert.deepEqual(botTexts(transport), ["ack"]);
    assert.equal(transport.historyReads.length, readsBefore);
    await b.handle.stop();
  });

  it("after restart, a text-only history match returns the landed post's order", async (t) => {
    const transport = createFakeTransport();
    const a = await startOn(transport);
    const at = transport.now();
    await a.extension.send(thread, "result", "reply:1");
    const original = transport.messagesIn(CHANNEL_ID)[0]!;
    await a.handle.stop();
    transport.expireNonces();
    transport.advance(10 * 60_000);
    await transport.post(CHANNEL_ID, { content: "newer message" });
    const b = await startOn(transport);
    t.after(() => b.handle.stop());
    const sendsBefore = transport.sends.length;
    assert.deepEqual(await b.extension.send(thread, "result", "reply:1", { earlierAttemptAt: at }), sentEvidence(original));
    assert.equal(transport.sends.length, sendsBefore);
    assert.deepEqual(botTexts(transport), ["result"]);
    // Repeated: answered from memory, no second lookup.
    const reads = transport.historyReads.length;
    assert.deepEqual(await b.extension.send(thread, "result", "reply:1", { earlierAttemptAt: at }), sentEvidence(original));
    assert.equal(transport.historyReads.length, reads);
  });

  it("confirms an exhausted send from history without posting on a match, miss, or lookup error", async (t) => {
    const transport = createFakeTransport();
    const at = transport.now();
    const a = await startOn(transport);
    const text = "result";
    await a.extension.send(thread, text, "reply:landed");
    const original = transport.messagesIn(CHANNEL_ID)[0]!;
    await a.handle.stop();

    const b = await startOn(transport);
    t.after(() => b.handle.stop());
    const sendsBefore = transport.sends.length;
    const confirm = b.extension.confirmSend?.bind(b.extension);
    assert.ok(confirm);
    assert.deepEqual(await confirm(thread, text, "reply:landed", at), sentEvidence(original));
    assert.equal(await confirm(thread, "missing", "reply:missing", at), undefined);
    transport.getMessagesAfter = async () => { throw new Error("history unavailable"); };
    await assert.rejects(confirm(thread, "missing", "reply:missing", at), /history unavailable/);
    assert.equal(transport.sends.length, sendsBefore);
  });

  it("after the window finds a landed reply beyond the recovery history cap (#100)", async (t) => {
    const transport = createFakeTransport();
    const at = transport.now();
    for (let i = 0; i < 500; i++) await transport.post(CHANNEL_ID, { content: "other message" });
    const a = await startOn(transport);
    try {
      await a.extension.send(thread, "result", "reply:past-cap");
    } finally {
      await a.handle.stop();
    }
    transport.expireNonces();
    transport.advance(10 * 60_000);
    const b = await startOn(transport);
    t.after(() => b.handle.stop());
    assert.deepEqual(await b.extension.send(thread, "result", "reply:past-cap", { earlierAttemptAt: at }), sentEvidence(transport.messagesIn(CHANNEL_ID)[500]!));
    assert.deepEqual(botTexts(transport), ["result"]);
  });

  it("after the window posts once when a short page confirms the attempt never landed", async (t) => {
    const transport = createFakeTransport();
    const at = transport.now();
    for (let i = 0; i < 100; i++) await transport.post(CHANNEL_ID, { content: "other message" });
    transport.advance(10 * 60_000);
    const { extension, handle } = await startOn(transport);
    t.after(() => handle.stop());
    const readsBefore = transport.historyReads.length;
    const posted = await extension.send(thread, "never landed", "reply:2", { earlierAttemptAt: at });
    assert.deepEqual(posted, sentEvidence(transport.messagesIn(CHANNEL_ID)[100]!));
    assert.deepEqual(await extension.send(thread, "never landed", "reply:2", { earlierAttemptAt: at }), posted);
    assert.deepEqual(botTexts(transport), ["never landed"]);
    assert.equal(transport.historyReads.length - readsBefore, 2);
  });

  // Issue #56: the history lookup matched on author and text only, so a short reply that never landed was taken for
  // another Receipt's message with the same words.
  it("after the window another Receipt's message with the same text does not count as this one", async () => {
    const transport = createFakeTransport();
    const { extension, handle } = await startOn(transport);
    const at = transport.now();
    transport.advance(1_000);
    await extension.send(thread, "Done.", "reply:other");
    transport.advance(10 * 60_000);
    const posted = await extension.send(thread, "Done.", "reply:mine", { earlierAttemptAt: at });
    assert.deepEqual(posted, sentEvidence(transport.messagesIn(CHANNEL_ID)[1]!));
    assert.deepEqual(botTexts(transport), ["Done.", "Done."]);
    await handle.stop();
  });

  it("after the window another Receipt's message whose send answer was lost is known by the gateway's nonce", async () => {
    const transport = createFakeTransport();
    const { extension, handle } = await startOn(transport);
    const at = transport.now();
    transport.advance(1_000);
    const post = transport.sendMessage.bind(transport);
    transport.sendMessage = async (channelId, text, nonce, replyTo) => {
      await post(channelId, text, nonce, replyTo);
      throw new Error("socket hang up");
    };
    await assert.rejects(extension.send(thread, "Done.", "reply:other"), /socket hang up/);
    transport.sendMessage = post;
    transport.advance(10 * 60_000);
    const posted = await extension.send(thread, "Done.", "reply:mine", { earlierAttemptAt: at });
    assert.deepEqual(posted, sentEvidence(transport.messagesIn(CHANNEL_ID)[1]!));
    assert.deepEqual(botTexts(transport), ["Done.", "Done."]);
    await handle.stop();
  });

  it("after the window finds its own landed message among same-text messages of other Receipts", async () => {
    const transport = createFakeTransport();
    const { extension, handle } = await startOn(transport);
    await extension.send(thread, "Done.", "reply:other");
    const at = transport.now();
    const post = transport.sendMessage.bind(transport);
    transport.sendMessage = async (channelId, text, nonce, replyTo) => {
      await post(channelId, text, nonce, replyTo);
      throw new Error("socket hang up");
    };
    await assert.rejects(extension.send(thread, "Done.", "reply:mine"), /socket hang up/);
    transport.sendMessage = post;
    transport.expireNonces();
    transport.advance(10 * 60_000);
    const sendsBefore = transport.sends.length;
    assert.deepEqual(await extension.send(thread, "Done.", "reply:mine", { earlierAttemptAt: at }), sentEvidence(transport.messagesIn(CHANNEL_ID)[1]!));
    assert.equal(transport.sends.length, sendsBefore);
    assert.deepEqual(botTexts(transport), ["Done.", "Done."]);
    await handle.stop();
  });

  it("6f74d50e / cf3f5441 / 6fd3bda4: paged retries distinguish delivery, Receipt identity and post evidence", async () => {
    const property = fc.asyncProperty(
      fc.integer({ min: 0, max: 550 }), fc.integer({ min: 1, max: 4 }),
      fc.constantFrom("known", "text-only", "missing"),
      async (noise, otherReceipts, original) => {
        const transport = createFakeTransport();
        const { extension, handle } = await startOn(transport);
        try {
          const at = transport.now();
          const receipt = "reply:ours";
          const text = "Done.";
          for (let index = 0; index < otherReceipts; index++) {
            await extension.send(thread, text, `reply:other:${index}`);
          }
          for (let index = 0; index < noise; index++) await transport.post(CHANNEL_ID, { content: text });

          const post = transport.sendMessage.bind(transport);
          transport.dropGatewayEvents(original === "text-only");
          transport.sendMessage = async (...args) => {
            if (original !== "missing") await post(...args);
            throw new Error("send response lost");
          };
          await assert.rejects(extension.send(thread, text, receipt), /send response lost/);
          transport.sendMessage = post;
          transport.dropGatewayEvents(false);
          const before = [...transport.messagesIn(CHANNEL_ID)];
          transport.expireNonces();
          transport.advance(10 * 60_000);

          const result = await extension.send(thread, text, receipt, { earlierAttemptAt: at });
          const after = transport.messagesIn(CHANNEL_ID);
          if (original === "missing") {
            const posted = after.at(-1)!;
            assert.deepEqual(after.slice(0, -1), before);
            assert.equal(posted.author.id, BOT_ID);
            assert.equal(posted.content, text);
            assert.deepEqual(result, sentEvidence(posted));
          } else {
            assert.deepEqual(after, before);
            // A history match carries the landed post's evidence whether or not the gateway saw it (V5).
            assert.deepEqual(result, sentEvidence(before.at(-1)!));
          }
        } finally {
          await handle.stop();
        }
      },
    );
    await fc.assert(property, { seed: 674500, examples: [[500, 1, "known"], [0, 1, "missing"], [0, 1, "text-only"]] });
  });

  it("a failed history lookup throws and posts nothing", async () => {
    const transport = createFakeTransport();
    const at = transport.now();
    transport.advance(10 * 60_000);
    const { extension, handle } = await startOn(transport);
    transport.failNextHistory(new Error("503"));
    await assert.rejects(extension.send(thread, "in doubt", "reply:3", { earlierAttemptAt: at }), /503/);
    assert.deepEqual(botTexts(transport), []);
    await handle.stop();
  });

  it("after restart, a status-marker catalog change does not turn a landed send into a second post (#699)", async (t) => {
    const transport = createFakeTransport();
    // The store outlives the extension, as the entry's durable state does across a restart.
    const context = createFakeSourceContext();
    const emphasis = { id: "sample.emphasis", terms: [{ key: "Done", role: "prose", level: "ok" }] } as const;
    const first = createDiscordMessenger(testConfig({ now: () => transport.now(), viewCatalogs: () => [emphasis] }), transport);
    const handleA = (await first.start(async () => {}, context)) as ExtensionHandle;
    const at = transport.now();
    await first.send(thread, "{{Done}}", "reply:marker");
    const original = transport.messagesIn(CHANNEL_ID)[0]!;
    assert.equal(original.content, "[Done]", "the first attempt rendered the marker through the catalog of its time");
    await handleA.stop();
    // Emphasis is turned off while the receipt is still pending, so the stored text now renders as plain `{{Done}}`.
    transport.expireNonces();
    transport.advance(10 * 60_000);
    await transport.post(CHANNEL_ID, { content: "newer message" });
    const second = createDiscordMessenger(testConfig({ now: () => transport.now(), viewCatalogs: () => [] }), transport);
    const handleB = (await second.start(async () => {}, context)) as ExtensionHandle;
    t.after(() => handleB.stop());
    const sendsBefore = transport.sends.length;
    assert.deepEqual(await second.send(thread, "{{Done}}", "reply:marker", { earlierAttemptAt: at }), sentEvidence(original));
    assert.equal(transport.sends.length, sendsBefore, "the earlier post is recognised from the rendering of the first attempt");
    assert.deepEqual(botTexts(transport), ["[Done]"]);
  });

  it("recognises the first of 65 unanswered sends after a catalog change and restart (#733)", async (t) => {
    const transport = createFakeTransport();
    const context = createFakeSourceContext();
    const emphasis = { id: "sample", terms: [{ key: "Done", role: "prose", level: "ok" }] } as const;
    const first = createDiscordMessenger(testConfig({ now: () => transport.now(), viewCatalogs: () => [emphasis] }), transport);
    const handle = await first.start(async () => {}, context) as ExtensionHandle;
    const at = transport.now();
    const post = transport.sendMessage.bind(transport);
    transport.sendMessage = async (...args) => {
      if (transport.sends.length === 0) await post(...args);
      throw new Error("lost response");
    };
    try {
      for (let i = 0; i < 65; i++) await assert.rejects(first.send(thread, "{{Done}}", `pending:${i}`), /lost response/);
    } finally {
      await handle.stop();
      transport.sendMessage = post;
    }
    transport.expireNonces();
    transport.advance(600_000);
    const second = createDiscordMessenger(testConfig({ now: () => transport.now(), viewCatalogs: () => [] }), transport);
    const restarted = await second.start(async () => {}, context) as ExtensionHandle;
    t.after(() => restarted.stop());
    await second.send(thread, "{{Done}}", "pending:0", { earlierAttemptAt: at });
    assert.deepEqual(botTexts(transport), ["[Done]"]);
  });

  it("a missing first rendering cannot turn confirmation into permission to repost a marker (#733)", async (t) => {
    const transport = createFakeTransport();
    const { extension, handle } = await startOn(transport);
    t.after(() => handle.stop());
    const at = transport.now();
    transport.advance(600_000);
    assert.equal(await extension.confirmSend?.(thread, "{{Done}}", "lost", at), undefined);
    await assert.rejects(extension.send(thread, "{{Done}}", "lost", { earlierAttemptAt: at }), /rendering/);
    assert.deepEqual(transport.sends, []);
  });

  it("a refused store commit stops the send before posting, even on a second call (#733)", async (t) => {
    const transport = createFakeTransport();
    const context = createFakeSourceContext();
    await context.store.commit("other", () => ({ text: "x".repeat(1_048_500) }));
    const extension = createDiscordMessenger(testConfig(), transport);
    const handle = await extension.start(async () => {}, context) as ExtensionHandle;
    t.after(() => handle.stop());
    for (let i = 0; i < 2; i++) await assert.rejects(extension.send(thread, "x".repeat(100), "full"), /limit/);
    assert.deepEqual(transport.sends, []);
  });

  it("a gone thread answers gone on the history path", async () => {
    const transport = createFakeTransport();
    transport.addChannel("888", CHANNEL_ID);
    const at = transport.now();
    transport.advance(10 * 60_000);
    const { extension, handle } = await startOn(transport);
    transport.failNextHistory(new DiscordGoneError());
    assert.equal(await extension.send(discordThreadKey("888"), "x", "reply:4", { earlierAttemptAt: at }), "gone");
    await handle.stop();
  });
});
