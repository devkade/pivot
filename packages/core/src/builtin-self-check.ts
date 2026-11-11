import { readInstruction } from "./instruction-files.ts";
import type { ExecutorConversation, ExecutorRun, ExtensionCore } from "@pivot/extension-api";

// Completion is the Executor's job; the core never judges it. The section tells the session to check its own work before it reports;
// the loop nudges a session that ended without reporting, and gives up with a failed Report.

export const SELF_CHECK_SECTION_KEY = "pivot-self-check";

export const SELF_CHECK_TEXT = readInstruction("self-check.md");

export const NUDGE_TEXT = "You ended without reporting; check your work and call report.";

const MAX_NUDGES = 2;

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
}

// Awaits each run's outcome. Rules in order: a reported run ends the loop; an aborted run ends it; a run that ended
// answered or unanswered (a fault: model error, restart limit) without a Report gets a nudge (keys from nudgeKey), and
// after the last nudge also ending unreported the loop reports failed. The keys are fixed, so after a restart the loop is
// re-walked from its first submission: each submit returns the original run and `reported` comes from the core's durable ledger.
export async function runSelfCheck(input: SelfCheckInput): Promise<void> {
  let run = input.run;
  for (let nudge = 1; ; nudge++) {
    const outcome = await run.outcome;
    if (input.isStopped()) return;
    if (outcome.reported || outcome.status === "aborted") return;
    if (nudge > MAX_NUDGES) {
      await input.core.report({
        ticketId: input.ticketId,
        state: "failed",
        text: `The Executor Session ended ${MAX_NUDGES + 1} runs without reporting.`,
        ...(outcome.text === undefined ? {} : { evidence: `Last session text: ${outcome.text}` }),
      });
      return;
    }
    run = await input.conversation.submit(NUDGE_TEXT, input.nudgeKey(nudge));
  }
}
