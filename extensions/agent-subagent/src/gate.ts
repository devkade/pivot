import type { Context } from "@earendil-works/chord";
import type { ToolExecutionApi, ToolRegistration, Wrap } from "@earendil-works/pi-durable";
import { workDigest } from "./digest.ts";
import { budgetStart, reviewHistory, reviewsWord, UNJUDGED_LIMIT, type ReviewHistory } from "./review.ts";
import { entriesOf, toolResults } from "./transcript.ts";

export const GATED_TOOL = "report";

function left(rounds: number, reviews: number): string {
  return ` ${reviewsWord(rounds - reviews)} left for this request.`;
}

// allow-comment: the budget counts passes too, so a pass that is then edited still spends a review
// `rounds` is the review budget of one request (it restarts at each message from the person): every review with a verdict counts, pass or fail; one without a verdict does not.
export function refusalText(state: string, history: ReviewHistory, digestNow: string | undefined, rounds: number): string | undefined {
  if (state !== "ready") return undefined;
  const { latest, reviews, unjudged } = history;
  const unjudgedWhy = `the reviewer ended without a verdict ${unjudged} times, which is the limit. Report blocked instead, saying the review could not judge this work.`;
  if (latest === undefined) {
    if (unjudged >= UNJUDGED_LIMIT) return `report ready refused: ${unjudgedWhy}`;
    return "report ready refused: no independent review has judged this work. Call `review`, then report again.";
  }
  if (latest.verdict === "pass" && digestNow === latest.digest) return undefined;
  if (unjudged >= UNJUDGED_LIMIT) return `report ready refused: ${unjudgedWhy}`;
  if (reviews >= rounds) {
    const why = latest.verdict === "fail" ? "failed" : "passed, but files changed after it";
    return `report ready refused: this request has used all ${reviewsWord(rounds)}, which is the limit, and the latest ${why}. Report blocked instead, naming the defects and unmet criteria that remain.`;
  }
  if (latest.verdict === "fail") {
    return `report ready refused: the latest review failed. Fix the defects and unmet criteria it named, call \`review\` again, then report.${left(rounds, reviews)}`;
  }
  return `report ready refused: files changed after the review passed. Call \`review\` again, then report.${left(rounds, reviews)}`;
}

function isStateArgs(args: unknown): args is { state: string } {
  return typeof args === "object" && args !== null && "state" in args && typeof args.state === "string";
}

export function gateWrap(rounds: number): Wrap<ToolRegistration> {
  return {
    tool: GATED_TOOL,
    wrap: (inner: ToolRegistration): ToolRegistration => ({
      ...inner,
      async execute(args: unknown, api: ToolExecutionApi, context: Context) {
        if (!isStateArgs(args) || args.state !== "ready") return inner.execute(args, api, context);
        const entries = await entriesOf(api, api.conversationId, context);
        const history = reviewHistory(toolResults(entries), budgetStart(entries));
        const cwd = api.env?.cwd;
        const digestNow = history.latest?.verdict === "pass" && cwd !== undefined ? await workDigest(cwd) : undefined;
        const refusal = refusalText(args.state, history, digestNow, rounds);
        if (refusal === undefined) return inner.execute(args, api, context);
        return { output: [{ type: "text" as const, text: refusal }], isError: true };
      },
    }),
  };
}
