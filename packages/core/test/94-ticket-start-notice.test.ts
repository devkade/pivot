// #94: the input Main sees immediately after creating a Ticket must say who announces the start.
import assert from "node:assert/strict";
import { test } from "node:test";
import { createFakeExecutor } from "@pivot/extension-api/testing";
import { call, parseTrigger, say, scripted, withPivot } from "./kit.ts";

test("#94: the creation entry tells Main not to send a second start notice", { timeout: 30_000 }, async () => {
  const main = scripted((last) => {
    const trigger = parseTrigger(last.text);
    if (trigger) return call("create_ticket", { triggerRef: trigger.ref, brief: "Write the example" });
    return say("");
  });
  await withPivot({ main, executor: createFakeExecutor() }, async ({ messenger, probe }) => {
    await messenger.emit({ text: "Write the example" });
    await probe.mainIdle();

    const notice = main.calls[1]?.text ?? "";
    const [opened] = messenger.openedThreads;
    assert.ok(opened);
    assert.ok(notice.startsWith("[ticket "), "Main sees the creation entry on its next request");
    assert.ok(notice.includes(`its thread is ${opened.threadKey}]`));
    assert.match(notice, /Pivot sends the start notice in the ticket's thread\. Do not send another start notice/);
    assert.match(notice, /end your turn with no text/);
    assert.deepEqual(messenger.sent.map((message) => message.threadKey), [opened.threadKey]);
  });
});
