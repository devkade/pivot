import { isRetryableAssistantError, type AssistantMessage } from "@earendil-works/pi-ai";
import { isOverflow } from "./overflow.ts";
import { readPrompt } from "./prompt-files.ts";
import type { ExecutorConversation, ExecutorRun, ExtensionCore } from "@pivot/extension-api";

// The Executor checks its own work before a Ready; the core then judges that Ready against the plan card's criteria (P2b)
// when the Assignment started with one. The section tells the session to check its own work before it reports;
// the loop continues a run the Host cut off, resumes one a passing provider failure ended, nudges a session that ended without
// reporting, and finally reports failed.

export const SELF_CHECK_SECTION_KEY = "pivot-self-check";

export const SELF_CHECK_TEXT = readPrompt("self-check.md");

export const NUDGE_TEXT = readPrompt("self-check-nudge.md");

export const CONTINUE_TEXT = readPrompt("self-check-continue.md");

const MAX_NUDGES = 2;

// A run the Harness cut off is not the session's decision to stop working: the loop continues it without spending a nudge,
// so a Ticket that needs more than one `maxTurns` window still finishes. Bounded on purpose: a Ticket whose every run is
// cut off ends with a `failed` Report that names the reason, which is the honest end, instead of running for ever.
export const MAX_CONTINUES = 3;

// The Harness's turn cap (measured: 24 submissions on 16 of 51 Tickets in the dev instance) leaves the work unfinished and the
// conversation intact; it is not the session choosing to stop.
const CONTINUE_REASON = "turn_limit";

// A `model_error` is the provider's failure after Durable's own retries (`HarnessSettings.retry`), so sending the same
// conversation again at once repeats the same request. A failure that may pass (a rate limit, a server error, a dropped
// connection) is resumed after these waits, one resume per entry; any other, a context overflow above all, is not resumed:
// the same prompt gets the same refusal (#341: 25 refusals in two minutes) and the Ticket ends with a failed Report.
export const RESUME_AFTER_MINUTES: readonly number[] = [1, 5, 15, 30];

// pi-ai's own judgement of the provider's words, the one Durable's retry uses, plus the wording of #341's relay (overflow.ts).
// An overflow is never a passing failure: only a compaction makes the next request fit, which a retry does before it sends one.
function mayPass(detail: string | undefined): boolean {
  if (detail === undefined) return false;
  const message = { stopReason: "error", errorMessage: detail } as AssistantMessage;
  return isRetryableAssistantError(message) && !isOverflow(detail);
}

export interface SelfCheckInput {
  readonly ticketId: string;
  readonly run: ExecutorRun;
  readonly conversation: ExecutorConversation;
  readonly core: ExtensionCore;
  // True once the Executor was stopped for this Ticket; the loop then submits and reports nothing more.
  isStopped(): boolean;
  // True while a background job of this Ticket runs. A run that ends unreported then is waiting for it, as a run with work still going
  // does: the job's end is delivered as the next run, which a loop of its own follows, so this one ends without a nudge.
  waitingOnJob(): Promise<boolean>;
  // The fixed submission key of the n-th nudge (n from 1), scoped by the caller: an Assignment uses nudge:<number>:<n>,
  // a delivery nudge:<delivery key>:<n>.
  nudgeKey(n: number): string;
  // The fixed submission key of the n-th continue (n from 1), scoped the same way (continue:<number>:<n>).
  continueKey(n: number): string;
  // The fixed submission key of the n-th resume after a passing provider failure (n from 1), scoped the same way (resume:<number>:<n>).
  resumeKey(n: number): string;
  // Resolves after `ms` of wall-clock time. A resume waits here, so a restart in the meantime re-walks the loop and waits again.
  sleep(ms: number): Promise<void>;
}

// Awaits each run's outcome. Rules in order: a reported run ends the loop; an aborted run ends it; a run the Host cut off
// (`turn_limit`) is continued, at most MAX_CONTINUES times, and the last one reports failed; a run that ended in a
// `model_error` that may pass is resumed after RESUME_AFTER_MINUTES[n], and after the last resume (or at once, for one that
// may not pass) reports failed; a run that ended answered or unanswered without a Report while a job of the Ticket runs
// ends the loop (the job's end starts the next run); any other such run gets a nudge (keys from nudgeKey), and after the
// last nudge also ending unreported the
// loop reports failed. The keys are fixed, so after a restart the loop is re-walked from its first
// submission: each submit returns the original run and `reported` comes from the core's durable ledger.
export async function runSelfCheck(input: SelfCheckInput): Promise<void> {
  let run = input.run;
  let nudges = 0;
  let continues = 0;
  let resumes = 0;
  for (;;) {
    const outcome = await run.outcome;
    if (input.isStopped()) return;
    if (outcome.reported || outcome.status === "aborted") return;
    if (outcome.status === "unanswered" && outcome.reason === CONTINUE_REASON) {
      if (continues >= MAX_CONTINUES) {
        await input.core.report({
          ticketId: input.ticketId,
          state: "failed",
          text: `The Executor Session ran ${MAX_CONTINUES + 1} runs that the Host cut off (${outcome.reason}) and never reported a result; the work is unfinished.`,
          ...(outcome.text === undefined ? {} : { evidence: `Last session text: ${outcome.text}` }),
        });
        return;
      }
      continues += 1;
      run = await input.conversation.submit(CONTINUE_TEXT, input.continueKey(continues));
      continue;
    }
    if (outcome.status === "unanswered" && outcome.reason === "model_error") {
      const wait = mayPass(outcome.detail) ? RESUME_AFTER_MINUTES[resumes] : undefined;
      if (wait === undefined) {
        await input.core.report({
          ticketId: input.ticketId,
          state: "failed",
          text:
            resumes === 0
              ? `The model request failed and a resume cannot cure it (${outcome.detail ?? "no error text"}); the work is unfinished.`
              : `The model request kept failing after ${resumes} resumes (${outcome.detail ?? "no error text"}); the work is unfinished.`,
          ...(outcome.text === undefined ? {} : { evidence: `Last session text: ${outcome.text}` }),
        });
        return;
      }
      await input.sleep(wait * 60_000);
      if (input.isStopped()) return;
      resumes += 1;
      run = await input.conversation.submit(CONTINUE_TEXT, input.resumeKey(resumes));
      continue;
    }
    if (await input.waitingOnJob()) return;
    if (nudges >= MAX_NUDGES) {
      await input.core.report({
        ticketId: input.ticketId,
        state: "failed",
        text: `The Executor Session ended ${MAX_NUDGES + 1} runs without reporting.`,
        ...(outcome.text === undefined ? {} : { evidence: `Last session text: ${outcome.text}` }),
      });
      return;
    }
    nudges += 1;
    run = await input.conversation.submit(NUDGE_TEXT, input.nudgeKey(nudges));
  }
}
