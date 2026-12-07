// A Ticket's start (#94, and Kade's call that the core never writes into a person's thread on Main's behalf). Creating a
// Ticket posts nothing; Main learns in the same turn, from create_ticket's own result, which thread opened, and its reply
// there is the first message the person sees. Only when nothing at all reaches that thread does the core send one held,
// fact-only line, after OPEN_NOTICE_DELAY_MS.
import assert from "node:assert/strict";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";
import { MemoryStorage } from "@earendil-works/pi-durable/storage/memory";
import { createFakeExecutor, createFakeMessenger } from "@pivot/extension-api/testing";
import { openingMessageId, ticketIdOf } from "../src/ids.ts";
import type { PivotEvent } from "../src/index.ts";
import { watchdogReaderOf } from "../src/watchdogs.ts";
import { call, deferred, observedTelemetry, openedIn, parseCreateResult, parseTrigger, say, scripted, SOURCE, startPivot, withPivot, withTimeout } from "./kit.ts";
import { crashAt, fell, shield } from "./recovery-kit.ts";

const OPTIONS = { timeout: 30_000 };
const START = "started on it";

// Main answers in the new thread from the tool result, or stays silent: the two runs the safety net tells apart.
function mainThat(answers: boolean) {
  return scripted((last) => {
    const opened = openedIn(last);
    if (opened) return answers ? call("reply", { threadKey: opened.thread, text: START }) : say("");
    if (last.role === "toolResult") return say("");
    const trigger = parseTrigger(last.text);
    if (trigger) return call("create_ticket", { triggerRef: trigger.ref, brief: "Write the example" });
    return say("");
  });
}

test("TS1: create_ticket's result tells Main the ticket, its title and its empty thread, and asks for a reply there", OPTIONS, async () => {
  const main = mainThat(false);
  await withPivot({ main, executor: createFakeExecutor() }, async ({ messenger, probe }) => {
    await messenger.emit({ text: "Write the example" });
    await probe.mainIdle();
    const [opened] = messenger.openedThreads;
    assert.ok(opened);
    const result = main.conversations.flat().find((entry) => entry.role === "toolResult" && parseCreateResult(entry.text) !== undefined);
    assert.ok(result, "the tool result reached Main in the same turn");
    const parsed = parseCreateResult(result.text)!;
    assert.equal(parsed.thread, opened.threadKey, "it names the thread the messenger opened");
    assert.match(result.text, /title "Write the example"/, "and the title");
    assert.ok(result.text.includes(`\nnext: Reply in thread ${opened.threadKey} now`), "and asks Main to answer there");
    // Nothing about a start notice anywhere Main reads it: the core posts none.
    for (const entry of main.conversations.flat()) assert.doesNotMatch(entry.text, /start notice/i);
    assert.deepEqual(messenger.sent, [], "creating a Ticket posted nothing");
  });
});

test("TS2: Main's own reply is the thread's first message, and the core's held line is dropped unsent", OPTIONS, async () => {
  const main = mainThat(true);
  await withPivot({ main, executor: createFakeExecutor(), openNoticeDelayMs: 0 }, async ({ core, messenger, probe }) => {
    const trigger = await messenger.emit({ text: "Write the example" });
    await probe.mainIdle();
    const thread = messenger.openedThreads[0]!.threadKey;
    await probe.sweepOutbox();
    assert.deepEqual(messenger.posts(thread).map((post) => post.text), [START], "only Main's line, never a core one");
    const held = await core.read({ kind: "receipt", messageId: openingMessageId(ticketIdOf(SOURCE, trigger.triggerId, 0)) });
    assert.equal(held?.status, "gone", "the held line ended without being sent");
  });
});

