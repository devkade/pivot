import type { Context } from "@earendil-works/chord";
import type { ToolExecutionApi, ToolRegistration, Wrap } from "@earendil-works/pi-durable";
import { workDigest } from "./digest.ts";
import { parseReviewHead, REVIEW_TOOL, type ReviewOutcome } from "./review.ts";
import { entriesOf, toolResults } from "./transcript.ts";

export const GATED_TOOL = "report";

export interface ReviewHistory {
  readonly latest: ReviewOutcome | undefined;
  readonly failures: number;
}

export function reviewHistory(results: readonly { toolName: string; isError: boolean; text: string }[]): ReviewHistory {
  let latest: ReviewOutcome | undefined;
  let failures = 0;
  for (const result of results) {
    if (result.toolName !== REVIEW_TOOL || result.isError) continue;
    const outcome = parseReviewHead(result.text);
    if (outcome === undefined) continue;
    latest = outcome;
    if (outcome.verdict === "fail") failures += 1;
  }
  return { latest, failures };
}

export function refusalText(state: string, history: ReviewHistory, digestNow: string | undefined, rounds: number): string | undefined {
  if (state !== "ready") return undefined;
  const { latest, failures } = history;
  if (latest === undefined) return "report ready refused: no independent review has judged this work. Call `review`, then report again.";
  if (latest.verdict === "fail") {
    if (failures >= rounds) {
      return `report ready refused: the review has failed ${failures} times, which is the limit. Report blocked instead, naming the defects and unmet criteria that remain.`;
    }
    return "report ready refused: the latest review failed. Fix the defects and unmet criteria it named, call `review` again, then report.";
  }
  if (digestNow !== latest.digest) return "report ready refused: files changed after the review passed. Call `review` again, then report.";
  return undefined;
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
        const history = reviewHistory(toolResults(await entriesOf(api, api.conversationId, context)));
        const cwd = api.env?.cwd;
        const digestNow = history.latest?.verdict === "pass" && cwd !== undefined ? await workDigest(cwd) : undefined;
        const refusal = refusalText(args.state, history, digestNow, rounds);
        if (refusal === undefined) return inner.execute(args, api, context);
        return { output: [{ type: "text" as const, text: refusal }], isError: true };
      },
    }),
  };
}
