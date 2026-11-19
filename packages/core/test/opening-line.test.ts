// The held opening line of a new Ticket (.scratch/delivery/issues/04): creating a Ticket posts nothing, Main's own reply
// is the line a person reads, and a Thread that stays silent past OPEN_NOTICE_DELAY_MS gets the core's fallback once.
import assert from "node:assert/strict";
import { test } from "node:test";
import { createFakeExecutor } from "@pivot/extension-api/testing";
import type { PivotEvent } from "../src/index.ts";
import { openingMessageId, ticketIdOf } from "../src/ids.ts";
import { OPEN_NOTICE_DELAY_MS } from "../src/outbox.ts";
import { call, observedTelemetry, parseReport, parseTrigger, quiesce, say, scripted, SOURCE, withPivot } from "./kit.ts";

const OPTIONS = { timeout: 30_000 };
const MIN = 60_000;
const ASK = "write hello.txt containing hi";

const kinds = <K extends PivotEvent["kind"]>(events: readonly PivotEvent[], kind: K) =>
  events.filter((event): event is Extract<PivotEvent, { kind: K }> => event.kind === kind);

// Main opens the Ticket, and replies in its new thread when `reply` is set (the rule main.md now carries); with `reply`
// unset it says nothing, which is the case the fallback exists for. The core writes its own record of the Ticket
// (`[ticket <id> created from <ref>; its thread is <key>]`) as the newest message of the turn, so that line is where a
// scripted Main reads the Thread from.
function mainThatReplies(reply: boolean) {
  return scripted((last) => {
    const trigger = parseTrigger(last.text);
    if (trigger) return call("create_ticket", { triggerRef: trigger.ref, brief: ASK });
    const report = parseReport(last.text);
    if (report) return call("reply", { threadKey: report.thread, text: report.body });
    const opened = /^\[ticket \S+ created from \S+; its thread is (\S+)\]/.exec(last.text);
    if (opened && reply) return call("reply", { threadKey: opened[1]!, text: "On it, I will report back here." });
    return say("ok");
  });
}

test("creating a Ticket posts nothing in its thread", OPTIONS, async () => {
  const telemetry = observedTelemetry();
  await withPivot({ main: mainThatReplies(false), executor: createFakeExecutor(), telemetry }, async ({ core, messenger }) => {
    const trigger = await messenger.emit({ text: ASK });
    await telemetry.waitFor(async () => (await core.read({ kind: "open-tickets" })).length === 1, "the Ticket");
    const [ticket] = await core.read({ kind: "open-tickets" });

    assert.equal(messenger.posts(ticket!.startThread).length, 0, "no start post: the person's own message opened the thread");
    assert.deepEqual(messenger.sent, [], "nothing was sent at all");
    const held = await core.read({ kind: "receipt", messageId: openingMessageId(ticketIdOf(SOURCE, trigger.triggerId, 0)) });
    assert.equal(held?.status, "pending", "the core's one line waits, unsent");
    assert.equal(held?.threadKey, ticket!.startThread);
  });
});

test("Main's reply inside the delay ends the held line; it is dropped and never sent", OPTIONS, async () => {
  const telemetry = observedTelemetry();
  const events: PivotEvent[] = [];
  const clock = { t: Date.now() };
  await withPivot({
    main: mainThatReplies(true),
    executor: createFakeExecutor(),
    telemetry,
    now: () => clock.t,
    openNoticeDelayMs: OPEN_NOTICE_DELAY_MS,
    onEvent: (event) => void events.push(event),
  }, async ({ core, messenger, probe }) => {
    const trigger = await messenger.emit({ text: ASK });
    await telemetry.waitEnded("pivot.outbox.send");
    const ticketId = ticketIdOf(SOURCE, trigger.triggerId, 0);
    const [ticket] = await core.read({ kind: "open-tickets" });
    assert.deepEqual(messenger.posts(ticket!.startThread).map((post) => post.text), ["On it, I will report back here."]);

    // Past the delay, the sweep finds the Thread heard from and drops the held line without sending it.
    clock.t += 2 * MIN;
    await probe.sweepOutbox();
    assert.equal(messenger.posts(ticket!.startThread).length, 1, "still only Main's line");
    assert.equal((await core.read({ kind: "receipt", messageId: openingMessageId(ticketId) }))?.status, "gone");
    assert.deepEqual(kinds(events, "ticket-unanswered"), [], "the fallback was never used");

    // A second sweep changes nothing: it is out of the held list.
    await probe.sweepOutbox();
    assert.equal(messenger.posts(ticket!.startThread).length, 1);
  });
});

