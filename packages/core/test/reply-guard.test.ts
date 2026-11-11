import assert from "node:assert/strict";
import { test } from "node:test";
import { createFakeExecutor } from "@pivot/extension-api/testing";
import { call, consoleTrigger, observedTelemetry, parseTrigger, say, scripted, withPivot } from "./kit.ts";

// The reply guard (src/reply-guard.ts): a person's message that asks for a reply in a messenger thread gets one, also
// when the Main model ends its run with the answer as plain text, as flash-class models did on pivot-dev.

const OPTIONS = { timeout: 30_000 };

test("RG0: with the guard off (the core's default) the card is what it was and a text answer stays in the conversation", OPTIONS, async () => {
  const main = scripted(() => say("2 open tickets."));
  const telemetry = observedTelemetry();
  await withPivot({ main, executor: createFakeExecutor(), telemetry }, async ({ messenger, probe }) => {
    await messenger.emit({ text: "how many tickets are open?" });
    await probe.mainIdle();
    assert.match(main.calls[0]!.text, new RegExp(`^answer: reply in thread ${messenger.channel}$`, "m"), "the answer line has nothing appended");
    assert.equal(main.calls.length, 1);
    assert.deepEqual(messenger.sent, []);
    assert.deepEqual([telemetry.endedCount("pivot.reply-guard.nudge"), telemetry.endedCount("pivot.reply-guard.send")], [0, 0]);
  });
});
const nudgeOf = (text: string): boolean => text.startsWith("[no reply sent for trigger ");

test("RG1: a run that ends in text is nudged once; the reply it then sends is the only message, and nothing else is posted", OPTIONS, async () => {
  let thread = "";
  const main = scripted((last) => {
    const trigger = parseTrigger(last.text);
    if (trigger) {
      thread = trigger.thread;
      return say("There are 2 open tickets.");
    }
    if (nudgeOf(last.text)) return call("reply", { threadKey: thread, text: "There are 2 open tickets." });
    return say("");
  });
  const telemetry = observedTelemetry();
  await withPivot({ main, executor: createFakeExecutor(), telemetry, replyGuard: true }, async ({ messenger, probe }) => {
    await messenger.emit({ text: "how many tickets are open?" });
    await probe.mainIdle();
    assert.match(main.calls[0]!.text, /answer: reply in thread \S+ \(call the reply tool; text you write here is not delivered\)/, "the card says the reply tool is the way out");
    const nudges = main.calls.filter((c) => nudgeOf(c.text));
    assert.equal(nudges.length, 1, "one nudge");
    assert.ok(nudges[0]!.text.includes(`answer: reply in thread ${messenger.channel}`), "the nudge names the thread");
    assert.deepEqual(messenger.sent.map((m) => [m.threadKey, m.text]), [[messenger.channel, "There are 2 open tickets."]]);
    assert.deepEqual([telemetry.endedCount("pivot.reply-guard.nudge"), telemetry.endedCount("pivot.reply-guard.send")], [1, 0]);
  });
});

test("RG2: a run that ends in text again after the nudge has its answer sent by Pivot, once, in the message's thread", OPTIONS, async () => {
  const main = scripted((last) => (nudgeOf(last.text) ? say("Still 2 open tickets.") : say("2 open tickets.")));
  const telemetry = observedTelemetry();
  await withPivot({ main, executor: createFakeExecutor(), telemetry, replyGuard: true }, async ({ messenger, probe }) => {
    await messenger.emit({ text: "how many tickets are open?" });
    await probe.mainIdle();
    assert.equal(main.calls.length, 2, "the first answer and the one after the nudge; no second nudge");
    assert.deepEqual(messenger.sent.map((m) => [m.threadKey, m.text]), [[messenger.channel, "Still 2 open tickets."]]);
    assert.deepEqual([telemetry.endedCount("pivot.reply-guard.nudge"), telemetry.endedCount("pivot.reply-guard.send")], [1, 1]);

    // The next message starts a new run: the earlier one is not read again and nothing more is sent for it.
    await messenger.emit({ text: "thanks" });
    await probe.mainIdle();
    assert.equal(messenger.sent.length, 2, "the second message got its own answer and the first none again");
    assert.ok(messenger.sent.every((m, i, all) => all.findIndex((o) => o.messageId === m.messageId) === i), "no message id twice");
  });
});

