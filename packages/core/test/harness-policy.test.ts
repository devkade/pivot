// One run policy for every conversation (re0 step 2): the Harness decides how a conversation is compacted, retried and
// continued, whichever role it has; Main's own compaction override is the only difference, and it does not reach an
// Executor.
import assert from "node:assert/strict";
import { test } from "node:test";
import { CompactionEntry, DEFAULT_RETRY_POLICY } from "@earendil-works/pi-durable";
import type { Storage } from "@earendil-works/pi-durable";
import { createModels } from "@earendil-works/pi-ai/models";
import { fauxProvider } from "@earendil-works/pi-ai/providers/faux";
import { waitForValue } from "@pivot/extension-api/testing";
import { commonPolicy, compactionProfile, composeHarnessSettings, contextWindowOf, mainCompactionOf } from "../src/harness-settings.ts";
import { compactionParts, withCompaction } from "./compaction-kit.ts";
import { ctx, say } from "./kit.ts";
import { TEST_OPTIONS } from "./recovery-kit.ts";

const SUMMARY = "SUMMARY of the work so far";

// A model of a 500k window. The input is the size found to lie between the two thresholds: the common policy's profile
// (reserve 32,768, background 65,536 below it) compacts it, Durable's own defaults (16,384 and 32,768) do not. Without the
// profile the Executor case below waits for a compaction that never comes.
const WINDOW = 500_000;
const BETWEEN = "context ".repeat(190_000);

test("the Harness's policy follows each model's window, and a window below 500k keeps Durable's defaults", () => {
  assert.deepEqual(compactionProfile(128_000), {});
  assert.deepEqual(compactionProfile(499_999), {});
  assert.deepEqual(compactionProfile(500_000), { reserveTokens: 32_768, keepRecentTokens: 40_000, backgroundTokens: 65_536 });
  assert.deepEqual(compactionProfile(1_048_576), { reserveTokens: 32_768, keepRecentTokens: 60_000, backgroundTokens: 131_072 });
  const models = createModels();
  models.setProvider(fauxProvider({ provider: "p", models: [{ id: "big", contextWindow: 1_048_576 }, { id: "small", contextWindow: 128_000 }] }).provider);
  models.setProvider(fauxProvider({ provider: "team/provider", models: [{ id: "large", contextWindow: 1_048_576 }] }).provider);
  const policy = commonPolicy(() => models);
  const overrides = policy.compaction!.modelOverrides!;
  assert.deepEqual(overrides["p/big"], compactionProfile(1_048_576));
  assert.deepEqual(overrides["p/small"], {});
  assert.deepEqual(overrides["team/provider/large"], compactionProfile(1_048_576), "a provider id may hold a slash");
  assert.equal(overrides["p/unknown"]?.reserveTokens, undefined, "a model the registry does not know falls back to Durable's defaults");
  assert.deepEqual(policy.retry, DEFAULT_RETRY_POLICY);
  assert.equal(policy.afterFailedRun, "keep");
});

test("a Harness setting has one owner: a second setter fails the open, naming both", () => {
  assert.deepEqual(composeHarnessSettings({ core: { afterFailedRun: "keep" }, host: { restartLimit: 3 } }), { afterFailedRun: "keep", restartLimit: 3 });
  assert.throws(() => composeHarnessSettings({ core: { retry: { maxRetries: 3 } }, host: { retry: { maxRetries: 9 } } }), /HarnessSettings\.retry is set by both "core" and "host"/);
  assert.deepEqual(composeHarnessSettings({ core: { retry: { maxRetries: 3 } }, host: { retry: undefined } }), { retry: { maxRetries: 3 } }, "an unset field is not a second owner");
});

test("Main's override is written on the model it reads, where it ranks above the profile of that model", () => {
  const main = { provider: "p", modelId: "big" };
  assert.equal(mainCompactionOf(undefined, main), undefined);
  assert.deepEqual(mainCompactionOf({ reserveTokens: 750_000, keepRecentTokens: undefined, modelOverrides: { "p/big": { keepRecentTokens: 1 } } }, main), {
    reserveTokens: 750_000,
    modelOverrides: { "p/big": { reserveTokens: 750_000, keepRecentTokens: 1 } },
  });
  assert.equal(mainCompactionOf({ enabled: false }, main)?.enabled, false, "kept on the root too, for a request prepared for another model");
});

// The percentage a person sets is a percent of the window of the model that reads Main, resolved into Durable's own field
// for that window: `backgroundTokens` counts below the blocking threshold, `contextWindow - reserveTokens`. One setting then
// means one thing on every model, which a token count cannot.
const WINDOWED = { provider: "p", modelId: "m" };
const backgroundOf = (compaction: Parameters<typeof mainCompactionOf>[0], contextWindow: number): number | undefined =>
  mainCompactionOf(compaction, WINDOWED, contextWindow)?.backgroundTokens;

