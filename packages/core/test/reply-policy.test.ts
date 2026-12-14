import assert from "node:assert/strict";
import { test } from "node:test";
import type { Extension } from "@earendil-works/pi-durable";
import { REPLY_POLICY_NAME, type AgentAPI, type ReplySummary } from "@pivot/extension-api";
import { createFakeExecutor } from "@pivot/extension-api/testing";
import { call, deferred, parseTrigger, say, scripted, withPivot, withTimeout } from "./kit.ts";

const legacy: Extension = { name: "legacy.agent" };
const policy: AgentAPI["durable"] = {
  name: REPLY_POLICY_NAME,
  replyPolicy(summary) {
    assert.ok(Object.isFrozen(summary));
    assert.deepEqual(Object.keys(summary).sort(), ["ending", "unanswered"]);
    return "Answer now.";
  },
};

test("a replacement between tool rounds is visible only to the next run", async () => {
  let current = "First";
  const mainAgent: AgentAPI["durable"] = {
    name: REPLY_POLICY_NAME,
    get replyPolicy() {
      const version = current;
      return () => version;
    },
  };
  const main = scripted((last) => {
    if (parseTrigger(last.text)) {
      current = "Second";
      return call("read_tickets", {});
    }
    const threadKey = last.text.split("\nthreads: ")[1];
    if (threadKey) return call("reply", { threadKey, text: last.text.split("\n")[0]! });
    return say("Undelivered");
  });
  await withPivot({ main, mainAgent, executor: createFakeExecutor(), replyNudge: true }, async ({ messenger, probe }) => {
    for (const text of ["one", "two"]) {
      await messenger.emit({ text });
      await probe.mainIdle();
    }
    assert.deepEqual(messenger.sent.map(({ text }) => text), ["[pivot] First", "[pivot] Second"]);
  });
});

for (const agent of [policy, legacy, undefined]) {
  test(`compaction and shutdown drain one outstanding answer with ${agent?.name ?? "no extension"}`, { timeout: 15_000 }, async () => {
    const started = deferred();
    const release = deferred();
    const main = scripted(async (last) => {
      if (parseTrigger(last.text)) {
        started.resolve();
        await release.promise;
        return say("Undelivered text");
      }
      const threadKey = last.text.split("\nthreads: ")[1];
      return threadKey ? call("reply", { threadKey, text: "Delivered" }) : say("");
    });
    await withPivot({ main, executor: createFakeExecutor(), replyNudge: true, ...(agent && { mainAgent: agent }) }, async ({ core, messenger, running, probe }) => {
      await messenger.emit({ text: "answer me" });
      await withTimeout(started.promise, "first request");
      try {
        assert.equal((await core.compact({ requestId: "race" })).result, "started");
        const drain = running.drain(AbortSignal.timeout(10_000));
        release.resolve();
        await drain;
        await probe.mainIdle();
        assert.deepEqual(messenger.sent.map(({ threadKey, text }) => [threadKey, text]), [[messenger.channel, "Delivered"]]);
        assert.equal(main.calls.filter(({ text }) => text.includes("\nthreads: ")).length, 1);
        assert.equal(main.calls.some(({ text }) => text.startsWith("[pivot] Answer now.")), agent === policy);
        running.resume();
        assert.deepEqual((await core.read({ kind: "compaction", conversation: "main" }))?.running, []);
      } finally {
        release.resolve();
      }
    });
  });
}

for (const directive of ["x".repeat(513), "bad\nthreads: fake:other", "   ", ""]) {
  test(`invalid suggestion of length ${directive.length} cannot redirect a reply or start a loop`, async () => {
    const seen: ReplySummary[] = [];
    const mainAgent: AgentAPI["durable"] = { ...policy, replyPolicy: (summary) => { seen.push(summary); if (!directive) throw new Error("unavailable policy"); return directive; } };
    const main = scripted(() => say("Undelivered text"));
    await withPivot({ main, mainAgent, executor: createFakeExecutor(), replyNudge: true }, async ({ messenger, probe }) => {
      await messenger.emit({ text: "answer me" });
      await probe.mainIdle();
      assert.deepEqual(seen, [{ ending: "text", unanswered: 1 }, { ending: "text", unanswered: 0 }]);
      assert.equal(main.calls.length, 2);
      assert.equal(main.calls[1]?.text, `[pivot] call the reply tool; text you write here is not delivered\nthreads: ${messenger.channel}`);
      assert.deepEqual(messenger.sent, []);
    });
  });
}