test("RG3: an empty answer is a choice to stay silent: no nudge, nothing sent", OPTIONS, async () => {
  const main = scripted(() => say(""));
  const telemetry = observedTelemetry();
  await withPivot({ main, executor: createFakeExecutor(), telemetry, replyGuard: true }, async ({ messenger, probe }) => {
    await messenger.emit({ text: "thanks!" });
    await probe.mainIdle();
    assert.equal(main.calls.length, 1);
    assert.deepEqual(messenger.sent, []);
    assert.deepEqual([telemetry.endedCount("pivot.reply-guard.nudge"), telemetry.endedCount("pivot.reply-guard.send")], [0, 0]);
  });
});

test("RG4: a run that replied, or that created a ticket, is answered: its closing text adds no nudge", OPTIONS, async () => {
  const replying = scripted((last) => {
    const trigger = parseTrigger(last.text);
    if (trigger) return call("reply", { threadKey: trigger.thread, text: "hi" });
    return say("replied in the thread");
  });
  await withPivot({ main: replying, executor: createFakeExecutor(), replyGuard: true }, async ({ messenger, probe }) => {
    await messenger.emit({ text: "hello" });
    await probe.mainIdle();
    assert.equal(replying.calls.filter((c) => nudgeOf(c.text)).length, 0);
    assert.deepEqual(messenger.sent.map((m) => m.text), ["hi"]);
  });

  const creating = scripted((last) => {
    const trigger = parseTrigger(last.text);
    if (trigger) return call("create_ticket", { triggerRef: trigger.ref, brief: "write hello.txt" });
    return say("started the work");
  });
  await withPivot({ main: creating, executor: createFakeExecutor(), replyGuard: true }, async ({ messenger, probe }) => {
    await messenger.emit({ text: "please write hello.txt" });
    await probe.mainIdle();
    assert.equal(creating.calls.filter((c) => nudgeOf(c.text)).length, 0);
    assert.ok(!messenger.sent.some((m) => m.text === "started the work"), "the closing text is not sent");
  });
});

test("RG5: a message whose source has no messenger is answered in plain text: the guard leaves it alone", OPTIONS, async () => {
  const main = scripted(() => say("2 open tickets."));
  const telemetry = observedTelemetry();
  await withPivot({ main, executor: createFakeExecutor(), telemetry, messengerless: true, replyGuard: true }, async ({ core, probe }) => {
    await core.receive(consoleTrigger("m1", "how many tickets are open?"));
    await probe.mainIdle();
    assert.equal(main.calls.length, 1);
    assert.doesNotMatch(main.calls[0]!.text, /call the reply tool/, "a plain-text card has no reply-tool rule");
    assert.deepEqual([telemetry.endedCount("pivot.reply-guard.nudge"), telemetry.endedCount("pivot.reply-guard.send")], [0, 0]);
  });
});

test("RG6: an unaddressed message asks for no reply: a text answer to it is left alone", OPTIONS, async () => {
  const main = scripted(() => say("noted"));
  const telemetry = observedTelemetry();
  await withPivot({ main, executor: createFakeExecutor(), telemetry, replyGuard: true }, async ({ messenger, probe }) => {
    await messenger.emit({ text: "talking to someone else", addressed: false });
    await probe.mainIdle();
    assert.deepEqual(messenger.sent, []);
    assert.deepEqual([telemetry.endedCount("pivot.reply-guard.nudge"), telemetry.endedCount("pivot.reply-guard.send")], [0, 0]);
  });
});

test("RG7: a run nudged for a message that needs no answer may end with no text: nothing is sent", OPTIONS, async () => {
  const main = scripted((last) => (nudgeOf(last.text) ? say("") : say("No reply needed.")));
  const telemetry = observedTelemetry();
  await withPivot({ main, executor: createFakeExecutor(), telemetry, replyGuard: true }, async ({ messenger, probe }) => {
    await messenger.emit({ text: "thanks!" });
    await probe.mainIdle();
    assert.equal(main.calls.length, 2);
    assert.deepEqual(messenger.sent, []);
    assert.deepEqual([telemetry.endedCount("pivot.reply-guard.nudge"), telemetry.endedCount("pivot.reply-guard.send")], [1, 0]);
  });
});