test("a Thread silent past the delay gets the held line once, carrying the display id, and a second sweep sends nothing", OPTIONS, async () => {
  const telemetry = observedTelemetry();
  const events: PivotEvent[] = [];
  const clock = { t: Date.now() };
  await withPivot({
    main: mainThatReplies(false),
    executor: createFakeExecutor(),
    telemetry,
    now: () => clock.t,
    openNoticeDelayMs: 5 * MIN,
    onEvent: (event) => void events.push(event),
  }, async ({ core, messenger, probe }) => {
    const trigger = await messenger.emit({ text: ASK });
    await telemetry.waitFor(async () => (await core.read({ kind: "open-tickets" })).length === 1, "the Ticket");
    const ticketId = ticketIdOf(SOURCE, trigger.triggerId, 0);
    const [ticket] = await core.read({ kind: "open-tickets" });
    const displayId = ticket!.displayId;

    clock.t += MIN;
    await probe.sweepOutbox();
    assert.equal(messenger.posts(ticket!.startThread).length, 0, "inside the window the line is still held");
    assert.deepEqual(kinds(events, "ticket-unanswered"), []);

    clock.t += 5 * MIN;
    await probe.sweepOutbox();
    const posts = messenger.posts(ticket!.startThread).map((post) => post.text);
    assert.deepEqual(posts, [`ticket ${displayId} opened: write hello.txt containing hi`], "one fallback line, with the id, in English");
    assert.deepEqual(kinds(events, "ticket-unanswered"), [{ kind: "ticket-unanswered", ticketId, threadKey: ticket!.startThread }]);
    assert.equal((await core.read({ kind: "receipt", messageId: openingMessageId(ticketId) }))?.status, "sent");

    await probe.sweepOutbox();
    await quiesce({ probe }, messenger);
    assert.equal(messenger.posts(ticket!.startThread).length, 1, "a second sweep sends nothing");
    assert.equal(kinds(events, "ticket-unanswered").length, 1, "and announces nothing again");
  });
});

test("a Ticket that ends inside the delay drops the held line with its period", OPTIONS, async () => {
  const telemetry = observedTelemetry();
  const clock = { t: Date.now() };
  const executor = createFakeExecutor();
  executor.script(ticketIdOf(SOURCE, "msg-1", 0), [{ state: "ready", text: "hello.txt written" }]);
  await withPivot({
    main: mainThatReplies(false),
    executor,
    telemetry,
    now: () => clock.t,
    openNoticeDelayMs: 60 * MIN,
  }, async ({ core, messenger, probe }) => {
    const trigger = await messenger.emit({ text: ASK });
    await telemetry.waitEnded("pivot.ticket");
    await telemetry.waitEnded("pivot.outbox.send");
    const ticketId = ticketIdOf(SOURCE, trigger.triggerId, 0);
    const ticket = await core.read({ kind: "ticket", ticketId });
    assert.equal(ticket?.stage, "completed");
    assert.deepEqual(messenger.posts(ticket!.startThread).map((post) => post.text), ["hello.txt written"], "the result is the thread's only post");

    // The Ticket ended before the window, and its result is what the Thread heard from: the sweep ends the held line
    // `gone` instead of writing a line about a Ticket that is already finished.
    clock.t += 2 * 60 * MIN;
    await probe.sweepOutbox();
    assert.deepEqual(messenger.posts(ticket!.startThread).map((post) => post.text), ["hello.txt written"], "no opening line after the end");
    assert.equal((await core.read({ kind: "receipt", messageId: openingMessageId(ticketId) }))?.status, "gone");
  });
});
