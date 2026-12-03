import assert from "node:assert/strict";
import { test } from "node:test";
import type { EntryRecord } from "@earendil-works/pi-durable";
import { createFakeExecutor, createFakeMessenger } from "@pivot/extension-api/testing";
import { CTX } from "../src/ctx.ts";
import { observedTelemetry, say, scripted, SOURCE, withPivot } from "./kit.ts";
import { TEST_OPTIONS } from "./recovery-kit.ts";

// Issue #1: a person's message, Main's answer and the send that carried it start from async boundaries that never call
// each other, so nothing tied them together. The Receipt now names the Trigger it answers and the reply that made it,
// the receive and send spans carry the Trigger's id, and the send span links to the receive span.
test("an answer's Receipt names the Trigger it answers, and its send span links to that Trigger's receive span", TEST_OPTIONS, async () => {
  const messenger = createFakeMessenger();
  const observed = observedTelemetry();
  const telemetry = observed.inner;
  await withPivot({ main: scripted(() => say("ok")), executor: createFakeExecutor(), messenger, telemetry: observed }, async ({ core, probe, storage }) => {
    const trigger = await messenger.emit({ text: "how far along is it?" });
    await probe.mainIdle();
    const { receipt } = await core.reply({ threadKey: messenger.channel, text: "half way", idempotencyKey: "tool:7:call-1" });
    assert.equal(receipt.status, "sent");
    assert.equal(receipt.triggerRef, `${SOURCE.entry}:${trigger.triggerId}`);
    assert.equal((await core.read({ kind: "receipt", messageId: receipt.messageId }))?.triggerRef, receipt.triggerRef, "kept on the stored Receipt");

    const spans = telemetry.getSpans();
    const received = spans.find((span) => span.name === "pivot.receive" && span.attributes.triggerId === trigger.triggerId);
    assert.ok(received, "the receive span carries the Trigger's id");
    assert.ok(spans.some((span) => span.name === "pivot.route" && span.attributes.triggerId === trigger.triggerId), "and so does the route span");
    const sent = spans.find((span) => span.name === "pivot.outbox.send" && span.attributes.messageId === receipt.messageId);
    assert.equal(sent?.attributes.triggerRef, receipt.triggerRef);
    assert.deepEqual(sent?.links.map((link) => link.context), [received.context], "the send links to the receive span");

    const entries: EntryRecord[] = [];
    for (const conversation of (await storage.scanConversations({}, 50, undefined, CTX)).items) {
      entries.push(...(await storage.scanEntries({ conversationId: conversation.id, order: "ascending" }, 200, undefined, CTX)).items);
    }
    const relayed = entries.find((entry) => entry.kind === "pivot.trigger");
    assert.equal((relayed?.data as { receivedAt?: number } | undefined)?.receivedAt, trigger.receivedAt, "Main's copy of the message carries when it arrived");
  });
});
