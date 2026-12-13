import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { setImmediate } from "node:timers/promises";
import { entryId, type ExtensionHandle, type Receive, type Trigger } from "@pivot/extension-api";
import { createFakeSourceContext, createMemoryCursors, type MemoryCursors } from "@pivot/extension-api/testing";
import fc from "fast-check";
import { createDiscordMessenger, discordThreadKey } from "../src/index.ts";
import { BOT_ID, CHANNEL_ID, createFakeTransport, TEST_CONFIG, testConfig, type FakeTransport } from "./fake-transport.ts";

// The messenger's own Trigger source is the entry id it is configured with (TEST_CONFIG.entry), not its package's name.
const SOURCE = { entry: entryId(TEST_CONFIG.entry) };

// A second watched channel beside the home one, for the cases where one channel fails and another must not notice.
const EXTRA_ID = "200";

// The fake has no switch for the newest-message read a seed makes, so the test replaces it for one call on one channel.
function failNextNewestRead(transport: FakeTransport, channelId: string): void {
  const read = transport.getMessages.bind(transport);
  let failing = true;
  transport.getMessages = async (id, limit, beforeId) => {
    if (failing && id === channelId) {
      failing = false;
      throw new Error("fake Discord: 500");
    }
    return read(id, limit, beforeId);
  };
}

function catchUpHealth(extension: { health: () => readonly { key: string; status: string; detail?: string }[] }) {
  return extension.health().find((entry) => entry.key === "catch-up")!;
}

// Plays the core: a Trigger moves the cursor only once receive took it.
async function startOn(transport: FakeTransport, cursors: MemoryCursors, receive: Receive, config = testConfig()) {
  const extension = createDiscordMessenger(config, transport);
  const handle = (await extension.start(async (t) => {
    await receive(t);
    cursors.record(t);
  }, createFakeSourceContext({ cursors }))) as ExtensionHandle;
  await extension.whenIdle();
  return { extension, handle };
}

