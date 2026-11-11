import assert from "node:assert/strict";
import { test } from "node:test";
import { threadKey } from "@pivot/extension-api";
import { createFakeExecutor } from "@pivot/extension-api/testing";
import { call, deferred, observedTelemetry, parseTrigger, say, scripted, withPivot } from "./kit.ts";

test("receive does not wait for the Main Session, and busy Triggers are answered into their own Threads", { timeout: 30_000 }, async () => {
  const gate = deferred();
  let gateOpen = false;
  const main = scripted(async (last, index) => {
    if (index === 0) await gate.promise;
    const trigger = parseTrigger(last.text);
    return trigger ? call("reply", { threadKey: trigger.thread, text: `reply to ${trigger.thread}` }) : say("ok");
  });
  const telemetry = observedTelemetry();
  await withPivot({ main, executor: createFakeExecutor(), telemetry }, async ({ messenger }) => {
    const other = threadKey("fake:other");
    try {
      await messenger.emit({ text: "A" });
      await main.whenCalls(1);
      await messenger.emit({ text: "B", inThread: other });
      assert.equal(gateOpen, false, "both receive calls resolved while the Main Session was still busy");
    } finally {
      gateOpen = true;
      gate.resolve();
    }
    await telemetry.waitEnded("pivot.outbox.send", 2);
    assert.deepEqual(messenger.posts(messenger.channel).map((post) => post.text), [`reply to ${messenger.channel}`]);
    assert.deepEqual(messenger.posts(other).map((post) => post.text), [`reply to ${other}`]);
  });
});
