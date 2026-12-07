// #341: an Executor whose provider refused a conversation it had outgrown. In the dev instance the provider refused above
// about 479k tokens while the model was declared at 1M: the Executor never compacted, and the self-check sent the same
// prompt again 25 times in two minutes. Here the provider refuses a request above REFUSE_CHARS with the text the real one
// gave, and the Executor's own replies are what grow its conversation.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fauxAssistantMessage } from "@earendil-works/pi-ai/providers/faux";
import { waitForValue } from "@pivot/extension-api/testing";
import { ticketIdOf } from "../src/ids.ts";
import { call, CONSOLE_SOURCE, consoleTrigger, mainThatAnswersInText, observedTelemetry, say, withPivot, workDirEnv } from "./kit.ts";

const OPTIONS = { timeout: 60_000 };

const SUMMARY = "SUMMARY of the work so far";
const OVERFLOW = "The request exceeds the model's context window.";

// The faux provider counts a quarter of a token per character. A 500k window blocks a request at 467k tokens, which the
// Executor's usage passes after its second reply (about 484k), and the provider refuses a request above 479k tokens
// (REFUSE_CHARS): the third request is over that limit, and fits only after the compaction the window's threshold starts
// (467k, below the limit). The first reply alone (about 380k) is below both.
const REFUSE_CHARS = 479_000 * 4;
const FIRST_REPLY = "context ".repeat(187_500);
const SECOND_REPLY = "context ".repeat(52_000);

// A provider that refuses a request above REFUSE_CHARS and otherwise plays the Executor of a Ticket that never reports on
// its own: two long replies (each ends the run unreported, so the self-check nudges), then the Report the work needs.
function refusingProvider() {
  let replies = 0;
  const stats = { refused: 0, summaries: 0 };
  const factory = (context: { readonly messages: readonly { readonly role: string; readonly content?: unknown }[] }) => {
    if (context.messages.some((message) => message.role === "system" && JSON.stringify(message.content).includes("context summarization assistant"))) {
      stats.summaries += 1;
      return say(SUMMARY);
    }
    if (JSON.stringify(context.messages).length > REFUSE_CHARS) {
      stats.refused += 1;
      return fauxAssistantMessage([], { stopReason: "error", errorMessage: OVERFLOW });
    }
    if (context.messages.at(-1)?.role === "toolResult") return say("finished");
    replies += 1;
    if (replies === 1) return say(FIRST_REPLY);
    if (replies === 2) return say(SECOND_REPLY);
    return call("report", { state: "ready", text: "done", evidence: "checked" });
  };
  return { factory, stats };
}

async function inTempDir(body: (dir: string) => Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "pivot-341-"));
  try {
    await body(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const reportsOf = (messages: readonly { readonly text: string }[], state: string): number =>
  messages.filter((message) => message.text.startsWith("[report ticket ") && message.text.includes(`state: ${state}`)).length;

test("a model declared at its real window compacts the Executor's conversation, and the Ticket finishes", OPTIONS, async () => {
  await inTempDir(async (dir) => {
    const provider = refusingProvider();
    const telemetry = observedTelemetry();
    const ticketId = ticketIdOf(CONSOLE_SOURCE, "m1", 0);
    const builtin = { workRoot: join(dir, "work"), agentHome: join(dir, "home") };
    await withPivot({ main: mainThatAnswersInText(), exec: { ...provider, calls: [], conversations: [], whenCalls: async () => {} }, builtin, env: workDirEnv, telemetry, messengerless: true, execContextWindow: 500_000 }, async ({ core, probe }) => {
      await core.receive(consoleTrigger("m1", "please write hello.txt"));
      await telemetry.waitEnded("pivot.ticket");
      await probe.mainIdle();
      assert.equal(provider.stats.refused, 0, "the provider never saw a request it had to refuse");
      assert.ok(provider.stats.summaries >= 1, "the Executor's conversation was compacted");
      assert.equal((await core.read({ kind: "ticket", ticketId }))?.stage, "completed");
    });
  });
});

test("a model declared above its real window: the refusal is not repeated, and one failed Report says why", OPTIONS, async () => {
  await inTempDir(async (dir) => {
    const provider = refusingProvider();
    const builtin = { workRoot: join(dir, "work"), agentHome: join(dir, "home") };
    await withPivot({ main: mainThatAnswersInText(), exec: { ...provider, calls: [], conversations: [], whenCalls: async () => {} }, builtin, env: workDirEnv, messengerless: true, execContextWindow: 1_048_576 }, async ({ core, probe }) => {
      await core.receive(consoleTrigger("m1", "please write hello.txt"));
      const failed = await waitForValue(async () => {
        const messages = await probe.mainMessages();
        return reportsOf(messages, "failed") > 0 ? { value: messages } : undefined;
      }, "the failed Report");
      await probe.mainIdle();
      assert.equal(provider.stats.refused, 1, "one refusal, not a retry of it");
      assert.equal(provider.stats.summaries, 0, "nothing to compact under a 1M window");
      assert.equal(reportsOf(await probe.mainMessages(), "failed"), 1);
      assert.ok(failed.value.some((message) => message.text.includes(OVERFLOW)), "the report carries the provider's words");
    });
  });
});

test("a retry of a run the provider refused for its size compacts the conversation, then runs the new Assignment in it", OPTIONS, async () => {
  await inTempDir(async (dir) => {
    const provider = refusingProvider();
    const ticketId = ticketIdOf(CONSOLE_SOURCE, "m1", 0);
    const builtin = { workRoot: join(dir, "work"), agentHome: join(dir, "home") };
    await withPivot({ main: mainThatAnswersInText(), exec: { ...provider, calls: [], conversations: [], whenCalls: async () => {} }, builtin, env: workDirEnv, messengerless: true, execContextWindow: 1_048_576 }, async ({ core, probe }) => {
      await core.receive(consoleTrigger("m1", "please write hello.txt"));
      await waitForValue(async () => (reportsOf(await probe.mainMessages(), "failed") > 0 ? { value: true } : undefined), "the failed Report");
      await probe.mainIdle();
      assert.equal(provider.stats.summaries, 0, "nothing compacted under the declared window");

      assert.equal((await core.retry({ ticketId })).result, "retried");
      await waitForValue(async () => ((await core.read({ kind: "ticket", ticketId }))?.stage === "completed" ? { value: true } : undefined), "the retried Ticket to finish");

      // The compaction ran before the new Assignment: the fixed request id names this generation's retry, and the summarizer
      // is the conversation's own model call — the same protocol the existing self-check test counts.
      assert.ok(provider.stats.summaries >= 1, "the retried conversation was compacted");
      const compaction = await core.read({ kind: "compaction", conversation: { ticketId } });
      assert.equal(compaction?.last?.requestId, `retry-compact:${ticketId}:2`);
      assert.equal(compaction?.last?.state, "compacted");
      assert.ok((compaction?.last?.tokensAfter ?? Number.POSITIVE_INFINITY) < (compaction?.last?.tokensBefore ?? 0));
    });
  });
});