test("TS3: a thread nobody wrote in gets one fact-only line after the delay, once, and the host hears why", OPTIONS, async () => {
  const events: PivotEvent[] = [];
  const main = mainThat(false);
  await withPivot({ main, executor: createFakeExecutor(), openNoticeDelayMs: 0, onEvent: (event) => events.push(event) }, async ({ messenger, probe }) => {
    const trigger = await messenger.emit({ text: "Write the example" });
    await probe.mainIdle();
    const thread = messenger.openedThreads[0]!.threadKey;
    const ticketId = ticketIdOf(SOURCE, trigger.triggerId, 0);
    assert.deepEqual(messenger.posts(thread), [], "nothing before the sweep");
    await probe.sweepOutbox();
    await probe.sweepOutbox();
    const posts = messenger.posts(thread);
    assert.equal(posts.length, 1, "exactly one line, and a second sweep sends nothing more");
    assert.equal(posts[0]!.messageId, openingMessageId(ticketId));
    assert.ok(posts[0]!.text.includes(ticketId), "it carries the Ticket's id: the one fact the person is missing");
    assert.deepEqual(
      events.filter((event) => event.kind === "ticket-unanswered"),
      [{ kind: "ticket-unanswered", ticketId, threadKey: thread }],
      "the lifecycle says Main's run left the thread silent",
    );
  });
});

test("a sent fallback reaches Watchdog without platform ordering evidence", OPTIONS, async () => {
  const messenger = createFakeMessenger();
  const send = messenger.send.bind(messenger);
  messenger.latestPost = async () => undefined;
  messenger.send = async (...args) => {
    const result = await send(...args);
    return typeof result === "string" ? result : result.status;
  };
  await withPivot({ main: mainThat(false), executor: createFakeExecutor(), messenger, openNoticeDelayMs: 0 }, async ({ core, probe }) => {
    const trigger = await messenger.emit({ text: "Write the example" });
    await probe.mainIdle();
    const ticketId = ticketIdOf(SOURCE, trigger.triggerId, 0);
    const snapshot = async () => (await watchdogReaderOf(core).openTickets()).find((ticket) => ticket.ticketId === ticketId);
    assert.ok(await snapshot());
    assert.equal((await snapshot())?.openingFallbackSent, undefined);
    await probe.sweepOutbox();
    assert.equal((await snapshot())?.openingAfter, undefined);
    assert.equal((await snapshot())?.openingFallbackSent, true);
  });
});

test("TS4: inside the delay the held line waits; it never goes out before Main had its chance", OPTIONS, async () => {
  const main = mainThat(false);
  await withPivot({ main, executor: createFakeExecutor(), openNoticeDelayMs: 3_600_000 }, async ({ messenger, probe }) => {
    await messenger.emit({ text: "Write the example" });
    await probe.mainIdle();
    await probe.sweepOutbox();
    assert.deepEqual(messenger.sent, [], "a silent thread inside the delay stays silent");
  });
});

for (const lostConfirmation of [false, true]) {
test(`TS5: fallback waits for Main's in-flight reply (confirmation lost: ${lostConfirmation})`, OPTIONS, async () => {
  const messenger = createFakeMessenger();
  const mainSending = deferred();
  const releaseMain = deferred();
  const telemetry = observedTelemetry();
  const events: PivotEvent[] = [];
  let clock = 1_000;
  let firstAttempt = true;
  const send = messenger.send.bind(messenger);
  messenger.send = async (thread, text, messageId, attempt) => {
    const result = await send(thread, text, messageId, attempt);
    if (text === START && firstAttempt) {
      firstAttempt = false;
      mainSending.resolve();
      await releaseMain.promise;
      if (lostConfirmation) throw new Error("confirmation lost after posting");
    }
    return result;
  };
  const config = { main: mainThat(true), executor: createFakeExecutor(), messenger, openNoticeDelayMs: 0, outboxSweepMs: 0 };
  await withPivot({ ...config, now: () => clock, telemetry, onEvent: (event) => events.push(event) }, async ({ core, probe }) => {
    await telemetry.waitEnded("pivot.recovery.outbox");
    const trigger = await messenger.emit({ text: "Write the example" });
    await withTimeout(mainSending.promise, "Main to enter Channel.send");
    const messageId = openingMessageId(ticketIdOf(SOURCE, trigger.triggerId, 0));
    let waiting = true;
    const sweep = probe.sweepOutbox();
    try {
      await withTimeout((async () => {
        while (waiting && !(await probe.pendingReceipts()).includes(messageId)) await setImmediate();
      })(), "the sweep to queue the opening while Main is sending");
    } finally {
      waiting = false;
      releaseMain.resolve();
      await sweep;
    }
    await probe.mainIdle();
    if (lostConfirmation) {
      assert.equal((await core.read({ kind: "receipt", messageId }))?.status, "pending");
      clock += 60_000;
      await probe.sweepOutbox();
    }
    assert.deepEqual(messenger.posts(messenger.openedThreads[0]!.threadKey).map((post) => post.text), [START]);
    const opening = await core.read({ kind: "receipt", messageId });
    assert.equal(opening?.status, "gone");
    assert.equal(opening?.attempts, 0, "Main's confirmation preempted the first fallback attempt");
    assert.deepEqual(await probe.pendingReceipts(), []);
    assert.deepEqual(events.filter((event) => event.kind === "ticket-unanswered"), []);
  });
});
}

