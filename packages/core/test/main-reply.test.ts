import assert from "node:assert/strict";
import { test } from "node:test";
import { createFakeExecutor } from "@pivot/extension-api/testing";
import { ticketIdOf } from "../src/ids.ts";
import { call, consoleTrigger, observedTelemetry, parseTrigger, say, scripted, SOURCE, withPivot, withTimeout } from "./kit.ts";

// Core never posts a Main run's final text on its own (the decision that replaced main-answer.ts, 6ad1af2..47a5a4e).
// A person or a Report is answered only by the `reply` tool; the outbox Receipt it creates is the only thing these
// tests see posted. That includes the start of a Ticket: `create_ticket` posts nothing, so a person hears that work began
// only from Main's own `reply`.

const OPTIONS = { timeout: 30_000 };

test("MR1: a run that ends in text and calls no tool posts nothing", OPTIONS, async () => {
  const main = scripted(() => say("There are 2 open tickets."));
  const telemetry = observedTelemetry();
  await withPivot({ main, executor: createFakeExecutor(), telemetry }, async ({ messenger, probe }) => {
    await messenger.emit({ text: "how many tickets are open?" });
    await probe.mainIdle();
    assert.deepEqual(messenger.sent, [], "the run's closing text reaches no one");
  });
});

test("MR2: a run that calls reply posts once in that thread", OPTIONS, async () => {
  const main = scripted((last) => {
    const trigger = parseTrigger(last.text);
    if (trigger) return call("reply", { threadKey: trigger.thread, text: "2 open tickets" });
    return say("");
  });
  await withPivot({ main, executor: createFakeExecutor() }, async ({ messenger, probe }) => {
    await messenger.emit({ text: "how many tickets are open?" });
    await probe.mainIdle();
    assert.deepEqual(messenger.sent.map((m) => [m.threadKey, m.text]), [[messenger.channel, "2 open tickets"]]);
  });
});

test("MR3: a Report relay whose Main calls reply posts the result once, in the Ticket's thread", OPTIONS, async () => {
  const main = scripted((last) => {
    const report = /^\[report ticket \S+\] state: \w+; reply in thread (\S+)/.exec(last.text);
    if (report) return call("reply", { threadKey: report[1]!, text: "wrote hello.txt" });
    return say("");
  });
  const executor = createFakeExecutor();
  await withPivot({ main, executor }, async ({ messenger, probe, core }) => {
    const trigger = await messenger.emit({ text: "write hello.txt" });
    await probe.mainIdle();
    const { ticketId } = await core.createTicket({ source: SOURCE, triggerId: trigger.triggerId, brief: "write hello.txt" });
    // A Report before the Assignment started is ignored; creation used to give it that time by sending a start notice.
    await withTimeout(
      (async () => {
        while (!executor.started.some((assignment) => assignment.ticketId === ticketId)) await new Promise((resolve) => setTimeout(resolve, 10));
      })(),
      "the Assignment to start",
    );
    await core.report({ ticketId, state: "ready", text: "wrote hello.txt" });
    await withTimeout(
      (async () => {
        while (!messenger.sent.some((m) => m.text === "wrote hello.txt")) await new Promise((resolve) => setTimeout(resolve, 10));
      })(),
      "Main to relay the result",
    );
    await probe.mainIdle();
    const ticket = await core.read({ kind: "ticket", ticketId });
    assert.deepEqual(
      messenger.sent.filter((m) => m.text === "wrote hello.txt").map((m) => m.threadKey),
      [ticket!.startThread],
      "the result reached the Ticket's thread, once",
    );
  });
});

test("MR4: a turn that only opens a Ticket posts nothing, whatever text it ends with", OPTIONS, async () => {
  const main = scripted((last) => {
    const trigger = parseTrigger(last.text);
    if (trigger) return call("create_ticket", { triggerRef: trigger.ref, brief: "write hello.txt" });
    return say("It writes hello.txt, then reports the path.");
  });
  await withPivot({ main, executor: createFakeExecutor() }, async ({ core, messenger, probe }) => {
    const trigger = await messenger.emit({ text: "please write hello.txt" });
    await probe.mainIdle();
    const ticket = await core.read({ kind: "ticket", ticketId: ticketIdOf(SOURCE, trigger.triggerId, 0) });
    assert.ok(ticket);
    // The core writes nothing on Main's behalf: no start notice, and the turn's closing text reached no one.
    assert.deepEqual(messenger.sent, [], "nothing was posted anywhere");
  });
});

test("MR5: a message whose source has no messenger still reads its answer from Main's own conversation", OPTIONS, async () => {
  const main = scripted(() => say("2 open tickets."));
  const telemetry = observedTelemetry();
  await withPivot({ main, executor: createFakeExecutor(), telemetry, messengerless: true }, async ({ core, probe }) => {
    await core.receive(consoleTrigger("m1", "how many tickets are open?"));
    await probe.mainIdle();
    assert.match(main.calls[0]!.text, /answer: answer in plain text in this conversation/);
  });
});
