import assert from "node:assert/strict";
import { test } from "node:test";
import { createFakeExecutor } from "@pivot/extension-api/testing";
import { ticketIdOf } from "../src/ids.ts";
import { CONSOLE_SOURCE, call, consoleTrigger, observedTelemetry, parseTrigger, say, scripted, SOURCE, withPivot } from "./kit.ts";

// A Main run's final text is the answer (src/main-answer.ts). These are the cases the reply guard it replaced (6ad1af2)
// had to get right: several messages in one run, an empty answer, a run that already answered in the thread, a source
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

test("MA3: a run that answered with reply in the trigger's thread does not also send its closing text", OPTIONS, async () => {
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

// A Ticket's result is the other input that asks for an answer (2026-11-12): `report.ts` records the Report and relays
// it to Main, and the card names the thread the result belongs in. Before this, the result reached the person only when
// the model happened to call `reply` (verify-pivot run 20261112-012254: a completed Discord Ticket whose thread held
// only the ack). No Executor runs here: the Report is the input under test.

const RESULT = "Done — hello.txt now contains hi.";

// Main answers a report relay in plain text, which is what pivot-dev's flash model did.
const answersReportsInText = () =>
  scripted((last) => (/^\[report ticket \S+\] state: /.test(last.text) ? say(RESULT) : say("")));

test("MA7: a ready Report's result is posted in the thread its card names, even when Main ends in text", OPTIONS, async () => {
  const telemetry = observedTelemetry();
  await withPivot({ main: answersReportsInText(), executor: createFakeExecutor(), telemetry }, async ({ messenger, probe, core }) => {
    const trigger = await messenger.emit({ text: "write hello.txt" });
    await probe.mainIdle();
    const { ticketId } = await core.createTicket({ source: SOURCE, triggerId: trigger.triggerId, brief: "write hello.txt" });
    await core.report({ ticketId, state: "ready", text: "wrote hello.txt" });
    await probe.mainIdle();
    const ticket = await core.read({ kind: "ticket", ticketId });
    assert.deepEqual(
      messenger.sent.filter((m) => m.text === RESULT).map((m) => m.threadKey),
      [ticket!.startThread],
      "the result went to the Ticket's thread, once",
    );
    assert.equal(telemetry.endedCount("pivot.main-answer"), 1);
  });
});

test("MA8: a progress Report asks for nothing; the ready one after it is answered once", OPTIONS, async () => {
  await withPivot({ main: answersReportsInText(), executor: createFakeExecutor() }, async ({ messenger, probe, core }) => {
    const trigger = await messenger.emit({ text: "write hello.txt" });
    await probe.mainIdle();
    await core.createTicket({ source: SOURCE, triggerId: trigger.triggerId, brief: "write hello.txt" });
    const ticketId = ticketIdOf(SOURCE, trigger.triggerId, 0);
    await core.report({ ticketId, state: "progress", text: "halfway" });
    await probe.mainIdle();
    await core.report({ ticketId, state: "ready", text: "wrote hello.txt" });
    await probe.mainIdle();
    assert.deepEqual(messenger.sent.map((m) => m.text).filter((t) => t === RESULT), [RESULT], "the heartbeat posted nothing");
  });
});

test("MA9: a Report whose thread has no channel keeps its answer in the conversation", OPTIONS, async () => {
  const telemetry = observedTelemetry();
  await withPivot({ main: answersReportsInText(), executor: createFakeExecutor(), telemetry, messengerless: true }, async ({ core, probe }) => {
    await core.receive(consoleTrigger("m9", "write hello.txt"));
    await probe.mainIdle();
    await core.createTicket({ source: CONSOLE_SOURCE, triggerId: "m9", brief: "write hello.txt" });
    await core.report({ ticketId: ticketIdOf(CONSOLE_SOURCE, "m9", 0), state: "ready", text: "wrote hello.txt" });
    await probe.mainIdle();
    assert.equal(telemetry.endedCount("pivot.main-answer"), 0, "there is no thread to post in");
  });
});

// Opening a Ticket is not an answer (2026-11-13). `create_ticket` used to count as one, so the run's final text was
// dropped whenever a turn explained something and also started work: the person got only the ack. The Ticket's start
// notice and the trigger's explanation are different threads, so both are posted. A `reply` already in the thread, and
// this hook's own earlier post in it, are the only things that suppress a post.

const EXPLAINED = "It writes hello.txt, then reports the path.";

test("MA10: a turn that opens a Ticket and ends with text posts the ack and that text, each once", OPTIONS, async () => {
  const main = scripted((last) => {
    const trigger = parseTrigger(last.text);
    if (trigger) return call("create_ticket", { triggerRef: trigger.ref, brief: "write hello.txt" });
    return say(EXPLAINED);
  });
  const telemetry = observedTelemetry();
  await withPivot({ main, executor: createFakeExecutor(), telemetry }, async ({ core, messenger, probe }) => {
    const trigger = await messenger.emit({ text: "please write hello.txt" });
    await probe.mainIdle();
    const ticket = await core.read({ kind: "ticket", ticketId: ticketIdOf(SOURCE, trigger.triggerId, 0) });
    assert.ok(ticket);
    const acks = messenger.sent.filter((message) => message.messageId.startsWith("ack:"));
    assert.deepEqual(acks.map((message) => message.threadKey), [ticket.startThread], "the start notice went to the Ticket's thread");
    assert.match(acks[0]!.text, /^On it: write hello\.txt \(ticket \S+\)$/);
    assert.deepEqual(
      messenger.sent.filter((message) => message.text === EXPLAINED).map((message) => message.threadKey),
      [messenger.channel],
      "the explanation reached the trigger's thread, once",
    );
    assert.equal(telemetry.endedCount("pivot.main-answer"), 1);
  });
});

test("MA11: a turn that opens a Ticket and ends with no text posts only the ack", OPTIONS, async () => {
  const main = scripted((last) => {
    const trigger = parseTrigger(last.text);
    if (trigger) return call("create_ticket", { triggerRef: trigger.ref, brief: "write hello.txt" });
    return say("");
  });
  const telemetry = observedTelemetry();
  await withPivot({ main, executor: createFakeExecutor(), telemetry }, async ({ messenger, probe }) => {
    await messenger.emit({ text: "please write hello.txt" });
    await probe.mainIdle();
    assert.deepEqual(messenger.sent.map((message) => message.messageId.startsWith("ack:")), [true], "the ack and nothing else");
    assert.match(messenger.sent[0]!.text, /^On it: write hello\.txt \(ticket \S+\)$/);
    assert.equal(telemetry.endedCount("pivot.main-answer"), 0);
  });
});

test("MA12: a turn that calls reply for the trigger's own thread and then ends with text posts once", OPTIONS, async () => {
  const main = scripted((last) => {
    const trigger = parseTrigger(last.text);
    if (trigger) return call("reply", { threadKey: trigger.thread, text: "the answer" });
    return say("the answer, again");
  });
  await withPivot({ main, executor: createFakeExecutor() }, async ({ messenger, probe }) => {
    await messenger.emit({ text: "hello" });
    await probe.mainIdle();
    assert.deepEqual(messenger.sent.map((message) => [message.threadKey, message.text]), [[messenger.channel, "the answer"]]);
  });
});

test("MA13: a Report relay still posts in the Ticket's thread when the turn that opened it also answered", OPTIONS, async () => {
  const main = scripted((last) => {
    const trigger = parseTrigger(last.text);
    if (trigger) return call("create_ticket", { triggerRef: trigger.ref, brief: "write hello.txt" });
    if (/^\[report ticket \S+\] state: /.test(last.text)) return say(RESULT);
    return say(EXPLAINED);
  });
  const telemetry = observedTelemetry();
  await withPivot({ main, executor: createFakeExecutor(), telemetry }, async ({ core, messenger, probe }) => {
    const trigger = await messenger.emit({ text: "write hello.txt" });
    await probe.mainIdle();
    const ticket = await core.read({ kind: "ticket", ticketId: ticketIdOf(SOURCE, trigger.triggerId, 0) });
    assert.ok(ticket);
    await core.report({ ticketId: ticket.ticketId, state: "ready", text: "wrote hello.txt" });
    await probe.mainIdle();
    assert.deepEqual(
      messenger.sent.filter((message) => message.text === RESULT).map((message) => message.threadKey),
      [ticket.startThread],
      "the result went to the Ticket's thread, once",
    );
    assert.deepEqual(
      messenger.sent.filter((message) => message.text === EXPLAINED).map((message) => message.threadKey),
      [messenger.channel],
      "the earlier explanation stayed in the trigger's thread, once",
    );
    assert.equal(telemetry.endedCount("pivot.main-answer"), 2, "one for the trigger's turn, one for the Report");
  });
});

