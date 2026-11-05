import assert from "node:assert/strict";
import { test } from "node:test";
import { threadKey } from "@pivot/plugin-sdk";
import type { Trigger } from "@pivot/plugin-sdk";
import { createFakeExecutor } from "@pivot/plugin-sdk/testing";
import { CoreError } from "../src/index.ts";
import { ackMessageId, ticketIdOf } from "../src/ids.ts";
import { call, observedTelemetry, parseTrigger, say, scripted, withPivot } from "./kit.ts";

const OPTIONS = { timeout: 30_000 };
const SOURCE = { plugin: "console", instance: "operator" } as const;
const THREAD = threadKey("console:chat-1");

function triggerOf(triggerId: string, text: string, thread = THREAD): Trigger {
  return { source: SOURCE, triggerId, threadKeys: [thread], author: { id: "person" }, text, addressed: true, receivedAt: 1_000, raw: {} };
}

const PLAIN_REPORT = /^\[report ticket (\S+)\] state: \w+; answer in plain text in this conversation\n([^\n]*)/;

function mainThatAnswersInText() {
  return scripted((last) => {
    if (last.role === "toolResult") return say("started");
    const trigger = parseTrigger(last.text);
    if (trigger) return call("create_ticket", { triggerRef: trigger.ref, brief: "write hello.txt containing hi" });
    const report = PLAIN_REPORT.exec(last.text);
    if (report) return say(`The result: ${report[2]}`);
    return say("ok");
  });
}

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

    const messages = await probe.mainMessages();
    const created = messages.find((message) => message.text.startsWith(`[ticket ${ticketId} created`));
    assert.ok(created, "the Ticket's creation is a core entry in the Main conversation");
    assert.ok(created.text.includes(`its thread is console:t-${ticketId}]`), "the thread key is core-made");
    assert.ok(created.text.includes("On it:"), "the ack is that entry");
    assert.ok(
      messages.some((message) => message.role === "assistant" && message.text.includes("The result: hello.txt written")),
      "the result text is in the Main conversation",
    );

    assert.deepEqual(await probe.pendingReceipts(), [], "no Receipt is pending");
    assert.equal(await core.read({ kind: "receipt", messageId: ackMessageId(ticketId) }), undefined, "no ack Receipt exists");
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

test("a source with a messenger still gets the reply-in-thread card", OPTIONS, async () => {
  const main = scripted((last) => (parseTrigger(last.text) ? say("ok") : say("ok")));
  await withPivot({ main, executor: createFakeExecutor() }, async ({ messenger, probe }) => {
    await messenger.emit({ text: "hello" });
    await probe.mainIdle();
    assert.match(main.calls[0]!.text, new RegExp(`answer: reply in thread ${messenger.channel}`));
  });
});
