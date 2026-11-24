import { defineTool, type ToolRegistration } from "@earendil-works/pi-durable";
import { arr, obj, oneOf, opt, type Static } from "@earendil-works/pi-schema";
import { findingSchema, isDefect, type Finding } from "./finding.ts";
import { readGraphText } from "@pivot/extension-api";
import { EMPTY_LEDGER, judgedSchema, ledgerOf, previousSchema, verdictRefusal, type Judged, type Previous } from "./ledger.ts";
import { entriesOf, toolResults } from "./transcript.ts";

export const verdictParameters = obj({
  verdict: oneOf(["pass", "fail"] as const, { description: "pass: the work does what the request asks. fail: it does not" }),
  findings: opt(arr(findingSchema)),
  criteria: opt(arr(judgedSchema)),
  previous: opt(arr(previousSchema, { description: "One item for each defect left open by an earlier review, as given to you. Omit when none were given" })),
});
export type VerdictArgs = Static<typeof verdictParameters>;

export interface Verdict {
  readonly verdict: "pass" | "fail";
  readonly findings: readonly Finding[];
  readonly criteria?: readonly Judged[];
  readonly previous?: readonly Previous[];
}

export const VERDICT_PREFIX = "verdict ";

export { isDefect, type Finding };

export function failsWithoutDefect(args: VerdictArgs): boolean {
  return args.verdict === "fail" && !(args.findings ?? []).some(isDefect) && !(args.previous ?? []).some((item) => item.status === "open");
}

export function parseVerdict(text: string): Verdict | undefined {
  if (!text.startsWith(VERDICT_PREFIX)) return undefined;
  try {
    const value = JSON.parse(text.slice(VERDICT_PREFIX.length)) as Partial<Verdict>;
    if (value.verdict !== "pass" && value.verdict !== "fail") return undefined;
    const criteria = Array.isArray(value.criteria) && value.criteria.length > 0 ? { criteria: value.criteria } : {};
    const previous = Array.isArray(value.previous) && value.previous.length > 0 ? { previous: value.previous } : {};
    return { verdict: value.verdict, findings: Array.isArray(value.findings) ? value.findings : [], ...criteria, ...previous };
  } catch {
    return undefined;
  }
}

export function verdictTool(): ToolRegistration {
  return defineTool({
    name: "verdict",
    description: [
      "Deliver your judgement of the work, once, as your last action.",
      "`fail` needs at least one defect: a finding with both `command` and `output`, what you ran and what it printed, or a",
      "previous defect you show is still open. A finding without them is a note; notes ride along with a `pass` and do not",
      "block. Judge every criterion you were given, and account for every defect left open by an earlier review in",
      "`previous`. Only a verdict given inside a `review` counts.",
    ].join(" "),
    parameters: verdictParameters,
    callers: ["model"],
    deferred: true,
    async execute(args, api, context) {
      const parent = (await api.commit((tx) => tx.conversation(api.conversationId), context))?.owner?.conversationId;
      const ledger = parent === undefined ? EMPTY_LEDGER : ledgerOf(toolResults(await entriesOf(api, parent, context)));
      const cwd = api.env?.cwd;
      const graphExists = cwd !== undefined && (await readGraphText(cwd)) !== undefined;
      const refusal = verdictRefusal(args, ledger, graphExists);
      if (refusal !== undefined) return { output: [{ type: "text", text: refusal }], isError: true };
      if (failsWithoutDefect(args)) {
        return {
          output: [{ type: "text", text: "A fail verdict needs at least one defect shown by running something: a finding with `command` and `output`. Run a command that shows the defect, or give a pass verdict with your findings as notes." }],
          isError: true,
        };
      }
      const criteria = args.criteria ?? [];
      const previous = args.previous ?? [];
      const verdict: Verdict = {
        verdict: args.verdict,
        findings: args.findings ?? [],
        ...(criteria.length === 0 ? {} : { criteria }),
        ...(previous.length === 0 ? {} : { previous }),
      };
      return { output: [{ type: "text", text: `${VERDICT_PREFIX}${JSON.stringify(verdict)}` }] };
    },
  });
}
