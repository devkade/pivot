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
import { MemoryStorage } from "@earendil-works/pi-durable/storage/memory";
import { waitForValue } from "@pivot/extension-api/testing";
import { ticketIdOf } from "../src/ids.ts";
import { call, CONSOLE_SOURCE, consoleTrigger, ctx, deferred, mainThatAnswersInText, observedTelemetry, say, scripted, startPivot, withPivot, workDirEnv } from "./kit.ts";
import { crashAt, fell, shield } from "./recovery-kit.ts";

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
// `summaryFailure` makes the summarizer call fail instead of answering, which is how a compaction ends `failed`;
// `summaryGate` holds the summarizer until it resolves, to keep a compaction running while the start phase reaches it.
const RETRY_CARD = "Your last attempt on this ticket ended with a report of failure.";

function refusingProvider(options: { readonly refusal?: string; readonly summaryFailure?: string; readonly summaryGate?: Promise<void>; readonly summaryGateWhen?: () => boolean } = {}) {
  let replies = 0;
  const stats = { refused: 0, summaries: 0, retried: 0, summariesAtRetry: -1, order: [] as string[] };
  const factory = (context: { readonly messages: readonly { readonly role: string; readonly content?: unknown }[] }) => {
    if (context.messages.some((message) => message.role === "system" && JSON.stringify(message.content).includes("context summarization assistant"))) {
      stats.summaries += 1;
      if (options.summaryFailure !== undefined) return fauxAssistantMessage([], { stopReason: "error", errorMessage: options.summaryFailure });
      if (options.summaryGate !== undefined && options.summaryGateWhen?.() === true) return options.summaryGate.then(() => say(SUMMARY));
      stats.order.push("summary");
      return say(SUMMARY);
    }
    if (JSON.stringify(context.messages.at(-1)?.content ?? "").includes(RETRY_CARD)) {
      stats.retried += 1;
      stats.order.push("exec-retry");
      if (stats.summariesAtRetry < 0) stats.summariesAtRetry = stats.summaries;
    }
    if (JSON.stringify(context.messages).length > REFUSE_CHARS) {
      stats.refused += 1;
      return fauxAssistantMessage([], { stopReason: "error", errorMessage: options.refusal ?? OVERFLOW });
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

const STREAM_FAILURE = "upstream_error: upstream SSE stream failed";

test("a stream failure carrying the relay's size refusal compacts before the next request", OPTIONS, async () => {
  await inTempDir(async (dir) => {
    const provider = refusingProvider({ refusal: `${STREAM_FAILURE}: ${OVERFLOW}` });
    const telemetry = observedTelemetry();
    const builtin = { workRoot: join(dir, "work"), agentHome: join(dir, "home") };
    await withPivot({ main: mainThatAnswersInText(), exec: { ...provider, calls: [], conversations: [], whenCalls: async () => {} }, builtin, env: workDirEnv, telemetry, messengerless: true, execContextWindow: 1_048_576 }, async ({ core }) => {
      await core.receive(consoleTrigger("mixed", "please write hello.txt"));
      await telemetry.waitEnded("pivot.ticket");
      assert.equal(provider.stats.refused, 1, "the oversized request is sent only once");
      assert.equal(provider.stats.summaries, 1);
      assert.equal((await core.read({ kind: "ticket", ticketId: ticketIdOf(CONSOLE_SOURCE, "mixed", 0) }))?.stage, "completed");
    });
  });
});

test("Main does not resend a mixed refusal when there is nothing to compact", OPTIONS, async () => {
  await inTempDir(async (dir) => {
    const main = scripted(() => fauxAssistantMessage([], { stopReason: "error", errorMessage: `${STREAM_FAILURE}: ${OVERFLOW}` }));
    const builtin = { workRoot: join(dir, "work"), agentHome: join(dir, "home") };
    await withPivot({ main, builtin, env: workDirEnv, messengerless: true, compaction: { enabled: false } }, async ({ core, probe }) => {
      await core.receive(consoleTrigger("mixed-main", "hello"));
      await probe.mainIdle();
      assert.equal(main.calls.length, 1);
      assert.equal(await probe.mainCompactions(), 0);
    });
  });
});

test("a reconnect during Durable backoff receives the same wait window and adds no attempt", OPTIONS, async () => {
  const main = scripted((_last, index) => index === 0 ? fauxAssistantMessage([], { stopReason: "error", errorMessage: STREAM_FAILURE }) : say("done"));
  await withPivot({ main, messengerless: true, builtin: { workRoot: "unused", agentHome: "unused" } }, async ({ core, probe }) => {
    const waiting = deferred<string>();
    const first = await core.watchEntries({ conversation: "main" }, () => {}, undefined, undefined, (activity) => {
      if (activity?.kind === "waiting") waiting.resolve(activity.name);
    });
    await core.receive(consoleTrigger("backoff", "hello"));
    const name = await waiting.promise;
    await first.stop();
    assert.match(name, /^모델 재시도 \(\d{2}:\d{2}:\d{2}–\d{2}:\d{2}:\d{2}\)$/);
    const seen: (string | undefined)[] = [];
    const again = await core.watchEntries({ conversation: "main", after: "0" }, () => {}, undefined, undefined, (activity) => {
      seen.push(activity?.kind === "waiting" ? activity.name : activity?.kind);
    });
    assert.deepEqual(seen, [name]);
    await probe.mainIdle();
    await again.stop();
    assert.equal(main.calls.length, 2);
  });
});

test("a stream failure alone lets Durable retry without compaction", OPTIONS, async () => {
  await inTempDir(async (dir) => {
    const telemetry = observedTelemetry();
    const builtin = { workRoot: join(dir, "work"), agentHome: join(dir, "home") };
    const exec = scripted((_last, index) => index === 0 ? fauxAssistantMessage([], { stopReason: "error", errorMessage: STREAM_FAILURE }) : call("report", { state: "ready", text: "done", evidence: "checked" }));
    await withPivot({ main: mainThatAnswersInText(), exec, builtin, env: workDirEnv, telemetry, messengerless: true }, async ({ core }) => {
      await core.receive(consoleTrigger("stream", "please write hello.txt"));
      await telemetry.waitEnded("pivot.ticket");
      assert.equal(exec.calls.length, 2);
      assert.equal((await core.read({ kind: "ticket", ticketId: ticketIdOf(CONSOLE_SOURCE, "stream", 0) }))?.stage, "completed");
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

test("a compaction that fails does not start the retried Assignment on the context the provider refused", OPTIONS, async () => {
  await inTempDir(async (dir) => {
    const provider = refusingProvider({ summaryFailure: "401 invalid api key" });
    const ticketId = ticketIdOf(CONSOLE_SOURCE, "m1", 0);
    const builtin = { workRoot: join(dir, "work"), agentHome: join(dir, "home") };
    await withPivot({ main: mainThatAnswersInText(), exec: { ...provider, calls: [], conversations: [], whenCalls: async () => {} }, builtin, env: workDirEnv, messengerless: true, execContextWindow: 1_048_576 }, async ({ core, probe }) => {
      await core.receive(consoleTrigger("m1", "please write hello.txt"));
      await waitForValue(async () => (reportsOf(await probe.mainMessages(), "failed") > 0 ? { value: true } : undefined), "the failed Report");
      await probe.mainIdle();
      assert.equal((await core.retry({ ticketId })).result, "retried");
      // The summarizer fails, so the request ends `failed` and the Assignment must not be sent: it would be the same
      // oversized request the provider just refused.
      const second = await waitForValue(async () => {
        const messages = await probe.mainMessages();
        return reportsOf(messages, "failed") > 1 ? { value: messages } : undefined;
      }, "the failed Report of the retry");
      await probe.mainIdle();
      assert.equal(provider.stats.summaries, 1, "the compaction was tried once");
      assert.equal(provider.stats.retried, 0, "no retry Assignment was sent");
      assert.equal(provider.stats.refused, 1, "the provider saw the refused request once");
      const compaction = await core.read({ kind: "compaction", conversation: { ticketId } });
      assert.equal(compaction?.last?.state, "failed");
      assert.ok(second.value.some((message) => message.text.includes("401 invalid api key")), "the Report says why the compaction failed");
    });
  });
});

test("a restart between the compaction request and its task: the retried Assignment waits for the compaction", OPTIONS, async () => {
  await inTempDir(async (dir) => {
    const storage = new MemoryStorage();
    const provider = refusingProvider();
    const ticketId = ticketIdOf(CONSOLE_SOURCE, "m1", 0);
    const options = {
      main: mainThatAnswersInText(),
      exec: { ...provider, calls: [], conversations: [], whenCalls: async () => {} },
      builtin: { workRoot: join(dir, "work"), agentHome: join(dir, "home") },
      env: workDirEnv,
      messengerless: true,
      execContextWindow: 1_048_576,
    };
    const crash = crashAt("compact.after-record");
    const first = await startPivot({ ...options, storage: crash.wrap(storage), testHooks: crash.hooks });
    await first.core.receive(consoleTrigger("m1", "please write hello.txt"));
    await waitForValue(async () => (reportsOf(await first.probe.mainMessages(), "failed") > 0 ? { value: true } : undefined), "the failed Report");
    await first.probe.mainIdle();
    // The retry records its compaction request; the process dies before the admitted task is linked to that record.
    void first.core.retry({ ticketId }).catch(() => undefined);
    await fell(first, crash);

    const second = await startPivot({ ...options, storage: shield(storage) });
    try {
      // The point of the fix: the retry Assignment reaches the model only after a summary, though Recovery runs assignments
      // before compactions.
      await waitForValue(async () => (provider.stats.retried > 0 ? { value: true } : undefined), "the retry Assignment to reach the model", { ms: 30_000 });
      assert.ok(provider.stats.summariesAtRetry >= 1, "the adopted compaction finished before the retry Assignment was sent");
      await waitForValue(async () => ((await second.core.read({ kind: "ticket", ticketId }))?.stage === "completed" ? { value: true } : undefined), "the retried Ticket to finish", { ms: 30_000 });
      const compaction = await second.core.read({ kind: "compaction", conversation: { ticketId } });
      assert.equal(compaction?.last?.requestId, `retry-compact:${ticketId}:2`);
      assert.equal(compaction?.last?.state, "compacted", "the request the crash left behind was adopted and finished");
      assert.ok(provider.stats.order.includes("summary"), "the summarizer ran");
      assert.ok(provider.stats.order.indexOf("summary") < provider.stats.order.indexOf("exec-retry"), "the compaction ended before the retry Assignment was sent");
      assert.equal(provider.stats.order.filter((entry) => entry === "exec-retry").length, 1, "one retry Assignment");
    } finally {
      await second.stop();
    }
  });
});

test("a compaction aborted while the retry waits: the Assignment is not sent on the context the provider refused", OPTIONS, async () => {
  await inTempDir(async (dir) => {
    const gate = deferred();
    const provider = refusingProvider({ summaryGate: gate.promise, summaryGateWhen: () => true });
    const ticketId = ticketIdOf(CONSOLE_SOURCE, "m1", 0);
    const builtin = { workRoot: join(dir, "work"), agentHome: join(dir, "home") };
    await withPivot({ main: mainThatAnswersInText(), exec: { ...provider, calls: [], conversations: [], whenCalls: async () => {} }, builtin, env: workDirEnv, messengerless: true, execContextWindow: 1_048_576 }, async ({ core, probe, storage }) => {
      await core.receive(consoleTrigger("m1", "please write hello.txt"));
      await waitForValue(async () => (reportsOf(await probe.mainMessages(), "failed") > 0 ? { value: true } : undefined), "the failed Report");
      await probe.mainIdle();

      assert.equal((await core.retry({ ticketId })).result, "retried");
      // The retry's compaction reaches its summarizer and waits there; a person stops the compaction meanwhile. The abort
      // cannot end the task while the summarizer is held, so it is asked for, the summarizer released, then awaited.
      await waitForValue(async () => (provider.stats.summaries > 0 ? { value: true } : undefined), "the retry's summarizer to start");
      const aborting = core.abortCompaction({ conversation: { ticketId } });
      await waitForValue(async () => {
        const page = await storage.scanTasks({ kind: "pi.compaction" }, 20, undefined, ctx);
        return page.items.some((task) => task.abortRequested) ? { value: true } : undefined;
      }, "the compaction to be marked aborted");
      gate.resolve();
      assert.ok((await aborting).aborted >= 1, "the compaction was aborted");

      const second = await waitForValue(async () => {
        const messages = await probe.mainMessages();
        return reportsOf(messages, "failed") > 1 ? { value: messages } : undefined;
      }, "the failed Report of the retry");
      await probe.mainIdle();
      assert.equal(provider.stats.retried, 0, "no retry Assignment was sent");
      assert.equal(provider.stats.refused, 1, "the provider saw the refused request once");
      const compaction = await core.read({ kind: "compaction", conversation: { ticketId } });
      assert.equal(compaction?.last?.state, "aborted");
      assert.ok(second.value.some((message) => message.text.includes("aborted")), "the Report says the compaction was aborted");
    });
  });
});