for (const attempts of [1, 8]) {
  test(`TS6: after ${attempts} failed opening attempt(s), Main's reply suppresses the opening`, OPTIONS, async () => {
    let clock = 1_000;
    const messenger = createFakeMessenger({ now: () => clock });
    const events: PivotEvent[] = [];
    await withPivot({
      main: mainThat(false), executor: createFakeExecutor(), messenger, openNoticeDelayMs: 0, outboxSweepMs: 0,
      now: () => clock, onEvent: (event) => events.push(event),
    }, async ({ core, probe }) => {
      const trigger = await messenger.emit({ text: "Write the example" });
      await probe.mainIdle();
      const threadKey = messenger.openedThreads[0]!.threadKey;
      const ticketId = ticketIdOf(SOURCE, trigger.triggerId, 0);
      const messageId = openingMessageId(ticketId);
      messenger.failNextSends(attempts);
      for (let count = 0; count < attempts; count += 1) {
        await probe.sweepOutbox();
        clock += 600_000;
      }
      assert.deepEqual(await probe.pendingReceipts(), [messageId]);
      assert.equal((await core.read({ kind: "receipt", messageId }))?.attempts, attempts);
      assert.equal((await core.reply({ threadKey, text: START, idempotencyKey: "late-main" })).receipt.status, "sent");
      const confirmedAt = clock;
      clock += 600_000;
      await probe.sweepOutbox();
      const opening = await core.read({ kind: "receipt", messageId });
      assert.equal(opening?.status, "gone", "a superseded opening is not a lost reply, even at the attempt limit");
      assert.equal(opening?.attempts, attempts, "no further attempt, not even a Channel dedupe lookup");
      assert.deepEqual(messenger.posts(threadKey).map((post) => post.text), [START]);
      assert.deepEqual(await probe.pendingReceipts(), []);
      assert.equal((await core.read({ kind: "thread", threadKey }))?.lastMessageAt, confirmedAt);
      assert.deepEqual(events.filter((event) => event.kind === "ticket-unanswered"), [{ kind: "ticket-unanswered", ticketId, threadKey }]);
    });
  });
}

test("TS7: a still-silent opening dedupes from its original attempt after a crash", OPTIONS, async () => {
  const base = new MemoryStorage();
  const crash = crashAt("outbox.after-send");
  let clock = 1_000;
  const messenger = createFakeMessenger({ now: () => clock });
  const config = { main: mainThat(false), executor: createFakeExecutor(), openNoticeDelayMs: 0, outboxSweepMs: 0, now: () => clock };
  const first = await startPivot({ ...config, messenger, storage: crash.wrap(base), testHooks: crash.hooks });
  const trigger = await messenger.emit({ text: "Write the example" });
  await first.probe.mainIdle();
  const threadKey = messenger.openedThreads[0]!.threadKey;
  const ticketId = ticketIdOf(SOURCE, trigger.triggerId, 0);
  const messageId = openingMessageId(ticketId);
  const attemptedAt = clock;
  void first.probe.sweepOutbox().catch(() => undefined);
  await fell(first, crash);
  assert.deepEqual(messenger.posts(threadKey).map((post) => post.messageId), [messageId]);

  clock += 600_000;
  const platform = messenger.restart();
  const send = platform.send.bind(platform);
  const attempts: (number | undefined)[] = [];
  platform.send = async (thread, text, id, attempt) => {
    if (id === messageId) attempts.push(attempt?.earlierAttemptAt);
    return send(thread, text, id, attempt);
  };
  const confirmed = deferred();
  await withPivot({
    ...config, messenger: platform, storage: shield(base),
    onEvent: (event) => {
      if (event.kind === "receipt" && event.messageId === messageId && event.result === "sent") confirmed.resolve();
    },
  }, async ({ core, probe }) => {
    await withTimeout(confirmed.promise, "Recovery to confirm the opening");
    assert.deepEqual(attempts, [attemptedAt]);
    assert.deepEqual(platform.posts(threadKey).map((post) => post.messageId), [messageId]);
    assert.equal((await core.read({ kind: "receipt", messageId }))?.attempts, 2);
    assert.deepEqual(await probe.pendingReceipts(), []);
  });
});

