import { defineTool, type ToolRegistration } from "@earendil-works/pi-durable";
import { arr, obj, oneOf, opt, type Static } from "@earendil-works/pi-schema";
import { findingSchema, findingSchemaB1, isDefect, type Finding } from "./finding.ts";
import { readGraphText } from "@pivot/extension-api";
import { EMPTY_LEDGER, judgedSchema, judgedSchemaB1, ledgerOf, previousSchema, unmetCriteria, verdictRefusal, type Judged, type Previous } from "./ledger.ts";
import { entriesOf, toolResults } from "./transcript.ts";

const PREVIOUS_DESCRIPTION = "One item for each defect left open by an earlier review, as given to you. Omit when none were given";

export const verdictParameters = obj({
  verdict: oneOf(["pass", "fail"] as const, { description: "pass: the work does what the request asks. fail: it does not" }),
  findings: opt(arr(findingSchema)),
  criteria: opt(arr(judgedSchema)),
  previous: opt(arr(previousSchema, { description: PREVIOUS_DESCRIPTION })),
});

export const verdictParametersB1 = obj({
  verdict: oneOf(["pass", "fail"] as const, { description: "pass: every criterion is met and no defect stands. fail: a defect stands, or a criterion is missed or unproven" }),
  findings: opt(arr(findingSchemaB1)),
  criteria: opt(arr(judgedSchemaB1)),
  previous: opt(arr(previousSchema, { description: PREVIOUS_DESCRIPTION })),
});
export type VerdictArgs = Static<typeof verdictParametersB1>;

export interface Verdict {
  readonly verdict: "pass" | "fail";
  readonly findings: readonly Finding[];
  readonly criteria?: readonly Judged[];
  readonly previous?: readonly Previous[];
}

export const VERDICT_PREFIX = "verdict ";

export { isDefect, type Finding };

export function failsWithoutDefect(args: VerdictArgs, bundle1 = false): boolean {
  return (
    args.verdict === "fail" &&
    !(args.findings ?? []).some((finding) => isDefect(finding, bundle1)) &&
    !(args.previous ?? []).some((item) => item.status === "open") &&
    !(bundle1 && unmetCriteria(args.criteria).some((item) => item.evidence.trim() !== ""))
  );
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

const DESCRIPTION = [
  "Deliver your judgement of the work, once, as your last action.",
  "`fail` needs at least one defect: a finding with both `command` and `output`, what you ran and what it printed, or a",
  "previous defect you show is still open. A finding without them is a note; notes ride along with a `pass` and do not",
  "block. Judge every criterion you were given, and account for every defect left open by an earlier review in",
  "`previous`. Only a verdict given inside a `review` counts.",
].join(" ");

const DESCRIPTION_B1 = [
  "Deliver your judgement of the work, once, as your last action.",
  "`pass` needs every criterion met and no defect standing. `fail` needs at least one defect: a finding with both",
  "`command` and `output`, what you ran and what it printed, or a previous defect you show is still open; or a",
  "criterion you judge `missed` or `unproven`, with `evidence` saying what you ran and why it is not met or what would",
  "show it met. A finding without `command` and `output`, or marked `kind: note` (it breaks no criterion), is a note; notes ride along with a verdict and do not block even when they carry a command and output.",
  "Judge every criterion you were given, and account for every defect left open by an earlier review in `previous`.",
  "Only a verdict given inside a `review` counts.",
].join(" ");

const NEEDS_DEFECT = "A fail verdict needs at least one defect shown by running something: a finding with `command` and `output`. Run a command that shows the defect, or give a pass verdict with your findings as notes.";
const NEEDS_DEFECT_B1 = "A fail verdict needs at least one defect shown by running something (a finding with `command` and `output`), or a criterion judged missed or unproven with evidence. Run a command that shows the defect, or give a pass verdict with your findings as notes.";

export function verdictTool(bundle1 = false): ToolRegistration {
  return defineTool({
    name: "verdict",
    description: bundle1 ? DESCRIPTION_B1 : DESCRIPTION,
    parameters: (bundle1 ? verdictParametersB1 : verdictParameters) as typeof verdictParametersB1,
    callers: ["model"],
    deferred: true,
    async execute(args, api, context) {
      const parent = (await api.commit((tx) => tx.conversation(api.conversationId), context))?.owner?.conversationId;
      const ledger = parent === undefined ? EMPTY_LEDGER : ledgerOf(toolResults(await entriesOf(api, parent, context)));
      const cwd = api.env?.cwd;
      const graphExists = cwd !== undefined && (await readGraphText(cwd)) !== undefined;
      const refusal = verdictRefusal(args, ledger, graphExists, bundle1);
      if (refusal !== undefined) return { output: [{ type: "text", text: refusal }], isError: true };
      if (failsWithoutDefect(args, bundle1)) {
        return {
          output: [{ type: "text", text: bundle1 ? NEEDS_DEFECT_B1 : NEEDS_DEFECT }],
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