describe("discord messenger catch-up", () => {
  it("seeds an empty channel at 0 and an occupied one at its newest message", async () => {
    const empty = createFakeTransport();
    const c1 = createMemoryCursors();
    await (await startOn(empty, c1, async () => {})).handle.stop();
    assert.equal(c1.get(SOURCE, discordThreadKey(CHANNEL_ID)), "0");

    const busy = createFakeTransport();
    const old = await busy.post(CHANNEL_ID, { content: "old" });
    const c2 = createMemoryCursors();
    const seen: string[] = [];
    await (await startOn(busy, c2, async (t) => void seen.push(t.text))).handle.stop();
    assert.equal(c2.get(SOURCE, discordThreadKey(CHANNEL_ID)), old.id);
    assert.deepEqual(seen, []);
  });

  it("after a restart catches up the channel and a Pivot thread seeded from its start, and the follow-up is addressed", async () => {
    const transport = createFakeTransport();
    const cursors = createMemoryCursors();
    const seen: Trigger[] = [];
    const first = await startOn(transport, cursors, async (t) => void seen.push(t));
    await transport.post(CHANNEL_ID, { content: "ask", mentions: [BOT_ID] });
    const key = await first.extension.openThread!(seen[0]!, "Ticket");
    // The core seeds a new Ticket thread with "" (from the start of the Thread).
    await cursors.seed(SOURCE, key, "");
    await first.handle.stop();

    const threadId = key.slice("discord:".length);
    await transport.post(threadId, { content: "follow-up while down" });
    await transport.post(CHANNEL_ID, { content: "new ask while down", mentions: [BOT_ID] });
    const second = await startOn(transport, cursors, async (t) => void seen.push(t));
    await second.handle.stop();

    const texts = seen.map((t) => t.text);
    assert.deepEqual(texts.slice().sort(), ["ask", "follow-up while down", "new ask while down"].sort());
    const followUp = seen.find((t) => t.text === "follow-up while down")!;
    assert.equal(followUp.threadKeys[0], key);
    // A new extension object has no memory of the thread: the owner id says it is Pivot's.
    assert.equal(followUp.addressed, true);
  });

  it("pages through more than one page up to maxPerThread, then reads the rest in another pass", async () => {
    const transport = createFakeTransport();
    const cursors = createMemoryCursors();
    const seen: string[] = [];
    await (await startOn(transport, cursors, async () => {})).handle.stop();
    for (let i = 0; i < 130; i++) await transport.post(CHANNEL_ID, { content: `m${i}` });
    const readsBefore = transport.historyReads.length;
    await (await startOn(transport, cursors, async (t) => void seen.push(t.text), testConfig({ catchUp: { schedule: queueMicrotask, maxPerThread: 120 } }))).handle.stop();
    assert.equal(seen.length, 130);
    assert.equal(seen[0], "m0");
    assert.equal(seen[119], "m119");
    assert.equal(seen[129], "m129");
    const reads = transport.historyReads.slice(readsBefore).filter((r) => r.channelId === CHANNEL_ID).map((r) => r.limit);
    assert.deepEqual(reads, [100, 20, 100]);
  });

  it("a catch-up cut at maxPerThread holds the channel behind and reads the rest before a live message", async () => {
    const transport = createFakeTransport();
    const cursors = createMemoryCursors();
    const pending: (() => void)[] = [];
    const config = testConfig({ catchUp: { schedule: (fn) => void pending.push(fn), maxPerThread: 4 } });
    await (await startOn(transport, cursors, async () => {}, config)).handle.stop();
    for (let i = 1; i <= 6; i++) await transport.post(CHANNEL_ID, { content: `m${i}`, mentions: [BOT_ID] });
    const seen: string[] = [];
    // Not startOn: its whenIdle waits for the scheduled pass, which this test runs by hand.
    const extension = createDiscordMessenger(config, transport);
    const handle = (await extension.start(async (t) => {
      seen.push(t.text);
      cursors.record(t);
    }, createFakeSourceContext({ cursors }))) as ExtensionHandle;
    assert.deepEqual(seen, ["m1", "m2", "m3", "m4"]);
    assert.equal(extension.health().find((e) => e.key === "catch-up")!.status, "degraded");
    assert.equal(pending.length, 1);
    // Live while the rest is unread: taking it would move the cursor past m5 and m6.
    await transport.post(CHANNEL_ID, { content: "m7", mentions: [BOT_ID] });
    assert.deepEqual(seen, ["m1", "m2", "m3", "m4"]);
    pending.shift()!();
    await extension.whenIdle();
    assert.deepEqual(seen, ["m1", "m2", "m3", "m4", "m5", "m6", "m7"]);
    assert.equal(extension.health().find((e) => e.key === "catch-up")!.status, "ok");
    assert.equal(pending.length, 0);
    await handle.stop();
  });

  // #55: a full pass can consume history without delivering anything to the core.
  for (const rejectFirst of [false, true]) {
    it(rejectFirst ? "retries a failed delivery after skipped history" : "resumes after a full pass of skipped history", async (t) => {
      const transport = createFakeTransport();
      const cursors = createMemoryCursors();
      const key = discordThreadKey(CHANNEL_ID);
      const pending: (() => void)[] = [];
      const config = testConfig({ catchUp: { schedule: (fn) => void pending.push(fn), maxPerThread: 3 } });
      await (await startOn(transport, cursors, async () => {}, config)).handle.stop();
      const author = { id: BOT_ID, name: "Pivot" };
      await transport.post(CHANNEL_ID, { content: "own 1", author });
      const lastSkipped = await transport.post(CHANNEL_ID, { content: "own 2", author });
      const endOfSkipped = rejectFirst ? lastSkipped : await transport.post(CHANNEL_ID, { content: "own 3", author });
      await transport.post(CHANNEL_ID, { content: "first person" });
      const last = await transport.post(CHANNEL_ID, { content: "second person" });
      const attempts: string[] = [];
      let reject = rejectFirst;
      if (rejectFirst) t.mock.method(console, "error", () => {});
      const extension = createDiscordMessenger(config, transport);
      const handle = (await extension.start(async (trigger) => {
        attempts.push(trigger.text);
        if (reject) throw new Error("core unavailable");
        cursors.record(trigger);
      }, createFakeSourceContext({ cursors }))) as ExtensionHandle;
      try {
        assert.deepEqual(attempts, rejectFirst ? ["first person"] : []);
        assert.equal(cursors.get(SOURCE, key), "0");
        assert.equal(pending.length, 1);
        reject = false;
        pending.shift()!();
        // Wait one turn: whenIdle would wait forever if the scan scheduled another retry.
        await setImmediate();
        assert.equal(transport.historyReads.at(-1)?.afterId, endOfSkipped.id);
        assert.deepEqual(attempts, rejectFirst ? ["first person", "first person", "second person"] : ["first person", "second person"]);
        assert.equal(cursors.get(SOURCE, key), last.id);
        assert.equal(pending.length, 0);
        assert.equal(extension.health().find((e) => e.key === "catch-up")!.status, "ok");
      } finally {
        await handle.stop();
      }
    });
  }

  it("skips a thread that is gone and still catches up the rest", async () => {
    const transport = createFakeTransport();
    const cursors = createMemoryCursors();
    await (await startOn(transport, cursors, async () => {})).handle.stop();
    transport.addChannel("777", CHANNEL_ID);
    await cursors.seed(SOURCE, discordThreadKey("777"), "");
    transport.deleteChannel("777");
    await transport.post(CHANNEL_ID, { content: "later" });
    const seen: string[] = [];
    await (await startOn(transport, cursors, async (t) => void seen.push(t.text))).handle.stop();
    assert.deepEqual(seen, ["later"]);
  });

  it("a reconnect catches up what the gateway dropped, once", async () => {
    const transport = createFakeTransport();
    const cursors = createMemoryCursors();
    const seen: string[] = [];
    const { extension, handle } = await startOn(transport, cursors, async (t) => void seen.push(t.text));
    transport.dropGatewayEvents(true);
    transport.handlers!.connection("error", "reset");
    await transport.post(CHANNEL_ID, { content: "dropped" });
    transport.dropGatewayEvents(false);
    transport.handlers!.connection("connected");
    await extension.whenIdle();
    transport.handlers!.connection("connected");
    await extension.whenIdle();
    await handle.stop();
    assert.deepEqual(seen, ["dropped"]);
  });

  it("pin: health() moves catch-up to degraded on a failed history read and back to ok once the retry succeeds", async () => {
    const transport = createFakeTransport();
    const cursors = createMemoryCursors();
    const pending: (() => void)[] = [];
    const config = testConfig({ catchUp: { schedule: (fn) => void pending.push(fn) } });
    const seen: string[] = [];
    const original = console.error;
    console.error = () => {};
    try {
      const first = await startOn(transport, cursors, async (t) => void seen.push(t.text), config);
      await first.handle.stop();

      await transport.post(CHANNEL_ID, { content: "m1" });
      transport.failNextHistory(new Error("fake Discord: 500"));
      // Not startOn: its whenIdle waits for the scheduled retry, which this test runs by hand.
      const extension = createDiscordMessenger(config, transport);
      const handle = (await extension.start(async (t) => {
        seen.push(t.text);
        cursors.record(t);
      }, createFakeSourceContext({ cursors }))) as ExtensionHandle;
      assert.equal(extension.health().find((e) => e.key === "catch-up")!.status, "degraded");
      assert.equal(pending.length, 1);
      pending.shift()!();
      await extension.whenIdle();
      assert.deepEqual(seen, ["m1"]);
      assert.equal(extension.health().find((e) => e.key === "catch-up")!.status, "ok");
      await handle.stop();
    } finally {
      console.error = original;
    }
  });

  it("a stale seed retry cannot block catch-up of a rejected first live message", async (t) => {
    t.mock.method(console, "error", () => {});
    const transport = createFakeTransport();
    const cursors = createMemoryCursors();
    const pending: (() => void)[] = [];
    const config = testConfig({ catchUp: { schedule: (fn) => void pending.push(fn) } });
    const extension = createDiscordMessenger(config, transport);
    const attempts: string[] = [];
    await transport.post(CHANNEL_ID, { content: "old history" });
    failNextNewestRead(transport, CHANNEL_ID);
    const handle = (await extension.start(async (trigger) => {
      attempts.push(trigger.text);
      if (attempts.length === 1) throw new Error("core unavailable");
      cursors.record(trigger);
    }, createFakeSourceContext({ cursors }))) as ExtensionHandle;
    try {
      const live = await transport.post(CHANNEL_ID, { content: "first live" });
      assert.deepEqual(attempts, ["first live"]);
      assert.equal(catchUpHealth(extension).detail, "1 thread(s) behind");
      assert.equal(pending.length, 2);

      failNextNewestRead(transport, CHANNEL_ID);
      pending.shift()!(); // seed
      pending.shift()!(); // catch-up
      await setImmediate();
      assert.deepEqual(attempts, ["first live", "first live"]);
      assert.equal(cursors.get(SOURCE, discordThreadKey(CHANNEL_ID)), live.id);
      assert.equal(catchUpHealth(extension).status, "ok");
      assert.equal(catchUpHealth(extension).detail, "caught up");
      assert.equal(pending.length, 0);
    } finally {
      await handle.stop();
    }
  });

  // #516: the newest-message read that seeds a channel is what keeps its pre-start history out. A failed seed used to
  // abort the whole startup job, so the remaining channels were never seeded, no channel caught up, and health said
  // caught up. The failed channel now stays pending on its own retry, and a channel that already has a cursor replays.
  it("pin: a failed seed leaves its channel pending and a channel with a cursor catches up", async (t) => {
    t.mock.method(console, "error", () => {});
    const transport = createFakeTransport();
    transport.addChannel(EXTRA_ID);
    const cursors = createMemoryCursors();
    const pending: (() => void)[] = [];
    const config = testConfig({ extraChannelIds: [EXTRA_ID], catchUp: { schedule: (fn) => void pending.push(fn) } });
    await transport.post(CHANNEL_ID, { content: "before Pivot watched" });
    await cursors.seed(SOURCE, discordThreadKey(EXTRA_ID), "0");
    await transport.post(EXTRA_ID, { content: "b0" });
    failNextNewestRead(transport, CHANNEL_ID);
    const seen: string[] = [];
    // Not startOn: its whenIdle waits for the seed retry, which this test runs by hand.
    const extension = createDiscordMessenger(config, transport);
    const handle = (await extension.start(async (trigger) => {
      seen.push(trigger.text);
      cursors.record(trigger);
    }, createFakeSourceContext({ cursors }))) as ExtensionHandle;
    try {
      // The channel with a stored cursor is not held back by the other one's failed seed.
      assert.deepEqual(seen, ["b0"]);
      assert.equal(cursors.get(SOURCE, discordThreadKey(CHANNEL_ID)), undefined);
      assert.equal(catchUpHealth(extension).status, "degraded");
      assert.ok(catchUpHealth(extension).detail?.includes(`not seeded: ${CHANNEL_ID}`), catchUpHealth(extension).detail);
      assert.equal(pending.length, 1);

      // A live message while the baseline is missing becomes that baseline: it is taken now, and the history from
      // before it stays out.
      const adopted = await transport.post(CHANNEL_ID, { content: "while the baseline is missing" });
      assert.deepEqual(seen, ["b0", "while the baseline is missing"]);
      assert.equal(cursors.get(SOURCE, discordThreadKey(CHANNEL_ID)), adopted.id);
      assert.equal(catchUpHealth(extension).status, "ok");

      // The retry still fires, finds the baseline recorded, and writes nothing over it.
      pending.shift()!();
      await extension.whenIdle();
      assert.equal(cursors.get(SOURCE, discordThreadKey(CHANNEL_ID)), adopted.id);
      assert.deepEqual(seen, ["b0", "while the baseline is missing"]);
      assert.equal(catchUpHealth(extension).status, "ok");
      assert.equal(catchUpHealth(extension).detail, "caught up");
      assert.equal(pending.length, 0);

      // With a baseline in hand the channel takes its live messages like any other.
      await transport.post(CHANNEL_ID, { content: "after the baseline" });
      assert.deepEqual(seen, ["b0", "while the baseline is missing", "after the baseline"]);
    } finally {
      await handle.stop();
    }
  });

  // #516: once the retried baseline lands, the channel that was pending takes part in catch-up like any other.
  it("pin: after the failed seed is retried, a reconnect catches up both channels", async (t) => {
    t.mock.method(console, "error", () => {});
    const transport = createFakeTransport();
    transport.addChannel(EXTRA_ID);
    const cursors = createMemoryCursors();
    const pending: (() => void)[] = [];
    const config = testConfig({ extraChannelIds: [EXTRA_ID], catchUp: { schedule: (fn) => void pending.push(fn) } });
    const old = await transport.post(CHANNEL_ID, { content: "before Pivot watched" });
    await cursors.seed(SOURCE, discordThreadKey(EXTRA_ID), "0");
    await transport.post(EXTRA_ID, { content: "b0" });
    failNextNewestRead(transport, CHANNEL_ID);
    const seen: string[] = [];
    const extension = createDiscordMessenger(config, transport);
    const handle = (await extension.start(async (trigger) => {
      seen.push(trigger.text);
      cursors.record(trigger);
    }, createFakeSourceContext({ cursors }))) as ExtensionHandle;
    try {
      assert.equal(cursors.get(SOURCE, discordThreadKey(CHANNEL_ID)), undefined);
      assert.equal(pending.length, 1);
      pending.shift()!();
      await extension.whenIdle();
      assert.equal(cursors.get(SOURCE, discordThreadKey(CHANNEL_ID)), old.id);
      assert.equal(catchUpHealth(extension).status, "ok");

      transport.dropGatewayEvents(true);
      transport.handlers!.connection("disconnected");
      await transport.post(CHANNEL_ID, { content: "a1" });
      await transport.post(EXTRA_ID, { content: "b1" });
      transport.dropGatewayEvents(false);
      transport.handlers!.connection("connected");
      await extension.whenIdle();
      assert.deepEqual([...seen].sort(), ["a1", "b0", "b1"]);
      assert.equal(catchUpHealth(extension).status, "ok");
    } finally {
      await handle.stop();
    }
  });

  // A channel that is gone has no history to keep out: the seed is dropped instead of asking Discord again forever, and
  // the channel beside it still catches up in the same startup pass.
  it("pin: a gone channel is not seeded or retried, and the channel beside it still catches up", async (t) => {
    t.mock.method(console, "error", () => {});
    const transport = createFakeTransport();
    transport.addChannel(EXTRA_ID);
    const cursors = createMemoryCursors();
    const pending: (() => void)[] = [];
    await cursors.seed(SOURCE, discordThreadKey(EXTRA_ID), "0");
    await transport.post(EXTRA_ID, { content: "b0" });
    transport.deleteChannel(CHANNEL_ID);
    const seen: string[] = [];
    const config = testConfig({ extraChannelIds: [EXTRA_ID], catchUp: { schedule: (fn) => void pending.push(fn) } });
    const extension = createDiscordMessenger(config, transport);
    const handle = (await extension.start(async (trigger) => {
      seen.push(trigger.text);
      cursors.record(trigger);
    }, createFakeSourceContext({ cursors }))) as ExtensionHandle;
    try {
      assert.deepEqual(seen, ["b0"]);
      assert.equal(cursors.get(SOURCE, discordThreadKey(CHANNEL_ID)), undefined);
      assert.deepEqual(pending, []);
      assert.equal(catchUpHealth(extension).status, "ok");
    } finally {
      await handle.stop();
    }
  });

  // A channel deleted between the failed seed and its retry has nothing left to fix: it must stop reading as pending,
  // or health says degraded for the life of the process.
  it("pin: a channel deleted before its baseline retry stops being pending", async (t) => {
    t.mock.method(console, "error", () => {});
    const transport = createFakeTransport();
    const cursors = createMemoryCursors();
    const pending: (() => void)[] = [];
    const config = testConfig({ catchUp: { schedule: (fn) => void pending.push(fn) } });
    failNextNewestRead(transport, CHANNEL_ID);
    const extension = createDiscordMessenger(config, transport);
    const handle = (await extension.start(async () => {}, createFakeSourceContext({ cursors }))) as ExtensionHandle;
    try {
      assert.equal(catchUpHealth(extension).status, "degraded");
      assert.equal(pending.length, 1);

      transport.deleteChannel(CHANNEL_ID);
      pending.shift()!();
      await extension.whenIdle();
      assert.equal(catchUpHealth(extension).status, "ok");
      assert.deepEqual(pending, []);
    } finally {
      await handle.stop();
    }
  });

  // A cursor that exists is a baseline, whoever wrote it: a channel left waiting by a seed whose write landed anyway
  // must not keep waiting, or it would stay out of catch-up.
  it("pin: a stored cursor clears a channel left waiting for its baseline", async (t) => {
    t.mock.method(console, "error", () => {});
    const transport = createFakeTransport();
    const cursors = createMemoryCursors();
    const pending: (() => void)[] = [];
    const config = testConfig({ catchUp: { schedule: (fn) => void pending.push(fn) } });
    failNextNewestRead(transport, CHANNEL_ID);
    const extension = createDiscordMessenger(config, transport);
    const first = (await extension.start(async () => {}, createFakeSourceContext({ cursors }))) as ExtensionHandle;
    assert.equal(catchUpHealth(extension).status, "degraded");
    await first.stop();

    // The write landed although the call reported an error, and the retry the first start scheduled runs against a
    // stopped receiver.
    await cursors.seed(SOURCE, discordThreadKey(CHANNEL_ID), "0");
    for (const retry of pending.splice(0)) retry();

    const seen: string[] = [];
    const second = (await extension.start(async (trigger) => void seen.push(trigger.text), createFakeSourceContext({ cursors }))) as ExtensionHandle;
    try {
      assert.equal(catchUpHealth(extension).status, "ok");
      await transport.post(CHANNEL_ID, { content: "m1" });
      assert.deepEqual(seen, ["m1"]);
    } finally {
      await second.stop();
    }
  });

  it("a rejected message holds its thread behind until it is taken, then later ones follow in order", async () => {
    const transport = createFakeTransport();
    const cursors = createMemoryCursors();
    // A retry scheduled by the test itself: the thread stays behind until the test fires it.
    const pending: (() => void)[] = [];
    const config = testConfig({ catchUp: { schedule: (fn) => void pending.push(fn) } });
    const taken: string[] = [];
    let fail = true;
    const errors: unknown[] = [];
    const original = console.error;
    console.error = (...args: unknown[]) => void errors.push(args);
    try {
      const { extension, handle } = await startOn(transport, cursors, async (t) => {
        if (fail && t.text === "m1") throw new Error("core unavailable");
        taken.push(t.text);
      }, config);
      await transport.post(CHANNEL_ID, { content: "m1" });
      await transport.post(CHANNEL_ID, { content: "m2" });
      assert.deepEqual(taken, []);
      assert.equal(extension.health().find((e) => e.key === "catch-up")!.status, "degraded");
      fail = false;
      assert.equal(pending.length, 1);
      pending.shift()!();
      await extension.whenIdle();
      assert.deepEqual(taken, ["m1", "m2"]);
      assert.equal(extension.health().find((e) => e.key === "catch-up")!.status, "ok");
      await handle.stop();
    } finally {
      console.error = original;
    }
    assert.equal(errors.length, 1);
  });

  it("a failed channel lookup holds a live message's thread behind instead of dropping it", async () => {
    const transport = createFakeTransport();
    transport.addChannel("500", CHANNEL_ID);
    const cursors = createMemoryCursors();
    const pending: (() => void)[] = [];
    const config = testConfig({ catchUp: { schedule: (fn) => void pending.push(fn) } });
    const taken: string[] = [];
    const errors: unknown[] = [];
    const original = console.error;
    console.error = (...args: unknown[]) => void errors.push(args);
    try {
      const { extension, handle } = await startOn(transport, cursors, async (t) => void taken.push(t.text), config);
      transport.failNextChannelLookup("500", new Error("fake Discord: 500"));
      await transport.post("500", { content: "m1" });
      await transport.post("500", { content: "m2" });
      assert.deepEqual(taken, []);
      assert.equal(extension.health().find((e) => e.key === "catch-up")!.status, "degraded");
      assert.equal(pending.length, 1);
      pending.shift()!();
      await extension.whenIdle();
      assert.deepEqual(taken, ["m1", "m2"]);
      assert.equal(extension.health().find((e) => e.key === "catch-up")!.status, "ok");
      await handle.stop();
    } finally {
      console.error = original;
    }
    assert.equal(errors.length, 1);
  });

  it("a failed channel lookup during catch-up holds that thread behind and still catches up the rest", async () => {
    const transport = createFakeTransport();
    transport.addChannel("500", CHANNEL_ID);
    transport.addChannel("600", CHANNEL_ID);
    const cursors = createMemoryCursors();
    const seen: string[] = [];
    const first = await startOn(transport, cursors, async (t) => void seen.push(t.text));
    await transport.post("500", { content: "a0" });
    await transport.post("600", { content: "b0" });
    await first.handle.stop();

    await transport.post("500", { content: "a1" });
    await transport.post("600", { content: "b1" });
    await transport.post(CHANNEL_ID, { content: "top", mentions: [BOT_ID] });
    transport.failNextChannelLookup("500", new Error("fake Discord: 500"));
    const pending: (() => void)[] = [];
    const config = testConfig({ catchUp: { schedule: (fn) => void pending.push(fn) } });
    const errors: unknown[] = [];
    const original = console.error;
    console.error = (...args: unknown[]) => void errors.push(args);
    try {
      // Not startOn: its whenIdle waits for the scheduled retry, which this test runs by hand.
      const extension = createDiscordMessenger(config, transport);
      const handle = (await extension.start(async (t) => {
        seen.push(t.text);
        cursors.record(t);
      }, createFakeSourceContext({ cursors }))) as ExtensionHandle;
      assert.deepEqual([...seen].sort(), ["a0", "b0", "b1", "top"]);
      assert.equal(extension.health().find((e) => e.key === "catch-up")!.status, "degraded");
      assert.equal(pending.length, 1);
      pending.shift()!();
      await extension.whenIdle();
      assert.equal(seen.at(-1), "a1");
      assert.equal(extension.health().find((e) => e.key === "catch-up")!.status, "ok");
      await handle.stop();
    } finally {
      console.error = original;
    }
    assert.equal(errors.length, 1);
  });

  it("14e94ec7: lookup failures hold only their own Threads behind until retry", async (t) => {
    t.mock.method(console, "error", () => {});
    const property = fc.asyncProperty(
      fc.array(fc.record({ messages: fc.integer({ min: 1, max: 5 }), fails: fc.boolean() }), { minLength: 2, maxLength: 5 }),
      async (threads) => {
        const transport = createFakeTransport();
        const cursors = createMemoryCursors();
        const seen = new Map<string, string[]>();
        const first = await startOn(transport, cursors, async () => {});
        try {
          for (const index of threads.keys()) {
            const id = String(500 + index);
            transport.addChannel(id, CHANNEL_ID);
            await transport.post(id, { content: "seed" });
          }
        } finally {
          await first.handle.stop();
        }

        const backlog = new Map<string, string[]>();
        for (const [index, { messages, fails }] of threads.entries()) {
          const id = String(500 + index);
          const texts = Array.from({ length: messages }, (_, offset) => `${id}:${offset}`);
          for (const text of texts) await transport.post(id, { content: text });
          backlog.set(discordThreadKey(id), texts);
          if (fails) transport.failNextChannelLookup(id, new Error("channel lookup failed"));
        }

        const pending: (() => void)[] = [];
        const extension = createDiscordMessenger(testConfig({ catchUp: { schedule: (fn) => void pending.push(fn) } }), transport);
        const handle = (await extension.start(async (trigger) => {
          const key = trigger.threadKeys[0]!;
          seen.set(key, [...(seen.get(key) ?? []), trigger.text]);
          cursors.record(trigger);
        }, createFakeSourceContext({ cursors }))) as ExtensionHandle;
        try {
          const ready = new Map([...backlog].filter((_, index) => !threads[index]!.fails));
          assert.deepEqual(seen, ready);
          for (const retry of pending.splice(0)) retry();
          assert.deepEqual(pending, []);
          await extension.whenIdle();
          assert.deepEqual(seen, backlog);
        } finally {
          await handle.stop();
        }
      },
    );
    await fc.assert(property, { seed: 149470, examples: [[[{ messages: 2, fails: true }, { messages: 1, fails: false }]]] });
  });
});
