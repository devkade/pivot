import assert from "node:assert/strict";
import { test } from "node:test";
import { fauxAssistantMessage, fauxText } from "@earendil-works/pi-ai/providers/faux";
import { MAIN_MAX_MODEL_ERRORS, MAIN_MODEL_ERROR_BACKOFF_MS } from "../src/main-retry.ts";
import { consoleTrigger, say, scripted, withPivot } from "./kit.ts";

const OPTIONS = { timeout: 30_000 };
const BUILTIN = { workRoot: "/tmp/pivot-main-retry-work", agentHome: "/tmp/pivot-main-retry-home" };

// allow-comment: not a message pi-ai retries itself, so the run ends with `model_error` at once
const failed = () => fauxAssistantMessage([fauxText("")], { stopReason: "error", errorMessage: "provider rejected the request" });

// allow-comment: backoffs are recorded instead of waited out
function recordedSleeps() {
  const sleeps: number[] = [];
  return {
    sleeps,
    testHooks: {
      async mainRetrySleep(ms: number) {
        sleeps.push(ms);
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
    assert.deepEqual(sleeps, [MAIN_MODEL_ERROR_BACKOFF_MS]);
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
    assert.deepEqual(sleeps, [1, 2, 4].map((n) => n * MAIN_MODEL_ERROR_BACKOFF_MS), "no backoff after the last allowed failure");
    await core.receive(consoleTrigger("m2", "are you there?"));
    await main.whenCalls(MAIN_MAX_MODEL_ERRORS + 2);
    await probe.mainIdle();
    assert.ok(main.calls[MAIN_MAX_MODEL_ERRORS + 1]!.text.includes("are you there?"), "the call after the failures is the new message, not a continue");
  });
});
