import type { Context } from "@earendil-works/chord/context";
import type { ToolExecutionApi, ToolRegistration, Wrap } from "@earendil-works/pi-durable";
import { workDigest } from "./digest.ts";
import { budgetStart, reviewHistory, reviewsWord, UNJUDGED_LIMIT, type ReviewHistory } from "./review.ts";
import { entriesOf, toolResults } from "./transcript.ts";

export const GATED_TOOL = "report";

function left(rounds: number, reviews: number, bundle1: boolean): string {
  if (bundle1) return ` ${reviewsWord(rounds - reviews)} left for this request, the last one ends the review.`;
  const n = rounds - reviews;
  return ` ${n} review${n === 1 ? "" : "s"} left for this Ticket.`;
}

function unjudgedRefusal(unjudged: number): string {
  return `report ready refused: the reviewer ended without a verdict ${unjudged} times, which is the limit. Report blocked instead, saying the review could not judge this work.`;
}

// allow-comment: the budget counts passes too, so a pass that is then edited still spends a review
// `rounds` is the Ticket's review budget: every review counts, pass or fail; once spent without a clean pass, report blocked.
// With bundle1 the budget is one request's (it restarts at each message from the person), only a failing review counts, and a review that ends without a verdict does not.
export function refusalText(state: string, history: ReviewHistory, digestNow: string | undefined, rounds: number, bundle1 = false): string | undefined {
  if (state !== "ready") return undefined;
  const { latest } = history;
  const reviews = bundle1 ? history.failures ?? 0 : history.reviews;
  const unjudged = history.unjudged ?? 0;
  if (latest === undefined) {
    if (unjudged >= UNJUDGED_LIMIT) return unjudgedRefusal(unjudged);
    return "report ready refused: no independent review has judged this work. Call `review`, then report again.";
  }
  if (latest.verdict === "pass" && digestNow === latest.digest) return undefined;
  if (unjudged >= UNJUDGED_LIMIT) return unjudgedRefusal(unjudged);
  if (reviews >= rounds) {
    const why = latest.verdict === "fail" ? "failed" : "passed, but files changed after it";
    if (bundle1) return `report ready refused: this request has had ${reviewsWord(rounds)}, which is the limit, and the latest ${why}. Report blocked instead, naming the defects and unmet criteria that remain.`;
    return `report ready refused: this Ticket has used all ${rounds} reviews, which is the limit, and the latest ${why}. Report blocked instead, naming the defects that remain.`;
  }
  if (latest.verdict === "fail") {
    const named = bundle1 ? "defects and unmet criteria" : "defects";
    return `report ready refused: the latest review failed. Fix the ${named} it named, call \`review\` again, then report.${left(rounds, reviews, bundle1)}`;
  }
  return `report ready refused: files changed after the review passed. Call \`review\` again, then report.${left(rounds, reviews, bundle1)}`;
}

function isStateArgs(args: unknown): args is { state: string } {
  return typeof args === "object" && args !== null && "state" in args && typeof args.state === "string";
}

export function gateWrap(rounds: number, bundle1 = false): Wrap<ToolRegistration> {
  return {
    kind: "tool",
    tool: GATED_TOOL,
    wrap: (inner: ToolRegistration): ToolRegistration => ({
      ...inner,
      async execute(args: unknown, api: ToolExecutionApi, context: Context) {
        if (!isStateArgs(args) || args.state !== "ready") return inner.execute(args, api, context);
        const entries = await entriesOf(api, api.conversationId, context);
        const history = reviewHistory(toolResults(entries), bundle1 ? budgetStart(entries) : 0, bundle1);
        const cwd = api.env?.cwd;
        const digestNow = history.latest?.verdict === "pass" && cwd !== undefined ? await workDigest(cwd) : undefined;
        const refusal = refusalText(args.state, history, digestNow, rounds, bundle1);
        if (refusal === undefined) return inner.execute(args, api, context);
        return { output: [{ type: "text" as const, text: refusal }], isError: true };
      },
    }),
  };
}