test("TS8: a Channel's gone reply does not mark the Thread heard or suppress the opening", OPTIONS, async () => {
  const messenger = createFakeMessenger();
  const send = messenger.send.bind(messenger);
  messenger.send = async (thread, text, id, attempt) => text === START ? "gone" : send(thread, text, id, attempt);
  await withPivot({ main: mainThat(true), executor: createFakeExecutor(), messenger, openNoticeDelayMs: 0 }, async ({ core, probe }) => {
    const trigger = await messenger.emit({ text: "Write the example" });
    await probe.mainIdle();
    const threadKey = messenger.openedThreads[0]!.threadKey;
    assert.equal((await core.read({ kind: "thread", threadKey }))?.lastMessageAt, 0);
    await probe.sweepOutbox();
    assert.deepEqual(messenger.posts(threadKey).map((post) => post.messageId), [openingMessageId(ticketIdOf(SOURCE, trigger.triggerId, 0))]);
  });
});

test("TS9: Recovery confirms a landed Main reply before considering the opening", OPTIONS, async () => {
  const base = new MemoryStorage();
  const crash = crashAt("outbox.after-send");
  let clock = 1_000;
  const messenger = createFakeMessenger({ now: () => clock });
  const config = { main: mainThat(true), executor: createFakeExecutor(), outboxSweepMs: 0, now: () => clock };
  const first = await startPivot({ ...config, messenger, storage: crash.wrap(base), testHooks: crash.hooks });
  const trigger = await messenger.emit({ text: "Write the example" });
  await fell(first, crash);
  const threadKey = messenger.openedThreads[0]!.threadKey;
  const reply = await messenger.latestPost?.(threadKey);
  assert.ok(reply);
  assert.deepEqual(messenger.posts(threadKey).map((post) => post.text), [START]);

  clock += 600_000;
  const platform = messenger.restart();
  const telemetry = observedTelemetry();
  await withPivot({ ...config, messenger: platform, telemetry, storage: shield(base) }, async ({ core, probe }) => {
    await telemetry.waitEnded("pivot.recovery.outbox");
    await probe.mainIdle();
    const thread = await core.read({ kind: "thread", threadKey });
    assert.equal(thread?.lastMessageOrder, reply.order);
    assert.equal(thread?.lastMessageAt, reply.postedAt);
    const messageId = openingMessageId(ticketIdOf(SOURCE, trigger.triggerId, 0));
    const opening = await core.read({ kind: "receipt", messageId });
    assert.equal(opening?.status, "gone");
    assert.equal(opening?.attempts, 0);
    assert.deepEqual(platform.posts(threadKey).map((post) => post.text), [START]);
  });
});

