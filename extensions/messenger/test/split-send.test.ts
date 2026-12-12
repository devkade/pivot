import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { splitText, textLength, type ExtensionHandle } from "@pivot/extension-api";
import { createMemoryCursors, createMemoryStore } from "@pivot/extension-api/testing";
import { chunkNonce, createDiscordMessenger, DISCORD_CHUNK_LIMIT, DISCORD_TEXT_LIMIT, discordThreadKey } from "../src/index.ts";
import { BOT_ID, CHANNEL_ID, createFakeTransport, sentEvidence, testConfig, type FakeTransport } from "./fake-transport.ts";

// Discord refuses a message over 2000 characters ("Invalid Form Body", 8 rejected answers in the dev state of
// 2026-11-13). The limit is the messenger's, so `send` speaks it: one text in, several messages out, in order, and
// "sent" only once every one of them landed.

const thread = discordThreadKey(CHANNEL_ID);

async function startOn(transport: FakeTransport) {
  const extension = createDiscordMessenger(testConfig({ now: () => transport.now() }), transport);
  const handle = (await extension.start(async () => {}, { core: { report: async () => {} }, cursors: createMemoryCursors(), store: createMemoryStore() })) as ExtensionHandle;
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

    const posted = await extension.send(thread, text, "r_long");
    assert.deepEqual(posted, sentEvidence(transport.messagesIn(CHANNEL_ID)[2]!));
    assert.equal(transport.sends.length, 3, "5000 characters do not fit in two messages of 1900");
    assert.equal(botTexts(transport).join("\n"), text, "the messages put the answer back together, in order");
    for (const sent of transport.sends) {
      const size = textLength(sent.text, DISCORD_CHUNK_LIMIT.unit);
      assert.ok(size <= DISCORD_CHUNK_LIMIT.max, `${size} ${DISCORD_CHUNK_LIMIT.unit} is over the chunk limit`);
    }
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
    const posted = await extension.send(thread, "ok", "r_short");
    assert.deepEqual(posted, sentEvidence(transport.messagesIn(CHANNEL_ID)[0]!));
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
    const posted = await extension.send(thread, text, "r_partial", { earlierAttemptAt: at });
    assert.deepEqual(posted, sentEvidence(transport.messagesIn(CHANNEL_ID)[2]!));
    assert.deepEqual(botTexts(transport), splitText(text, DISCORD_CHUNK_LIMIT), "every chunk once, in order, nothing duplicated");
    await handle.stop();
  });

  it("S4: after the nonce window the retry compares per chunk and posts only the one that is missing", async () => {
    const transport = createFakeTransport();
    const { extension, handle } = await startOn(transport);
    const text = longAnswer();
    const at = transport.now() - 10 * 60_000;
    const chunks = splitText(text, DISCORD_CHUNK_LIMIT);
    // Chunks 1 and 3 landed in an earlier life of the process; chunk 2 never did.
    await transport.sendMessage(CHANNEL_ID, chunks[0]!, chunkNonce("r_gap", 0));
    await transport.sendMessage(CHANNEL_ID, chunks[2]!, chunkNonce("r_gap", 2));
    transport.expireNonces();
    const before = transport.sends.length;
    // The missing middle piece will land in the same millisecond as the existing final piece.
    transport.advance(-1);

    const posted = await extension.send(thread, text, "r_gap", { earlierAttemptAt: at });
    const [, final, middle] = transport.messagesIn(CHANNEL_ID);
    assert.equal(middle!.timestamp, final!.timestamp);
    assert.ok(BigInt(middle!.id) > BigInt(final!.id));
    assert.deepEqual(posted, sentEvidence(middle!));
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

  it("S6: the messenger declares Discord's measured limit, and cuts 100 code points under it", () => {
    // Measured against the live API on 2026-11-17: 2000 code points are accepted and 2001 refused, for emoji, combining
    // marks, ZWJ sequences and Hangul jamo alike — so the unit is code points, not UTF-16 units or bytes.
    assert.deepEqual(DISCORD_TEXT_LIMIT, { max: 2000, unit: "code-points" });
    assert.equal(DISCORD_CHUNK_LIMIT.unit, "code-points");
    assert.ok(DISCORD_CHUNK_LIMIT.max < DISCORD_TEXT_LIMIT.max, "a piece is cut under the platform limit");
    assert.equal(DISCORD_TEXT_LIMIT.max - DISCORD_CHUNK_LIMIT.max, 100);
  });

  it("S7: a code block cut between two messages is closed at the cut and reopened after it, with its info string", async () => {
    const transport = createFakeTransport();
    const { extension, handle } = await startOn(transport);
    // A real answer's shape (#278): prose, then a fenced block of about 3000 code points that crosses the limit.
    const block = Array.from({ length: 60 }, (_, index) => `  --option-${String(index).padStart(2, "0")}  ${"d".repeat(38)}`).join("\n");
    const text = `Here is the help text:\n\n\`\`\`text\n${block}\n\`\`\`\n\nThat is all.`;
    await extension.send(thread, text, "r_fenced");
    const posted = botTexts(transport);
    assert.ok(posted.length >= 2, "the text needs more than one message");
    const fenceLines = (piece: string) => piece.split("\n").filter((line) => line.startsWith("```"));
    for (const piece of posted) {
      assert.ok(textLength(piece, DISCORD_TEXT_LIMIT.unit) <= DISCORD_CHUNK_LIMIT.max, "the added fences count against the budget");
      assert.equal(fenceLines(piece).length % 2, 0, `every message opens and closes its block: ${JSON.stringify(fenceLines(piece))}`);
    }
    assert.equal(fenceLines(posted[1]!)[0], "```text", "the next message reopens it with the same info string");
    const added = posted.map((piece, index) => {
      let lines = piece.split("\n");
      if (index > 0) lines = lines.slice(1);
      if (index < posted.length - 1) lines = lines.slice(0, -1);
      return lines.join("\n");
    });
    assert.equal(added.join("\n"), text, "without the added fences the messages are the answer, in order");
    await handle.stop();
  });

  it("S8: a text with no code block is cut exactly as before", async () => {
    const transport = createFakeTransport();
    const { extension, handle } = await startOn(transport);
    const text = longAnswer();
    await extension.send(thread, text, "r_plain");
    assert.deepEqual(botTexts(transport), splitText(text, DISCORD_CHUNK_LIMIT));
    await handle.stop();
  });
});
