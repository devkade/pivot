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
        claim: str({ description: "The defect or note, in one sentence a person can check" }),
        evidence: str({ description: "What shows it: the command you ran and what it printed, or the file and line you read" }),
        command: opt(str({ minLength: 1, description: "The command you ran that showed the defect. A finding with both `command` and `output` is a defect and can block; without them it is a note" })),
        output: opt(str({ minLength: 1, description: "What that command printed" })),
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
  readonly command?: string;
  readonly output?: string;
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

export function isDefect(finding: Finding): boolean {
  return finding.command !== undefined && finding.output !== undefined;
}

export function failsWithoutDefect(args: VerdictArgs): boolean {
  return args.verdict === "fail" && !(args.findings ?? []).some(isDefect);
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
      "`fail` needs at least one defect: a finding with both `command` and `output`, what you ran and what it printed. A finding",
      "without them is a note; notes ride along with a `pass` and do not block. Only a verdict given inside a `review` counts.",
    ].join(" "),
    parameters: verdictParameters,
    callers: ["model"],
    deferred: true,
    async execute(args) {
      if (failsWithoutDefect(args)) {
        return {
          output: [{ type: "text", text: "A fail verdict needs at least one defect shown by running something: a finding with `command` and `output`. Run a command that shows the defect, or give a pass verdict with your findings as notes." }],
          isError: true,
        };
      }
      const findings: Finding[] = (args.findings ?? []).map((finding) => ({
        ...(finding.file === undefined ? {} : { file: finding.file }),
        ...(finding.line === undefined ? {} : { line: finding.line }),
        ...(finding.criterion === undefined ? {} : { criterion: finding.criterion }),
        claim: finding.claim,
        evidence: finding.evidence,
        ...(finding.command === undefined ? {} : { command: finding.command }),
        ...(finding.output === undefined ? {} : { output: finding.output }),
      }));
      const criteria = args.criteria ?? [];
      const verdict: Verdict = { verdict: args.verdict, findings, ...(criteria.length === 0 ? {} : { criteria }) };
      return { output: [{ type: "text", text: `${VERDICT_PREFIX}${JSON.stringify(verdict)}` }] };
    },
  });
}