test("Recovery confirms the last attempt's post before releasing the held opening", OPTIONS, async () => {
  const base = new MemoryStorage();
  const crash = crashAt("outbox.after-send", 8);
  let clock = 1_000;
  const messenger = createFakeMessenger({ now: () => clock });
  const config = { main: mainThat(true), executor: createFakeExecutor(), outboxSweepMs: 0, now: () => clock };
  const first = await startPivot({ ...config, messenger, storage: crash.wrap(base), testHooks: crash.hooks });
  messenger.failNextSends(7);
  const trigger = await messenger.emit({ text: "Write the example" });
  await first.probe.mainIdle();
  const threadKey = messenger.openedThreads[0]!.threadKey;
  const [messageId] = await first.probe.pendingReceipts();
  assert.ok(messageId);
  for (let attempt = 2; attempt <= 7; attempt++) {
    clock += 600_000;
    await first.probe.sweepOutbox();
  }
  assert.equal((await first.core.read({ kind: "receipt", messageId }))?.attempts, 7);
  assert.deepEqual(messenger.posts(threadKey), [], "the first seven attempts posted nothing");

  clock += 600_000;
  void first.probe.sweepOutbox().catch(() => undefined);
  await fell(first, crash);
  const post = await messenger.latestPost?.(threadKey);
  assert.ok(post);
  assert.deepEqual(messenger.posts(threadKey).map((entry) => entry.text), [START]);

  const platform = messenger.restart();
  const telemetry = observedTelemetry();
  await withPivot({ ...config, messenger: platform, telemetry, storage: shield(base) }, async ({ core, probe }) => {
    await telemetry.waitEnded("pivot.recovery.outbox");
    const receipt = await core.read({ kind: "receipt", messageId });
    assert.equal(receipt?.status, "sent", "the eighth attempt landed even though its confirmation was lost");
    assert.equal(receipt?.attempts, 8);
    assert.equal(receipt?.lastError, undefined);
    const thread = await core.read({ kind: "thread", threadKey });
    assert.equal(thread?.lastMessageOrder, post.order);
    assert.equal(thread?.lastMessageAt, post.postedAt);
    const opening = await core.read({ kind: "receipt", messageId: openingMessageId(ticketIdOf(SOURCE, trigger.triggerId, 0)) });
    assert.equal(opening?.status, "gone");
    assert.equal(opening?.attempts, 0);
    await probe.sweepOutbox();
    assert.deepEqual(platform.posts(threadKey).map((entry) => entry.text), [START]);
  });
});

for (const mode of ["confirmed", "reconfirmed", "unknown"] as const) {
  test(`a previous post does not settle a new Ticket in the same thread (${mode})`, OPTIONS, async () => {
    let clock = 1_000;
    const messenger = createFakeMessenger({ openThreads: false, now: () => clock });
    const send = messenger.send.bind(messenger);
    let lostConfirmation = mode === "reconfirmed";
    messenger.send = async (...args) => {
      const result = await send(...args);
      if (lostConfirmation) {
        lostConfirmation = false;
        throw new Error("confirmation lost after posting");
      }
      return mode === "unknown" && typeof result !== "string" ? result.status : result;
    };
    await withPivot({
      main: scripted(() => say("")), executor: createFakeExecutor(), messenger, now: () => clock,
      openNoticeDelayMs: 0, outboxSweepMs: 0,
    }, async ({ core, probe }) => {
      const thread = messenger.channel;
      const trigger = await messenger.emit({ text: "Write the example" });
      await probe.mainIdle();
      const previous = await core.reply({ threadKey: thread, text: "Earlier answer", idempotencyKey: "earlier" });
      assert.equal(previous.receipt.status, mode === "reconfirmed" ? "pending" : "sent");
      const { ticketId } = await core.createTicket({ source: SOURCE, triggerId: trigger.triggerId, brief: "Write the example" });
      const start = mode === "unknown"
        ? (await core.reply({ threadKey: thread, text: START, idempotencyKey: "unevidenced-start" })).receipt
        : undefined;
      if (mode === "reconfirmed") clock += 60_000;
      await probe.sweepOutbox();
      const opening = openingMessageId(ticketId);
      assert.equal((await core.read({ kind: "receipt", messageId: opening }))?.status, "sent");
      assert.deepEqual(messenger.posts(thread).map((post) => post.messageId), [
        previous.receipt.messageId,
        ...(start === undefined ? [] : [start.messageId]),
        opening,
      ]);
    });
  });
}
