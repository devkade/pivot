// The gate: a wrap on the core's `report` tool that refuses a claim no reviewer has judged.
//
// Why a wrap and not a change to the core: the core's rule is that it never judges completion (GLOSSARY: Ready), and that
// rule stays true. This is an Executor-scoped extension deciding what *its* session may claim, so a Pivot with the entry
// off keeps exactly today's behaviour. `wrapTool` resolves by tool name at request time (`harness/agent.js:212-217`), so
// nothing here needs a reference to the core's tool object — and the wrapper must keep the name `report`, because a
// wrapper that renames drops its target.
import type { Context } from "@earendil-works/chord";
import type { ToolExecutionApi, ToolRegistration, Wrap } from "@earendil-works/pi-durable";
import { findingsLine, readLedger, type ReviewLedgerValue } from "./ledger.ts";

export interface GateOptions {
  // How many failed reviews a session may collect before a person decides.
  rounds: number;
  // True when a reviewer role is configured. With none, the gate has nothing to wait for and must not block a claim.
  reviewConfigured(): boolean;
}

// What a session may report while a review is outstanding. `progress`, `idle` and a note never claim anything.
const NON_CLAIMS = new Set(["progress", "idle", "dropped"]);

// One refusal sentence per state, so the refusal tells the session what to do next rather than only what it cannot do.
export function refusalText(state: string, ledger: ReviewLedgerValue, rounds: number, reviewConfigured: boolean): string | undefined {
  if (NON_CLAIMS.has(state)) return undefined;
  if (!reviewConfigured) return undefined;
  if (!ledger.reviewed) {
    // Nothing has been claimed yet, so nothing needs judging. `ready` and `failed` are claims of an outcome and must wait;
    // `blocked` is a session saying it cannot go on, which is exactly what a person should see rather than a review.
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

// The wrap, by name only. `wrapTool` is `{ tool: name, wrap }` (`harness/define.js`), and it applies to whichever tool won
// that name, so this extension never needs a reference to the core's `report` — which it could not get anyway, since a
// core internal is out of an extension's reach (B10).
export const GATED_TOOL = "report";

// The wrapper. It reads the ledger from this conversation's work directory, which is the only durable place an extension
// may keep its own state (B9 forbids a document). No Ticket lookup is involved.
export function gateWrap(options: GateOptions): Wrap<ToolRegistration> {
  const wrapped: Wrap<ToolRegistration> = { tool: GATED_TOOL, wrap: (inner: ToolRegistration) => ({
    ...inner,
    async execute(args: unknown, api: ToolExecutionApi, context: Context) {
      // Narrowed, not cast: the argument object is the tool's own schema shape, but the wrapper sees it as its generic
      // type, so a checked read is what keeps a missing field from being read as an empty claim.
      if (!hasStringState(args)) return inner.execute(args, api, context);
      const { state } = args;
      // The ledger of this conversation's work directory. A conversation with no environment, or one whose directory has
      // no ledger yet, reads as empty, so the gate fails closed without a special case.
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
