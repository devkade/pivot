import type { Context } from "@earendil-works/chord";
import type { ToolExecutionApi, ToolRegistration, Wrap } from "@earendil-works/pi-durable";
import { findingsLine, readLedger, type ReviewLedgerValue } from "./ledger.ts";

export interface GateOptions {
  rounds: number;
  reviewConfigured(): boolean;
}

const NON_CLAIMS = new Set(["progress", "idle", "dropped"]);

export function refusalText(state: string, ledger: ReviewLedgerValue, rounds: number, reviewConfigured: boolean): string | undefined {
  if (NON_CLAIMS.has(state)) return undefined;
  if (!reviewConfigured) return undefined;
  if (!ledger.reviewed) {
    if (state === "blocked") return undefined;
    return `report ${state} refused: no review has judged this work yet. Call delegate with the reviewer role, then report again.`;
  }
  if (ledger.lastVerdict !== "fail") return undefined;
  if (ledger.rounds >= rounds) {
    return [
      `report ${state} refused: the review has failed ${ledger.rounds} times, which is the limit, so this Ticket needs a person.`,
      `Report blocked instead, naming what still fails:`,
      findingsLine(ledger.findings),
    ].join("\n");
  }
  return [
    `report ${state} refused: the review failed with ${rounds - ledger.rounds} round(s) left.`,
    `Fix these and delegate to the reviewer again:`,
    findingsLine(ledger.findings),
  ].join("\n");
}

function hasStringState(args: unknown): args is { state: string } {
  return typeof args === "object" && args !== null && "state" in args && typeof args.state === "string";
}

export interface RefuseResult {
  readonly output: readonly { readonly type: "text"; readonly text: string }[];
  readonly isError: true;
}

export const GATED_TOOL = "report";

export function gateWrap(options: GateOptions): Wrap<ToolRegistration> {
  const wrapped: Wrap<ToolRegistration> = { tool: GATED_TOOL, wrap: (inner: ToolRegistration) => ({
    ...inner,
    async execute(args: unknown, api: ToolExecutionApi, context: Context) {
      if (!hasStringState(args)) return inner.execute(args, api, context);
      const { state } = args;
      const cwd = api.env?.cwd;
      if (cwd === undefined) return inner.execute(args, api, context);
      const ledger = await readLedger(cwd);
      const refusal = refusalText(state, ledger, options.rounds, options.reviewConfigured());
      if (refusal === undefined) return inner.execute(args, api, context);
      return { output: [{ type: "text", text: refusal }], isError: true } satisfies RefuseResult;
    },
  }) };
  return wrapped;
}
