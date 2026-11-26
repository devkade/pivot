import assert from "node:assert/strict";
import { test } from "node:test";
import { fauxAssistantMessage, fauxText } from "@earendil-works/pi-ai/providers/faux";
import { MAIN_MAX_MODEL_ERRORS, MAIN_MODEL_ERROR_BACKOFF_MS } from "../src/main-retry.ts";
import { once } from "node:events";
import { MemoryStorage } from "@earendil-works/pi-durable/storage/memory";
import { consoleTrigger, say, scripted, startPivot, withPivot } from "./kit.ts";
import { shield } from "./recovery-kit.ts";

const OPTIONS = { timeout: 30_000 };
const BUILTIN = { workRoot: "/tmp/pivot-main-retry-work", agentHome: "/tmp/pivot-main-retry-home" };

// allow-comment: not a message pi-ai retries itself, so the run ends with `model_error` at once
const failed = () => fauxAssistantMessage([fauxText("")], { stopReason: "error", errorMessage: "provider rejected the request" });

// allow-comment: backoffs are recorded in backoff units (a wait is the backoff less the milliseconds since the failure)
function recordedSleeps() {
  const sleeps: number[] = [];
  return {
    sleeps,
    testHooks: {
      async mainRetrySleep(ms: number) {
        sleeps.push(Math.ceil(ms / MAIN_MODEL_ERROR_BACKOFF_MS));
      },
    },
  };
}

// allow-comment: fixenv-r trial 14 (2026-11-26): one provider failure left Main idle with the message unanswered for 37 minutes
test("a Main run that a provider failure ended is continued after a backoff and answers", OPTIONS, async () => {
  const main = scripted((_last, index) => (index === 0 ? failed() : say("answered after the failure")));
  const { sleeps, testHooks } = recordedSleeps();
  await withPivot({ main, testHooks, messengerless: true, builtin: BUILTIN }, async ({ core, probe }) => {
    await core.receive(consoleTrigger("m1", "hello"));
    await main.whenCalls(2);
    await probe.mainIdle();
    assert.equal(main.calls.length, 2, "one failed call, one continued call");
    assert.deepEqual(sleeps, [1]);
    const messages = await probe.mainMessages();
    assert.ok(messages.some((message) => message.role === "assistant" && message.text === "answered after the failure"));
  });
});

test("Main stops continuing after MAIN_MAX_MODEL_ERRORS failures in a row and the next message starts a run of its own", OPTIONS, async () => {
  const main = scripted((_last, index) => (index <= MAIN_MAX_MODEL_ERRORS ? failed() : say("back")));
  const { sleeps, testHooks } = recordedSleeps();
  await withPivot({ main, testHooks, messengerless: true, builtin: BUILTIN }, async ({ core, probe }) => {
    await core.receive(consoleTrigger("m1", "hello"));
    await main.whenCalls(MAIN_MAX_MODEL_ERRORS + 1);
    await probe.mainIdle();
    assert.deepEqual(sleeps, [1, 2, 4], "no backoff after the last allowed failure");
    await core.receive(consoleTrigger("m2", "are you there?"));
    await main.whenCalls(MAIN_MAX_MODEL_ERRORS + 2);
    await probe.mainIdle();
    assert.ok(main.calls[MAIN_MAX_MODEL_ERRORS + 1]!.text.includes("are you there?"), "the call after the failures is the new message, not a continue");
  });
});

test("a failure found at boot that is older than the whole backoff is left alone; the next message starts Main", OPTIONS, async () => {
  const main = scripted((_last, index) => (index === 0 ? failed() : say("back")));
  const storage = new MemoryStorage();
  const held = {
    mainRetrySleep: (_ms: number, signal: AbortSignal) => once(signal, "abort").then(() => undefined),
  };
  const first = await startPivot({ main, testHooks: held, messengerless: true, builtin: BUILTIN, storage: shield(storage) });
  await first.core.receive(consoleTrigger("m1", "hello"));
  await main.whenCalls(1);
  await first.probe.mainIdle();
  await first.stop();

  const { sleeps, testHooks } = recordedSleeps();
  const later = () => Date.now() + 2 * 3_600_000;
  await withPivot({ main, testHooks, messengerless: true, builtin: BUILTIN, storage: shield(storage), now: later }, async ({ core, probe }) => {
    await probe.mainIdle();
    assert.deepEqual(sleeps, [], "no continue is scheduled for a failure two hours old");
    assert.equal(main.calls.length, 1);
    await core.receive(consoleTrigger("m2", "are you there?"));
    await main.whenCalls(2);
    await probe.mainIdle();
    assert.ok(main.calls[1]!.text.includes("are you there?"));
  });
});
