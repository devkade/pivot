import assert from "node:assert/strict";
import { test } from "node:test";
import { createFakeExecutor } from "@pivot/extension-api/testing";
import { call, observedTelemetry, parseTrigger, say, scripted, SOURCE, withPivot, withTimeout } from "./kit.ts";

const OPTIONS = { timeout: 20_000 };

test("receive dedupes by source and triggerId: one relay, one Main model call", OPTIONS, async () => {
  const main = scripted(() => say("noted"));
  await withPivot({ main, executor: createFakeExecutor() }, async ({ core, messenger }) => {
    const first = await messenger.emit({ text: "first" });
    const again = await core.receive(first);
    assert.equal(again.result, "duplicate");
    assert.deepEqual(again.disposition, { kind: "main-session", candidates: [], started: [], delivered: [] });
    assert.deepEqual(await core.read({ kind: "disposition", source: SOURCE, triggerId: first.triggerId }), again.disposition);

    // The sentinel is relayed after the duplicate, so once its call happened the duplicate had its chance to add one.
    const sentinel = await messenger.emit({ text: "sentinel" });
    await withTimeout(main.whenCalls(2), "the sentinel's Main call");
    const relayed = main.calls.map((last) => parseTrigger(last.text)?.ref);
    assert.deepEqual(relayed, [`fake-messenger:${first.triggerId}`, `fake-messenger:${sentinel.triggerId}`]);
    assert.equal(main.calls.length, 2);
  });
});

test("an unaddressed Trigger is filtered unless its Thread has Subscriptions", OPTIONS, async () => {
  const main = scripted((last) => {
    const trigger = parseTrigger(last.text);
    if (trigger && last.text.endsWith("start work")) return call("create_ticket", { triggerRef: trigger.ref, brief: "do it" });
    return say("ok");
  });
  const telemetry = observedTelemetry();
  await withPivot({ main, executor: createFakeExecutor(), telemetry }, async ({ core, messenger }) => {
    const quiet = await messenger.emit({ text: "just chatting", addressed: false });
    assert.deepEqual(await core.read({ kind: "disposition", source: SOURCE, triggerId: quiet.triggerId }), {
      kind: "filtered",
      reason: "unaddressed",
    });

    await messenger.emit({ text: "start work" });
    await telemetry.waitFor(async () => (await core.read({ kind: "open-tickets" })).length === 1, "Main to create the Ticket");
    const [ticket] = await core.read({ kind: "open-tickets" });
    assert.ok(ticket, "the Main Session created a Ticket");
    const thread = messenger.openedThreads[0]!.threadKey;
    assert.equal(ticket.startThread, thread);

    const inThread = await messenger.emit({ text: "any news?", addressed: false, inThread: thread });
    assert.deepEqual(await core.read({ kind: "disposition", source: SOURCE, triggerId: inThread.triggerId }), {
      kind: "main-session",
      candidates: [ticket.ticketId],
      started: [],
      delivered: [],
    });
    await withTimeout(main.whenCalls(3), "the in-thread Trigger's Main call");
    const relayed = main.calls.flatMap((last) => parseTrigger(last.text)?.thread ?? []);
    assert.deepEqual(relayed, [messenger.channel, thread], "the filtered Trigger never reached the Main Session");
  });
});
