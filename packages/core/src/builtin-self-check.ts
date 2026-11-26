import { setTimeout as delay } from "node:timers/promises";
import { readPrompt } from "./prompt-files.ts";
import type { ExecutorConversation, ExecutorRun, ExtensionCore } from "@pivot/extension-api";

// Completion is the Executor's job; the core never judges it. The section tells the session to check its own work before it reports;
// the loop continues a run the Host cut off, nudges a session that ended without reporting, and finally reports failed.

export const SELF_CHECK_SECTION_KEY = "pivot-self-check";

export const SELF_CHECK_TEXT = readPrompt("self-check.md");

export const NUDGE_TEXT = readPrompt("self-check-nudge.md");

export const CONTINUE_TEXT = readPrompt("self-check-continue.md");

const MAX_NUDGES = 2;

// A run the Harness cut off is not the session's decision to stop working: the loop continues it without spending a nudge,
// so a Ticket that needs more than one `maxTurns` window still finishes. Bounded on purpose: a Ticket whose every run is
// cut off ends with a `failed` Report that names the reason, which is the honest end, instead of running for ever.
export const MAX_CONTINUES = 3;

// allow-comment: only failures in a row count; fixenv-r (2026-11-26) failed two working Tickets on a 504 burst with a lifetime count
export const MAX_MODEL_ERRORS = 3;

// allow-comment: a failure that repeats after each working answer (a context too long to send) must still end the Ticket
export const MAX_MODEL_ERROR_CONTINUES = MAX_CONTINUES * MAX_MODEL_ERRORS;

// allow-comment: doubling 60/120/240 s spans a several-minute outage; a duration the owner allowed on 2026-11-26
export const MODEL_ERROR_BACKOFF_MS = 60_000;

// allow-comment: an unref'd timer that an abort ends early, so a stopped Ticket's loop does not wait out its backoff
export const backoffSleep = (ms: number, signal?: AbortSignal): Promise<void> =>
  delay(ms, undefined, { ref: false, ...(signal === undefined ? {} : { signal }) }).catch(() => undefined);

export interface SelfCheckInput {
  readonly ticketId: string;
  readonly run: ExecutorRun;
  readonly conversation: ExecutorConversation;
  readonly core: ExtensionCore;
  // True once the Executor was stopped for this Ticket; the loop then submits and reports nothing more.
  isStopped(): boolean;
  // The fixed submission key of the n-th nudge (n from 1), scoped by the caller: an Assignment uses nudge:<number>:<n>,
  // a delivery nudge:<delivery key>:<n>.
  nudgeKey(n: number): string;
  // The fixed submission key of the n-th continue (n from 1), scoped the same way (continue:<number>:<n>).
  continueKey(n: number): string;
  // allow-comment: test seams; the defaults are an unref'd timer and the wall clock
  sleep?(ms: number): Promise<void>;
  now?(): number;
}

// Awaits each run's outcome. Rules in order: a reported run ends the loop; an aborted run ends it; a run cut off at the turn
// limit is continued, at most MAX_CONTINUES times; a `model_error` run is continued after a backoff until MAX_MODEL_ERRORS
// in a row with no working answer between them, or MAX_MODEL_ERROR_CONTINUES in all; any limit reports failed; a run that ended without a Report
// gets a nudge, and after the last nudge also ending unreported the loop reports failed. The keys are fixed, so after a
// restart the loop is re-walked from its first submission: each submit returns the original run and `reported` comes from
// the core's durable ledger.
export async function runSelfCheck(input: SelfCheckInput): Promise<void> {
  const sleep = input.sleep ?? backoffSleep;
  const now = input.now ?? Date.now;
  let run = input.run;
  let nudges = 0;
  let continues = 0;
  let cutoffs = 0;
  let errors = 0;
  let failures = 0;
  for (;;) {
    const outcome = await run.outcome;
    if (input.isStopped()) return;
    if (outcome.reported || outcome.status === "aborted") return;
    if (outcome.status === "unanswered" && outcome.reason === "model_error") {
      errors = outcome.progressed === true ? 1 : errors + 1;
      failures += 1;
      if (errors > MAX_MODEL_ERRORS || failures > MAX_MODEL_ERROR_CONTINUES) {
        await input.core.report({
          ticketId: input.ticketId,
          state: "failed",
          text:
            errors > MAX_MODEL_ERRORS
              ? `The model provider failed ${errors} times in a row (model_error) with no working answer between them, so the Executor Session could not go on; the work is unfinished.`
              : `The model provider failed ${failures} times on this Assignment (model_error), so the Executor Session could not go on; the work is unfinished.`,
          ...(outcome.text === undefined ? {} : { evidence: `Last session text: ${outcome.text}` }),
        });
        return;
      }
      // allow-comment: a Recovery re-walk reaches old runs long after they ended; only what is left of the backoff is waited
      const wait = MODEL_ERROR_BACKOFF_MS * 2 ** (errors - 1) - (outcome.endedAt === undefined ? 0 : Math.max(0, now() - outcome.endedAt));
      if (wait > 0) await sleep(wait);
      if (input.isStopped()) return;
      continues += 1;
      run = await input.conversation.submit(CONTINUE_TEXT, input.continueKey(continues));
      continue;
    }
    if (outcome.status === "unanswered" && outcome.reason === "turn_limit") {
      if (cutoffs >= MAX_CONTINUES) {
        await input.core.report({
          ticketId: input.ticketId,
          state: "failed",
          text: `The Executor Session ran ${MAX_CONTINUES + 1} runs that the Host cut off (${outcome.reason}) and never reported a result; the work is unfinished.`,
          ...(outcome.text === undefined ? {} : { evidence: `Last session text: ${outcome.text}` }),
        });
        return;
      }
      cutoffs += 1;
      errors = 0;
      continues += 1;
      run = await input.conversation.submit(CONTINUE_TEXT, input.continueKey(continues));
      continue;
    }
    if (nudges >= MAX_NUDGES) {
      await input.core.report({
        ticketId: input.ticketId,
        state: "failed",
        text: `The Executor Session ended ${MAX_NUDGES + 1} runs without reporting.`,
        ...(outcome.text === undefined ? {} : { evidence: `Last session text: ${outcome.text}` }),
      });
      return;
    }
    errors = 0;
    nudges += 1;
    run = await input.conversation.submit(NUDGE_TEXT, input.nudgeKey(nudges));
  }
}
