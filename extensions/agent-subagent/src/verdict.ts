import { defineTool, type ToolRegistration } from "@earendil-works/pi-durable";
import { arr, int, obj, oneOf, opt, str, type Static } from "@earendil-works/pi-schema";

export const verdictParameters = obj({
  verdict: oneOf(["pass", "fail"] as const, { description: "pass: the work does what the request asks. fail: it does not" }),
  findings: opt(
    arr(
      obj({
        file: opt(str({ description: "The file the defect is in. Omit for a defect in the work as a whole" })),
        line: opt(int({ minimum: 1, description: "The line, when the defect is on one line" })),
        criterion: opt(str({ description: "The id of the criterion this defect breaks. Omit when it breaks none" })),
        claim: str({ description: "The defect, in one sentence a person can check" }),
        evidence: str({ description: "The command you ran and what it printed, or the file and line you read" }),
      }),
    ),
  ),
  criteria: opt(
    arr(
      obj({
        id: str({ description: "The criterion's id, as given in the criteria" }),
        result: oneOf(["met", "missed", "unproven"] as const, { description: "unproven is not met" }),
        evidence: str({ description: "The command you ran and what it printed, or the file and line you read" }),
      }),
    ),
  ),
});
export type VerdictArgs = Static<typeof verdictParameters>;

export interface Finding {
  readonly file?: string;
  readonly line?: number;
  readonly criterion?: string;
  readonly claim: string;
  readonly evidence: string;
}

export interface CriterionResult {
  readonly id: string;
  readonly result: "met" | "missed" | "unproven";
  readonly evidence: string;
}

export interface Verdict {
  readonly verdict: "pass" | "fail";
  readonly findings: readonly Finding[];
  readonly criteria?: readonly CriterionResult[];
}

export const VERDICT_PREFIX = "verdict ";

export function missingFindings(args: VerdictArgs): boolean {
  return args.verdict === "fail" && (args.findings === undefined || args.findings.length === 0);
}

export function passesWithMissed(args: VerdictArgs): boolean {
  return args.verdict === "pass" && (args.criteria ?? []).some((criterion) => criterion.result === "missed");
}

export function parseVerdict(text: string): Verdict | undefined {
  if (!text.startsWith(VERDICT_PREFIX)) return undefined;
  try {
    const value = JSON.parse(text.slice(VERDICT_PREFIX.length)) as Partial<Verdict>;
    if (value.verdict !== "pass" && value.verdict !== "fail") return undefined;
    const criteria = Array.isArray(value.criteria) && value.criteria.length > 0 ? { criteria: value.criteria } : {};
    return { verdict: value.verdict, findings: Array.isArray(value.findings) ? value.findings : [], ...criteria };
  } catch {
    return undefined;
  }
}

export function verdictTool(): ToolRegistration {
  return defineTool({
    name: "verdict",
    description: [
      "Deliver your judgement of the work, once, as your last action.",
      "`pass` means every check holds and no criterion is missed; `fail` means at least one does not, and then every finding names the defect",
      "and the command or file that shows it. Only a verdict given inside a `review` counts.",
    ].join(" "),
    parameters: verdictParameters,
    async execute(args) {
      if (missingFindings(args)) {
        return {
          output: [{ type: "text", text: "A fail verdict needs at least one finding: the defect, and the command or file that shows it." }],
          isError: true,
        };
      }
      if (passesWithMissed(args)) {
        return {
          output: [{ type: "text", text: "A pass verdict cannot hold a criterion you marked missed. Give a fail verdict with a finding for it." }],
          isError: true,
        };
      }
      const findings: Finding[] = (args.findings ?? []).map((finding) => ({
        ...(finding.file === undefined ? {} : { file: finding.file }),
        ...(finding.line === undefined ? {} : { line: finding.line }),
        ...(finding.criterion === undefined ? {} : { criterion: finding.criterion }),
        claim: finding.claim,
        evidence: finding.evidence,
      }));
      const criteria = args.criteria ?? [];
      const verdict: Verdict = { verdict: args.verdict, findings, ...(criteria.length === 0 ? {} : { criteria }) };
      return { output: [{ type: "text", text: `${VERDICT_PREFIX}${JSON.stringify(verdict)}` }] };
    },
  });
}
