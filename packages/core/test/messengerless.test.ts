import assert from "node:assert/strict";
import { test } from "node:test";
import { threadKey } from "@pivot/extension-api";
import { createFakeExecutor } from "@pivot/extension-api/testing";
import { CoreError } from "../src/index.ts";
import { openingMessageId, ticketIdOf } from "../src/ids.ts";
import { call, CONSOLE_SOURCE as SOURCE, CONSOLE_THREAD as THREAD, consoleTrigger as triggerOf, mainThatAnswersInText, observedTelemetry, parseTrigger, say, scripted, shownAs, withPivot } from "./kit.ts";

const OPTIONS = { timeout: 30_000 };
test("a Trigger from a source without a messenger runs a Ticket and its result is answered in the Main conversation with no Receipt", OPTIONS, async () => {
  const main = mainThatAnswersInText();
  const executor = createFakeExecutor();
  const telemetry = observedTelemetry();
  const ticketId = ticketIdOf(SOURCE, "m1", 0);
  executor.script(ticketId, [{ state: "ready", text: "hello.txt written" }]);
  await withPivot({ main, executor, telemetry, messengerless: true }, async ({ core, probe }) => {
    const received = await core.receive(triggerOf("m1", "please write hello.txt"));
    assert.equal(received.result, "accepted");
    await telemetry.waitEnded("pivot.ticket");
    await probe.mainIdle();

    assert.match(main.calls[0]!.text, /answer: answer in plain text in this conversation/, "the card says how to answer");
    assert.doesNotMatch(main.calls[0]!.text, /reply in thread/);
    const instruction = main.conversations.flat().find((entry) => entry.role === "toolResult" && entry.text.startsWith("ticket "));
    assert.ok(instruction);
    assert.match(instruction.text, /\nnext: Answer in plain text in this conversation/);

    const messages = await probe.mainMessages();
    const created = messages.find((message) => message.text.startsWith(`[ticket ${shownAs(ticketId, "write hello.txt containing hi")} created`));
    assert.ok(created, "the Ticket's creation is a core entry in the Main conversation");
    assert.ok(created.text.includes(`its thread is console:t-${ticketId}]`), "the thread key is core-made");
    // The creation entry is the record of what Main did; it is NOT a start notice, in this conversation or anywhere else.
    assert.ok(!created.text.includes("On it:"), "the core writes no start notice into the conversation");
    assert.equal(created.text.split("\n").length, 1, "the entry is the one line naming the Ticket and the thread");
    assert.ok(
      messages.some((message) => message.role === "assistant" && message.text.includes("The result: hello.txt written")),
      "the result text is in the Main conversation",
    );

    assert.deepEqual(await probe.pendingReceipts(), [], "no Receipt is pending");
    assert.equal(await core.read({ kind: "receipt", messageId: openingMessageId(ticketId) }), undefined, "no opening Receipt exists: nothing could send one");
    const view = await core.read({ kind: "ticket", ticketId });
    assert.equal(view?.stage, "completed");
    assert.equal(view?.outcome?.text, "hello.txt written");
  });
});

test("a follow-up whose Trigger carries the core-made thread key finds the Ticket through the candidate lookup", OPTIONS, async () => {
  const main = mainThatAnswersInText();
  const executor = createFakeExecutor();
  const telemetry = observedTelemetry();
  const ticketId = ticketIdOf(SOURCE, "m1", 0);
  executor.script(ticketId, [{ state: "ready", text: "done" }]);
  await withPivot({ main, executor, telemetry, messengerless: true }, async ({ core, probe }) => {
    await core.receive(triggerOf("m1", "do it"));
    await telemetry.waitEnded("pivot.ticket");
    await probe.mainIdle();

    const followUp = await core.receive(triggerOf("m2", "and one more thing", threadKey(`console:t-${ticketId}`)));
    assert.equal(followUp.disposition.kind, "main-session");
    assert.deepEqual(followUp.disposition.kind === "main-session" ? followUp.disposition.candidates : [], [ticketId]);
  });
});

test("reply to a thread whose source has no messenger is refused and leaves no Receipt", OPTIONS, async () => {
  const toolResults: string[] = [];
  const main = scripted((last) => {
    if (last.role === "toolResult") {
      toolResults.push(last.text);
      return say("answering in text");
    }
    return parseTrigger(last.text) ? call("reply", { threadKey: THREAD, text: "hello" }) : say("ok");
  });
  await withPivot({ main, executor: createFakeExecutor(), messengerless: true }, async ({ core, probe }) => {
    await core.receive(triggerOf("m1", "hi"));
    await probe.mainIdle();
    assert.equal(toolResults.length, 1);
    assert.match(toolResults[0]!, /^no_messenger: /, "the tool error names the refusal");

    await assert.rejects(
      core.reply({ threadKey: THREAD, text: "hello", idempotencyKey: "k1" }),
      (error: unknown) => error instanceof CoreError && error.code === "no_messenger" && !error.retryable,
    );
    assert.deepEqual(await probe.pendingReceipts(), [], "no Receipt can arise for such a thread");
  });
});

test("a source with a messenger gets the in-thread answer card", OPTIONS, async () => {
  const main = scripted((last) => (parseTrigger(last.text) ? say("ok") : say("ok")));
  await withPivot({ main, executor: createFakeExecutor() }, async ({ messenger, probe }) => {
    await messenger.emit({ text: "hello" });
    await probe.mainIdle();
    assert.match(main.calls[0]!.text, new RegExp(`answer: in thread ${messenger.channel} \\(`));
  });
});