// 80% of a 272k window is 217,600 tokens, and blocking compaction begins at 272,000 - 16,384 (Durable's default reserve below
// 500k): background compaction therefore starts 38,016 tokens below it.
const BLOCKING_272K = 272_000 - 16_384;
// The same 80% on a 1,050k window is 840,000 tokens, and the profile keeps 32,768 free from 500k: 177,232 below blocking.
const BLOCKING_1050K = 1_050_000 - 32_768;

test("backgroundPercent is a percent of the reading model's window, resolved on the model Main reads next", () => {
  assert.deepEqual(mainCompactionOf({ backgroundPercent: 80 }, WINDOWED, 272_000), {
    backgroundTokens: BLOCKING_272K - 217_600,
    modelOverrides: { "p/m": { backgroundTokens: BLOCKING_272K - 217_600 } },
  });
  assert.equal(backgroundOf({ backgroundPercent: 80 }, 1_050_000), BLOCKING_1050K - 840_000, "one percent, two windows");
  assert.notEqual(backgroundOf({ backgroundPercent: 80 }, 272_000), backgroundOf({ backgroundPercent: 80 }, 1_050_000), "the token count differs by window");
  assert.equal(Object.hasOwn(mainCompactionOf({ backgroundPercent: 80 }, WINDOWED, 272_000)!, "backgroundPercent"), false, "Durable reads tokens, never the percent");
  assert.equal(backgroundOf({ backgroundTokens: 40_000 }, 272_000), 40_000, "an absolute count the window can hold is left alone");
});

// One instance's `backgroundTokens: 383616` on a 272k window put the background threshold below the first token of every
// conversation, so compaction never stopped. The floor is the recent context a summary keeps verbatim (20,000 on that
// window), the point where a compaction starts freeing anything.
test("Main computes the margin using the reading model's reserve and recent context", () => {
  const margin = (keepRecentTokens: number) => mainCompactionOf({ backgroundPercent: 80,
    modelOverrides: { "p/m": { reserveTokens: 32_768, keepRecentTokens } },
  }, WINDOWED, 272_000)?.modelOverrides?.["p/m"]?.backgroundTokens;
  assert.equal(margin(10_000), 21_632);
  assert.equal(margin(230_000), 9_232);
  assert.equal(margin(240_000), 0);
});

test("no setting starts background compaction at a conversation's first token", () => {
  assert.equal(backgroundOf({ backgroundTokens: 383_616 }, 272_000), BLOCKING_272K - 20_000, "an absolute count past the window is reduced to where a compaction frees something");
  assert.equal(backgroundOf({ backgroundPercent: 99 }, 272_000), 0, "a percent past the blocking threshold leaves background compaction off");
  assert.equal(backgroundOf({ backgroundPercent: 1 }, 272_000), BLOCKING_272K - 20_000, "a percent below the recent context starts at that floor too");
  assert.equal(backgroundOf({ backgroundPercent: 1, keepRecentTokens: 1 }, 272_000), BLOCKING_272K - 2_720, "the floor follows the recent context the person set");
  assert.equal(backgroundOf({ backgroundPercent: 80 }, 8_000), 0, "a window with no room before its reserve has no background run");
  assert.equal(backgroundOf({ backgroundTokens: 0 }, 272_000), 0, "0 still turns background compaction off");
});

// Without a window the registry knows, nothing can be a percent of it: the percent is dropped (Durable's own defaults then
// decide) rather than stored where Durable would read it as a field of its own.
test("a model the registry does not know keeps Durable's own compaction defaults", () => {
  assert.deepEqual(mainCompactionOf({ backgroundPercent: 80 }, WINDOWED), { modelOverrides: { "p/m": {} } });
  assert.deepEqual(mainCompactionOf({ backgroundPercent: 80, reserveTokens: 8_000 }, WINDOWED, 0), {
    reserveTokens: 8_000,
    modelOverrides: { "p/m": { reserveTokens: 8_000 } },
  });
});

test("contextWindowOf reads the window the registry gives a model", () => {
  const models = createModels();
  models.setProvider(fauxProvider({ provider: "p", models: [{ id: "big", contextWindow: 1_048_576 }, { id: "small", contextWindow: 128_000 }] }).provider);
  assert.equal(contextWindowOf(models, { provider: "p", modelId: "big" }), 1_048_576);
  assert.equal(contextWindowOf(models, { provider: "p", modelId: "gone" }), undefined);
  assert.equal(contextWindowOf(models, { provider: "other", modelId: "big" }), undefined);
});

