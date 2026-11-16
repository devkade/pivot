import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { ExtensionHandle } from "@pivot/extension-api";
import { createMemoryCursors } from "@pivot/extension-api/testing";
import { CHUNK_MAX_CHARS, chunkNonce, createDiscordMessenger, DISCORD_TEXT_MAX, discordThreadKey, splitText } from "../src/index.ts";
import { BOT_ID, CHANNEL_ID, createFakeTransport, testConfig, type FakeTransport } from "./fake-transport.ts";

// Discord refuses a message over 2000 characters ("Invalid Form Body", 8 rejected answers in the dev state of
// 2026-11-13). The limit is the messenger's, so `send` speaks it: one text in, several messages out, in order, and
// "sent" only once every one of them landed.

const thread = discordThreadKey(CHANNEL_ID);

async function startOn(transport: FakeTransport) {
  const extension = createDiscordMessenger(testConfig({ now: () => transport.now() }), transport);
  const handle = (await extension.start(async () => {}, { core: { report: async () => {} }, cursors: createMemoryCursors() })) as ExtensionHandle;
  await extension.whenIdle();
  return { extension, handle };
}

const botTexts = (transport: FakeTransport) =>
  transport.messagesIn(CHANNEL_ID).filter((m) => m.author.id === BOT_ID).map((m) => m.content);

// An answer shaped like the ones that were lost: 50 lines of ~100 characters, 5000 in all.
function longAnswer(lines = 50, width = 100): string {
  return Array.from({ length: lines }, (_, index) => `${String(index).padStart(2, "0")} ${"x".repeat(width - 3)}`).join("\n");
}

describe("discord messenger splits a text over the platform limit", () => {
  it("S1: a 5000-character answer becomes 3 messages, in order, none over the limit", async () => {
    const transport = createFakeTransport();
    const { extension, handle } = await startOn(transport);
    const text = longAnswer();
    assert.ok(text.length >= 5000, `${text.length} characters is the answer that was lost`);

    assert.equal(await extension.send(thread, text, "r_long"), "sent");
    assert.equal(transport.sends.length, 3, "5000 characters do not fit in two messages of 1900");
    assert.equal(botTexts(transport).join("\n"), text, "the messages put the answer back together, in order");
    for (const sent of transport.sends) assert.ok(sent.text.length <= CHUNK_MAX_CHARS, `${sent.text.length} is over the chunk limit`);
    assert.deepEqual(
      transport.sends.map((sent) => sent.nonce),
      [chunkNonce("r_long", 0), chunkNonce("r_long", 1), chunkNonce("r_long", 2)],
      "each chunk carries its own nonce",
    );
    assert.equal(new Set(transport.sends.map((sent) => sent.nonce)).size, 3);
    await handle.stop();
  });

  it("S2: a short text is one message with the whole message's nonce, as before", async () => {
    const transport = createFakeTransport();
    const { extension, handle } = await startOn(transport);
    assert.equal(await extension.send(thread, "ok", "r_short"), "sent");
    assert.deepEqual(transport.sends.map((sent) => [sent.text, sent.nonce]), [["ok", chunkNonce("r_short", 0)]]);
    assert.deepEqual(botTexts(transport), ["ok"]);
    await handle.stop();
  });

  it("S3: a failure on chunk 2 reports failure overall, and the retry posts only what is missing", async () => {
    const transport = createFakeTransport();
    const { extension, handle } = await startOn(transport);
    const text = longAnswer();
    const post = transport.sendMessage.bind(transport);
    let calls = 0;
    transport.sendMessage = async (channelId, chunk, nonce, replyTo) => {
      calls += 1;
      if (calls === 2) throw new Error("Invalid Form Body: Must be 2000 or fewer in length");
      return post(channelId, chunk, nonce, replyTo);
    };

    // Not "sent": the first chunk went out, the rest did not, and the caller (the outbox) has to know.
    await assert.rejects(extension.send(thread, text, "r_partial"), /Invalid Form Body/);
    assert.equal(botTexts(transport).length, 1, "only chunk 1 landed");

    // The retry is inside the nonce window: chunk 1's nonce dedupes it, so the thread gets chunks 2 and 3.
    const at = transport.now() - 1_000;
    transport.sendMessage = post;
    assert.equal(await extension.send(thread, text, "r_partial", { earlierAttemptAt: at }), "sent");
    assert.deepEqual(botTexts(transport), splitText(text), "every chunk once, in order, nothing duplicated");
    await handle.stop();
  });

  it("S4: after the nonce window the retry compares per chunk and posts only the one that is missing", async () => {
    const transport = createFakeTransport();
    const { extension, handle } = await startOn(transport);
    const text = longAnswer();
    const at = transport.now() - 10 * 60_000;
    const chunks = splitText(text);
    // Chunks 1 and 3 landed in an earlier life of the process; chunk 2 never did.
    await transport.sendMessage(CHANNEL_ID, chunks[0]!, chunkNonce("r_gap", 0));
    await transport.sendMessage(CHANNEL_ID, chunks[2]!, chunkNonce("r_gap", 2));
    transport.expireNonces();
    const before = transport.sends.length;

    assert.equal(await extension.send(thread, text, "r_gap", { earlierAttemptAt: at }), "sent");
    assert.deepEqual(transport.sends.slice(before).map((sent) => sent.text), [chunks[1]], "only the chunk that was missing");
    assert.deepEqual(botTexts(transport), [chunks[0], chunks[2], chunks[1]]);
    await handle.stop();
  });

  it("S5: only the first chunk replies to the person's message; the rest are plain messages", async () => {
    const transport = createFakeTransport();
    const { extension, handle } = await startOn(transport);
    const asked = await transport.post(CHANNEL_ID, { content: "explain, in detail", mentions: [BOT_ID] });
    await extension.whenIdle();

    await extension.send(thread, longAnswer(), "r_reply");
    assert.deepEqual(
      transport.sends.map((sent) => sent.replyTo),
      [asked.id, undefined, undefined],
    );
    await handle.stop();
  });

  it("S6: the limit sits under Discord's, and a split piece never starts with a blank line", () => {
    assert.ok(CHUNK_MAX_CHARS < DISCORD_TEXT_MAX);
    const text = "a\n\n\nb\n";
    assert.deepEqual(splitText(text), ["a\n\n\nb\n"], "under the limit nothing is changed");
    const packed = Array.from({ length: 30 }, (_, index) => `line ${index}`).join("\n");
    const pieces = splitText(packed, 40);
    assert.ok(pieces.length > 1);
    for (const piece of pieces) {
      assert.ok(piece.length <= 40);
      assert.ok(!piece.startsWith("\n"));
      assert.ok(!piece.endsWith("\n"));
    }
    assert.equal(pieces.join("\n"), packed, "line boundaries only: the text comes back");
  });

  it("S7: one line longer than the limit is cut, between words when it can be", () => {
    const words = Array.from({ length: 400 }, () => "word").join(" ");
    const pieces = splitText(words, 200);
    assert.ok(pieces.every((piece) => piece.length <= 200));
    for (const piece of pieces) assert.ok(!piece.startsWith(" "), "a piece starts on a word");
    assert.equal(pieces.join("").replace(/ +/g, " "), words, "no words were cut in half");

    // No space to break at (a URL or a blob): the hard cut is the only way out, and nothing is dropped.
    const blob = "y".repeat(500);
    const cut = splitText(blob, 200);
    assert.deepEqual(cut.map((piece) => piece.length), [200, 200, 100]);
    assert.equal(cut.join(""), blob);
    assert.throws(() => splitText("xy", 0), RangeError);
  });
});
