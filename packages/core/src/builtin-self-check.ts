import type { ExecutorConversation, ExecutorRun, PluginCore } from "@pivot/plugin-sdk";

// ADR 0001: completion is the Executor's job. The section tells the session to check its own work before it reports;
// the loop nudges a session that ended without reporting, and gives up with a failed Report.

export const SELF_CHECK_SECTION_KEY = "pivot-self-check";

export const SELF_CHECK_TEXT = [
  "You are working on one Ticket. When you believe the work is done, run your own checks first: run the commands,",
  "read the files, or run the tests that show the result is right.",
  "Then call the `report` tool with state \"ready\", a short summary a person can read as `text`, and what you checked",
  "(commands run and their results) as `evidence`.",
  "If a person's answer would let you continue, call `report` with state \"progress\" and `question` set to what you need to know,",
  "and keep working on whatever does not depend on it. Never call `ready` while a question is open.",
  "Use state \"blocked\" only when nothing more can happen until a person answers; send the same `question` with it.",
  "Use state \"idle\" only when there is truly nothing left to do.",
  "Answers arrive as messages that name a question id; continue with them. Call `report` with `withdraw` listing the id of a question you no longer need answered.",
  "If you cannot do the work, call `report` with state \"failed\" and say why. Never end a run without calling `report`.",
  "If the person asks you to drop the work, or it should not be done, call `report` with state \"dropped\" and say why.",
].join("\n");

export const NUDGE_TEXT = "You ended without reporting; check your work and call report.";

export const MAX_NUDGES = 2;

export interface SelfCheckInput {
  readonly ticketId: string;
  readonly run: ExecutorRun;
  readonly conversation: ExecutorConversation;
  readonly core: PluginCore;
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