// Compaction entries in the conversations a Ticket's task owns, which is every Executor's and never Main's root.
async function executorCompactionCount(storage: Storage): Promise<number> {
  let count = 0;
  const conversations = await storage.scanConversations({}, 200, undefined, ctx);
  for (const conversation of conversations.items) {
    if (conversation.owner === undefined) continue;
    let cursor: Awaited<ReturnType<Storage["scanEntries"]>>["next"];
    do {
      const page = await storage.scanEntries({ conversationId: conversation.id, order: "ascending" }, 200, cursor, ctx);
      count += page.items.filter((entry) => CompactionEntry.is(entry)).length;
      cursor = page.next;
    } while (cursor !== undefined);
  }
  return count;
}

type Compaction = Parameters<typeof withCompaction>[0]["compaction"];

async function compactionsAfter(role: "executor" | "main", text: string, compaction?: Compaction, mainModel?: "main-2", window = WINDOW): Promise<number> {
  const parts = compactionParts();
  let requests = 0;
  const exec = {
    ...parts.exec,
    factory: (...args: Parameters<typeof parts.exec.factory>) => {
      const messages = args[0].messages;
      if (messages.some((message) => message.role === "system" && JSON.stringify(message.content).includes("context summarization assistant"))) return say(SUMMARY);
      requests += 1;
      return requests === 1 ? parts.exec.factory(...args) : say("done");
    },
  };
  let count = 0;
  await withCompaction({ parts: { ...parts, exec }, execContextWindow: window, mainContextWindow: window, ...(compaction === undefined ? {} : { compaction }) }, async (world) => {
    if (mainModel !== undefined) await world.pivot.core.setAgent({ conversation: "main", model: { provider: "faux-main", model: mainModel } });
    if (role === "executor") {
      await world.ticket("first input", "idle");
      const lane = world.executor.conversations[0]!;
      await (await lane.submit(text, "large-input")).outcome;
      await (await lane.submit("last input", "last-input")).outcome;
    } else {
      // The summary needs something before the large input to replace: the cut falls at the large input's start.
      await world.post("first input");
      await world.post(text);
      await world.post("last input");
    }
    const counted = () => (role === "executor" ? executorCompactionCount(world.parts.storage) : world.pivot.probe.mainCompactions());
    await waitForValue(async () => ((await counted()) > 0 ? true : undefined), "a compaction", { ms: 1_500 }).catch(() => undefined);
    count = await counted();
  });
  return count;
}

test("Main and an Executor on the same window compact at the same threshold, the common policy's", TEST_OPTIONS, async () => {
  assert.equal(await compactionsAfter("executor", BETWEEN), 1);
  assert.equal(await compactionsAfter("main", BETWEEN), 1);
});

// reserveTokens 490,000 on the 500k window blocks at about 10k tokens, and keeping 1,000 verbatim leaves most of 60k
// characters to summarise: far below the common policy's threshold, past this one.
const SMALL = "context ".repeat(7_500);
const MAIN_OVERRIDE = { reserveTokens: 490_000, keepRecentTokens: 1_000 };

test("Main's compaction override applies to Main alone: the same input and the same setting leave an Executor uncompacted", TEST_OPTIONS, async () => {
  assert.equal(await compactionsAfter("main", SMALL), 0, "below the common threshold, Main does not compact");
  assert.ok((await compactionsAfter("main", SMALL, MAIN_OVERRIDE)) >= 1, "the override puts Main's threshold lower than the profile's, though the profile names its model");
  assert.equal(await compactionsAfter("executor", SMALL, MAIN_OVERRIDE), 0, "an Executor keeps the common policy");
});

// The override is stored for Main's model; a live change of that model through setAgent must carry it over, or the
// profile of the new model (500k: reserve 32,768) would outrank it.
test("Main's compaction override still applies after setAgent moves Main to another model", TEST_OPTIONS, async () => {
  assert.equal(await compactionsAfter("main", SMALL, undefined, "main-2"), 0, "without an override the new model compacts at the profile's threshold");
  assert.ok((await compactionsAfter("main", SMALL, MAIN_OVERRIDE, "main-2")) >= 1, "the override follows Main to the new model");
});

// The resolved percent is what Durable reads, not only what Pivot stores. On a 272k window half the window is 136,000
// tokens, where the window's own start is 222,848 (blocking 255,616 less 32,768), so a context of about 200k tokens is
// compacted with the setting and left whole without it.
const PERCENT_WINDOW = 272_000;
const AT_HALF = "context ".repeat(85_000);

test("Main compacts where a percent of its model's window says, not where the window's own token count would", TEST_OPTIONS, async () => {
  assert.equal(await compactionsAfter("main", AT_HALF, undefined, undefined, PERCENT_WINDOW), 0, "the window's own start is later than half of it");
  assert.equal(await compactionsAfter("main", AT_HALF, { backgroundPercent: 80 }, undefined, PERCENT_WINDOW), 0, "and so is 80% of the window");
  assert.equal(await compactionsAfter("main", AT_HALF, { backgroundPercent: 50 }, undefined, PERCENT_WINDOW), 1, "half the window starts Main's compaction");
});
