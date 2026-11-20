import { defineTool, type ToolRegistration } from "@earendil-works/pi-durable";
import { arr, int, obj, oneOf, opt, str, type Static } from "@earendil-works/pi-schema";

export const verdictParameters = obj({
  verdict: oneOf(["pass", "fail"] as const, { description: "pass: the work does what the request asks. fail: it does not" }),
  findings: opt(
    arr(
      obj({
        file: opt(str({ description: "The file the defect is in. Omit for a defect in the work as a whole" })),
        line: opt(int({ minimum: 1, description: "The line, when the defect is on one line" })),
        claim: str({ description: "The defect, in one sentence a person can check" }),
        evidence: str({ description: "The command you ran and what it printed, or the file and line you read" }),
      }),
    ),
  ),
});
export type VerdictArgs = Static<typeof verdictParameters>;

export interface Finding {
  readonly file?: string;
  readonly line?: number;
  readonly claim: string;
  readonly evidence: string;
}

export interface Verdict {
  readonly verdict: "pass" | "fail";
  readonly findings: readonly Finding[];
}

export const VERDICT_PREFIX = "verdict ";

export function missingFindings(args: VerdictArgs): boolean {
  return args.verdict === "fail" && (args.findings === undefined || args.findings.length === 0);
}

export function parseVerdict(text: string): Verdict | undefined {
  if (!text.startsWith(VERDICT_PREFIX)) return undefined;
  try {
    const value = JSON.parse(text.slice(VERDICT_PREFIX.length)) as Partial<Verdict>;
    if (value.verdict !== "pass" && value.verdict !== "fail") return undefined;
    return { verdict: value.verdict, findings: Array.isArray(value.findings) ? value.findings : [] };
  } catch {
    return undefined;
  }
}

export function verdictTool(): ToolRegistration {
  return defineTool({
    name: "verdict",
    description: [
      "Deliver your judgement of the work, once, as your last action.",
      "`pass` means every check you wrote holds; `fail` means at least one does not, and then every finding names the defect",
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
      const findings: Finding[] = (args.findings ?? []).map((finding) => ({
        ...(finding.file === undefined ? {} : { file: finding.file }),
        ...(finding.line === undefined ? {} : { line: finding.line }),
        claim: finding.claim,
        evidence: finding.evidence,
      }));
      const verdict: Verdict = { verdict: args.verdict, findings };
      return { output: [{ type: "text", text: `${VERDICT_PREFIX}${JSON.stringify(verdict)}` }] };
    },
  });
}
