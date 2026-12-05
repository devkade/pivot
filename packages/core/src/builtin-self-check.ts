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

// The reasons a run ended without an answer that a continue carries on from. `turn_limit` is the Host's turn cap (measured:
// 24 submissions on 16 of 51 Tickets in the dev instance); `model_error` is a provider failure after its own retries. Both
// leave the work unfinished and the conversation intact, and neither is the session choosing to stop.
const CONTINUE_REASONS: ReadonlySet<string> = new Set(["turn_limit", "model_error"]);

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
}

// Awaits each run's outcome. Rules in order: a reported run ends the loop; an aborted run ends it; a run the Host cut off
// (`turn_limit`, `model_error`) is continued, at most MAX_CONTINUES times, and the last one reports failed; a run that
// ended answered or unanswered without a Report while a job of the Ticket runs ends the loop (the job's end starts the
// next run); any other such run gets a nudge (keys from nudgeKey), and after the last nudge also ending unreported the
// loop reports failed. The keys are fixed, so after a restart the loop is re-walked from its first
// submission: each submit returns the original run and `reported` comes from the core's durable ledger.
export async function runSelfCheck(input: SelfCheckInput): Promise<void> {
  let run = input.run;
  let nudges = 0;
  let continues = 0;
  for (;;) {
    const outcome = await run.outcome;
    if (input.isStopped()) return;
    if (outcome.reported || outcome.status === "aborted") return;
    if (outcome.status === "unanswered" && outcome.reason !== undefined && CONTINUE_REASONS.has(outcome.reason)) {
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
