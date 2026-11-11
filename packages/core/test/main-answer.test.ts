import assert from "node:assert/strict";
import { test } from "node:test";
import { createFakeExecutor } from "@pivot/extension-api/testing";
import { call, consoleTrigger, observedTelemetry, parseTrigger, say, scripted, withPivot } from "./kit.ts";

// A Main run's final text is the answer (src/main-answer.ts). These are the cases the reply guard it replaced (6ad1af2)
// had to get right: several messages in one run, an empty answer, a run that already answered with a tool, a source
// without a messenger, and an unaddressed message.

const OPTIONS = { timeout: 30_000 };

test("MA1: a run that ends in text has that text sent to the message's thread, once, with no second model call", OPTIONS, async () => {
  const main = scripted(() => say("There are 2 open tickets."));
  const telemetry = observedTelemetry();
  await withPivot({ main, executor: createFakeExecutor(), telemetry }, async ({ messenger, probe }) => {
    await messenger.emit({ text: "how many tickets are open?" });
    await probe.mainIdle();
    assert.equal(main.calls.length, 1, "one model call: nothing nudges the model");
    assert.match(main.calls[0]!.text, /answer: in thread \S+ \(the text you end your turn with is sent there, once[^)]*\)/, "the card says where the final text goes");
    assert.deepEqual(messenger.sent.map((m) => [m.threadKey, m.text]), [[messenger.channel, "There are 2 open tickets."]]);
    assert.equal(telemetry.endedCount("pivot.main-answer"), 1);

    // The next message starts its own run: the first message is not answered again.
    await messenger.emit({ text: "thanks" });
    await probe.mainIdle();
    assert.equal(messenger.sent.length, 2);
    assert.ok(messenger.sent.every((m, i, all) => all.findIndex((o) => o.messageId === m.messageId) === i), "no message id twice");
  });
});

test("MA2: an empty final text is a choice to stay silent: nothing is sent", OPTIONS, async () => {
  const main = scripted(() => say(""));
  const telemetry = observedTelemetry();
  await withPivot({ main, executor: createFakeExecutor(), telemetry }, async ({ messenger, probe }) => {
    await messenger.emit({ text: "thanks!" });
    await probe.mainIdle();
    assert.equal(main.calls.length, 1);
    assert.deepEqual(messenger.sent, []);
    assert.equal(telemetry.endedCount("pivot.main-answer"), 0);
  });
});

test("MA3: a run that answered with reply, or that created a ticket, does not also send its closing text", OPTIONS, async () => {
  const replying = scripted((last) => {
    const trigger = parseTrigger(last.text);
    if (trigger) return call("reply", { threadKey: trigger.thread, text: "hi" });
    return say("replied in the thread");
  });
  await withPivot({ main: replying, executor: createFakeExecutor() }, async ({ messenger, probe }) => {
    await messenger.emit({ text: "hello" });
    await probe.mainIdle();
    assert.deepEqual(messenger.sent.map((m) => m.text), ["hi"]);
  });

  const creating = scripted((last) => {
    const trigger = parseTrigger(last.text);
    if (trigger) return call("create_ticket", { triggerRef: trigger.ref, brief: "write hello.txt" });
    return say("started the work");
  });
  await withPivot({ main: creating, executor: createFakeExecutor() }, async ({ messenger, probe }) => {
    await messenger.emit({ text: "please write hello.txt" });
    await probe.mainIdle();
    assert.ok(!messenger.sent.some((m) => m.text === "started the work"), "the closing text is not sent");
  });
});

test("MA4: two messages handled in one run both get the answer; one answered with reply gets only that", OPTIONS, async () => {
  let seen = 0;
  const main = scripted((last) => {
    const trigger = parseTrigger(last.text);
    if (trigger && ++seen === 1) return call("reply", { threadKey: trigger.thread, text: "on the first" });
    return say("about both of them");
  });
  await withPivot({ main, executor: createFakeExecutor() }, async ({ messenger, probe }) => {
    await messenger.emit({ text: "first question" });
    await probe.mainIdle();
    await messenger.emit({ text: "second question" });
    await probe.mainIdle();
    assert.deepEqual(messenger.sent.map((m) => m.text), ["on the first", "about both of them"], "the replied-to message is not answered twice");
  });
});

test("MA5: a message whose source has no messenger keeps its answer in the conversation", OPTIONS, async () => {
  const main = scripted(() => say("2 open tickets."));
  const telemetry = observedTelemetry();
  await withPivot({ main, executor: createFakeExecutor(), telemetry, messengerless: true }, async ({ core, probe }) => {
    await core.receive(consoleTrigger("m1", "how many tickets are open?"));
    await probe.mainIdle();
    assert.equal(main.calls.length, 1);
    assert.match(main.calls[0]!.text, /answer: answer in plain text in this conversation/);
    assert.equal(telemetry.endedCount("pivot.main-answer"), 0);
  });
});

test("MA6: an unaddressed message is not answered: its text stays in the conversation", OPTIONS, async () => {
  const main = scripted(() => say("noted"));
  const telemetry = observedTelemetry();
  await withPivot({ main, executor: createFakeExecutor(), telemetry }, async ({ messenger, probe }) => {
    await messenger.emit({ text: "talking to someone else", addressed: false });
    await probe.mainIdle();
    assert.deepEqual(messenger.sent, []);
    assert.equal(telemetry.endedCount("pivot.main-answer"), 0);
  });
});
