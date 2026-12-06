// Main's automatic compaction and its isolation from Executor conversations (#136).
import assert from "node:assert/strict";
import { test } from "node:test";
import { DEFAULT_COMPACTION_POLICY } from "@earendil-works/pi-durable";
import type { CompactionSettings } from "@earendil-works/pi-durable";
import { COMPACTING, NOT_COMPACTING, compactionParts, rawCompactionCount, reopened, withCompaction } from "./compaction-kit.ts";
import { conversationOf, say } from "./kit.ts";
import type { Last } from "./kit.ts";
import { TEST_OPTIONS } from "./recovery-kit.ts";

// #136: the faux Executor has a 128k window. This override would compact it above 4k if inherited.
test("Main compacts after changing its policy on reopen and Executor requests keep the same roles and text", TEST_OPTIONS, async () => {
  const parts = compactionParts();
  await withCompaction({ ...NOT_COMPACTING, parts }, async (world) => {
    await world.fill(30);
    assert.equal(await world.pivot.probe.mainCompactions(), 0);
  });
  const compaction = {
    ...COMPACTING.compaction,
    enabled: undefined,
    modelOverrides: { "faux-exec/exec-1": { reserveTokens: 124_000, keepRecentTokens: undefined } },
  };
  const configured = await runExecutorRequests(compaction);
  const defaults = await runExecutorRequests();
  assert.equal(configured, defaults, "Executor requests have the same roles and text as with no Main policy");
  await withCompaction({ ...COMPACTING, compaction, parts: reopened(parts), restartLimit: 1 }, async (world) => {
    await world.driveUntilCompactions(1, 5);
    assert.equal(await world.pivot.probe.mainCompactions(), 1);
  });
  await withCompaction({ ...NOT_COMPACTING, parts: reopened(parts) }, async (world) => {
    await world.fill(30);
    assert.equal(await world.pivot.probe.mainCompactions(), 1, "disabling compaction leaves the existing summary in place");
  });
  await withCompaction({ mainContextWindow: 30_000, parts: reopened(parts) }, async (world) => {
    await world.driveUntilCompactions(2, 130);
    assert.equal(await world.pivot.probe.mainCompactions(), 2, "removing the setting restores defaults on reopen");
  });
});

async function runExecutorRequests(compaction?: CompactionSettings): Promise<string> {
  const parts = compactionParts();
  const requests: Last[][] = [];
  const exec = {
    ...parts.exec,
    factory: (...args: Parameters<typeof parts.exec.factory>) => {
      requests.push(conversationOf(args[0].messages));
      return requests.length <= 2 ? parts.exec.factory(...args) : say("done");
    },
  };
  await withCompaction({ compaction, parts: { ...parts, exec } }, async (world) => {
    await world.ticket("first input", "idle");
    const lane = world.executor.conversations[0]!;
    await (await lane.submit("context ".repeat(4_000), "large-input")).outcome;
    await (await lane.submit("last input", "last-input")).outcome;
    assert.equal(requests.at(-1)?.at(-1)?.text, "last input");
    assert.equal(requests.at(-1)?.some((message) => message.text === "first input"), true);
    assert.equal(await rawCompactionCount(world.parts.storage), 0);
  });
  return JSON.stringify(requests);
}

test("omitting Main's policy gives the same message roles and text as Durable's defaults", TEST_OPTIONS, async () => {
  const run = async (compaction?: typeof DEFAULT_COMPACTION_POLICY) => {
    const parts = compactionParts();
    await withCompaction({ parts, compaction, mainContextWindow: 30_000 }, async (world) => {
      await world.driveUntilCompactions(1, 130);
      assert.equal(await world.pivot.probe.mainCompactions(), 1);
    });
    return JSON.stringify(parts.main.conversations);
  };
  assert.equal(await run(), await run(DEFAULT_COMPACTION_POLICY));
});

// re0 §7, the counterexample test of leaving the brief unpinned: nothing keeps an Executor's first input in its context. An
// Executor on the common policy (Durable's defaults on its model's window) compacts the brief into a summary, finishes its
// run from that summary, and `reads` shows the brief gone from what the model reads, which is what lets a later
// Assignment bring it back (builtin-executor.test.ts).
const SUMMARY = "SUMMARY of the work so far";

test("an Executor whose first input was compacted away finishes the run from the summary", TEST_OPTIONS, async () => {
  const parts = compactionParts();
  const requests: Last[][] = [];
  const exec = {
    ...parts.exec,
    factory: (...args: Parameters<typeof parts.exec.factory>) => {
      const messages = args[0].messages;
      if (messages.some((message) => message.role === "system" && JSON.stringify(message.content).includes("context summarization assistant"))) return say(SUMMARY);
      requests.push(conversationOf(messages));
      return requests.length === 1 ? parts.exec.factory(...args) : say("done");
    },
  };
  await withCompaction({ parts: { ...parts, exec } }, async (world) => {
    await world.ticket("first input", "idle");
    const lane = world.executor.conversations[0]!;
    assert.equal(await lane.reads("first input"), true, "the brief is in context to begin with");
    // Past Durable's default threshold on the 128k window (window minus 16,384 reserve): about 120k tokens.
    await (await lane.submit("context ".repeat(60_000), "large-input")).outcome;
    const last = await (await lane.submit("last input", "last-input")).outcome;
    assert.equal(last.status, "answered", "the run finishes");
    assert.equal(await rawCompactionCount(world.parts.storage), 1);
    const request = requests.at(-1)!;
    assert.equal(request.some((message) => message.text.includes(SUMMARY)), true, "the summary stands in for the earlier work");
    assert.equal(request.some((message) => message.text === "first input"), false, "the first input is no longer there as written");
    assert.equal(request.at(-1)?.text, "last input");
    assert.equal(await lane.reads("first input"), false);
    assert.equal(await lane.reads("last input"), true);
    assert.equal(await lane.reads("never sent"), false);
  });
});
