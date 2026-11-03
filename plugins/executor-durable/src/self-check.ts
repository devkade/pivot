import type { ExecutorConversation, ExecutorRun, PluginCore } from "@pivot/plugin-sdk";

// ADR 0001: completion is the Executor's job. The section tells the session to check its own work before it reports;
// the loop nudges a session that ended without reporting, and gives up with a failed Report.

export const SELF_CHECK_SECTION_KEY = "pivot-self-check";

export const SELF_CHECK_TEXT = [
  "You are working on one Ticket. When you believe the work is done, run your own checks first: run the commands,",
  "read the files, or run the tests that show the result is right.",
  "Then call the `report` tool with state \"ready\", a short summary a person can read as `text`, and what you checked",
  "(commands run and their results) as `evidence`.",
  "If you cannot finish, call `report` with state \"blocked\" or \"failed\" and say why. Never end a run without calling `report`.",
].join("\n");

export const NUDGE_TEXT = "You ended without reporting; check your work and call report.";

export const MAX_NUDGES = 2;

export interface SelfCheckInput {
  readonly ticketId: string;
  readonly run: ExecutorRun;
  readonly conversation: ExecutorConversation;
  readonly core: PluginCore;
  // True once the plugin was stopped for this Ticket; the loop then submits and reports nothing more.
  isStopped(): boolean;
}

// Awaits each run's outcome. An answered run without a Report gets a nudge (keys nudge:1, nudge:2); after the last nudge
// also ends unreported, the loop reports failed. Any other outcome (reported, aborted, unanswered) ends the loop.
export async function runSelfCheck(input: SelfCheckInput): Promise<void> {
  let run = input.run;
  for (let nudge = 1; ; nudge++) {
    const outcome = await run.outcome;
    if (input.isStopped()) return;
    if (outcome.status !== "answered" || outcome.reported) return;
    if (nudge > MAX_NUDGES) {
      await input.core.report({
        ticketId: input.ticketId,
        state: "failed",
        text: `The Executor Session ended ${MAX_NUDGES + 1} runs without reporting.`,
        ...(outcome.text === undefined ? {} : { evidence: `Last session text: ${outcome.text}` }),
      });
      return;
    }
    run = await input.conversation.submit(NUDGE_TEXT, `nudge:${nudge}`);
  }
}
