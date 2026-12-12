import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { entryId, type ExtensionHandle, type Receive, type Trigger } from "@pivot/extension-api";
import { createMemoryCursors, createMemoryStore, type MemoryCursors } from "@pivot/extension-api/testing";
import { createDiscordMessenger, discordThreadKey, nonceFor } from "../src/index.ts";
import { BOT_ID, CHANNEL_ID, createFakeTransport, sentEvidence, TEST_CONFIG, testConfig, type FakeTransport } from "./fake-transport.ts";

// The messenger's own Trigger source is the entry id it is configured with (TEST_CONFIG.entry), not its package's name.
const SOURCE = { entry: entryId(TEST_CONFIG.entry) };
const THREAD_A = "300";
const THREAD_B = "400";
const KEY_A = discordThreadKey(THREAD_A);
const KEY_B = discordThreadKey(THREAD_B);

async function startOn(transport: FakeTransport, cursors: MemoryCursors, receive: Receive, config = testConfig()) {
  const extension = createDiscordMessenger(config, transport);
  const handle = (await extension.start(
    async (t) => {
      await receive(t);
      cursors.record(t);
    },
    { core: { report: async () => {} }, cursors, store: createMemoryStore() },
  )) as ExtensionHandle;
  await extension.whenIdle();
  return { extension, handle };
}

function recorder() {
  const delivered = new Map<string, string[]>();
  const receive: Receive = async (t) => {
    const key = t.threadKeys[0]!;
    delivered.set(key, [...(delivered.get(key) ?? []), t.text]);
  };
  return { delivered, receive };
}

describe("discord messenger concurrent threads", () => {
  it("PM1: a rejected thread is retried from its own cursor, in order, while another thread delivers at once", async () => {
    const transport = createFakeTransport();
    transport.addChannel(THREAD_A, CHANNEL_ID);
    transport.addChannel(THREAD_B, CHANNEL_ID);
    const cursors = createMemoryCursors();
    await cursors.seed(SOURCE, KEY_A, "");
    await cursors.seed(SOURCE, KEY_B, "");
    const scheduled: (() => void)[] = [];
    const delivered = new Map<string, string[]>();
    let failA = true;
    const receive: Receive = async (t) => {
      const key = t.threadKeys[0]!;
      if (key === KEY_A && failA) {
        failA = false;
        throw new Error("receive rejected");
      }
      delivered.set(key, [...(delivered.get(key) ?? []), t.text]);
    };
    const config = testConfig({
      catchUp: {
        schedule: (fn) => {
          scheduled.push(fn);
        },
      },
    });
    const { extension, handle } = await startOn(transport, cursors, receive, config);
    const catchUpStatus = () => extension.health().find((h) => h.key === "catch-up")?.status;
    assert.equal(catchUpStatus(), "ok");

    await transport.post(THREAD_A, { content: "a1" });
    assert.equal(scheduled.length, 1);
    assert.equal(catchUpStatus(), "degraded");

    await transport.post(THREAD_A, { content: "a2" });
    await transport.post(THREAD_B, { content: "b1" });
    assert.deepEqual(delivered.get(KEY_B), ["b1"]);
    assert.equal(delivered.get(KEY_A), undefined);

    scheduled.shift()!();
    await extension.whenIdle();

    assert.deepEqual(delivered.get(KEY_A), ["a1", "a2"]);
    assert.deepEqual(delivered.get(KEY_B), ["b1"]);
    assert.equal(scheduled.length, 0);
    assert.equal(catchUpStatus(), "ok");
    await handle.stop();
  });

  it("PM2: two openThread calls for one Trigger issued together share one thread and one record", async () => {
    const transport = createFakeTransport();
    const cursors = createMemoryCursors();
    const seen: Trigger[] = [];
    const { extension, handle } = await startOn(transport, cursors, async (t) => {
      seen.push(t);
    });
    await transport.post(CHANNEL_ID, { content: "ask", mentions: [BOT_ID] });
    const trigger = seen[0]!;

    const [first, second] = await Promise.all([
      extension.openThread!(trigger, "Ticket"),
      extension.openThread!(trigger, "Ticket"),
    ]);
    assert.equal(first, second);
    assert.equal(first, discordThreadKey(trigger.triggerId));
    assert.deepEqual(
      transport.threadCreates.map((c) => c.messageId),
      [trigger.triggerId, trigger.triggerId],
    );

    assert.equal(await extension.openThread!(trigger, "Ticket"), first);
    assert.equal(transport.threadCreates.length, 2);
    await handle.stop();
  });

  it("PM3: two concurrent sends in two threads post once each with their own nonce; one failure leaves the other alone", async () => {
    const transport = createFakeTransport();
    transport.addChannel(THREAD_A, CHANNEL_ID);
    transport.addChannel(THREAD_B, CHANNEL_ID);
    const { extension, handle } = await startOn(transport, createMemoryCursors(), async () => {});

    transport.failNextSend(new Error("send failed"));
    const [one, two] = await Promise.allSettled([
      extension.send(KEY_A, "one", "m1"),
      extension.send(KEY_B, "two", "m2"),
    ]);
    assert.equal(one.status, "rejected");
    assert.equal((one.reason as Error).message, "send failed");
    assert.deepEqual(two, { status: "fulfilled", value: sentEvidence(transport.messagesIn(THREAD_B)[0]!) });
    assert.deepEqual(transport.sends, [{ channelId: THREAD_B, text: "two", nonce: nonceFor("m2") }]);

    const posted = await extension.send(KEY_A, "one", "m1");
    assert.deepEqual(posted, sentEvidence(transport.messagesIn(THREAD_A)[0]!));
    assert.deepEqual(await extension.send(KEY_A, "one", "m1"), posted);
    assert.deepEqual(transport.sends, [
      { channelId: THREAD_B, text: "two", nonce: nonceFor("m2") },
      { channelId: THREAD_A, text: "one", nonce: nonceFor("m1") },
    ]);
    await handle.stop();
  });

  it("PM4: after a restart each Ticket thread is caught up from its own cursor and each message is delivered once", async () => {
    const transport = createFakeTransport();
    transport.addChannel(THREAD_A, CHANNEL_ID);
    transport.addChannel(THREAD_B, CHANNEL_ID);
    const cursors = createMemoryCursors();
    await cursors.seed(SOURCE, KEY_A, "");
    await cursors.seed(SOURCE, KEY_B, "");
    const { delivered, receive } = recorder();

    const first = await startOn(transport, cursors, receive);
    await transport.post(THREAD_A, { content: "a0" });
    const a0b = await transport.post(THREAD_A, { content: "a0b" });
    const b0 = await transport.post(THREAD_B, { content: "b0" });
    await first.handle.stop();

    await transport.post(THREAD_A, { content: "a1" });
    await transport.post(THREAD_B, { content: "b1" });
    await transport.post(THREAD_A, { content: "a2" });

    const readsBefore = transport.historyReads.length;
    const second = await startOn(transport, cursors, receive);
    await second.handle.stop();

    assert.deepEqual(delivered.get(KEY_A), ["a0", "a0b", "a1", "a2"]);
    assert.deepEqual(delivered.get(KEY_B), ["b0", "b1"]);
    const reads = transport.historyReads.slice(readsBefore);
    assert.equal(reads.find((r) => r.channelId === THREAD_A)?.afterId, a0b.id);
    assert.equal(reads.find((r) => r.channelId === THREAD_B)?.afterId, b0.id);
  });
});
