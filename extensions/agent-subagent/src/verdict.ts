// `verdict`: how a judging role answers. One tool rather than a paragraph, because the gate reads a machine value and a
// builder acts on findings rather than on prose.
//
// The tool refuses anyone who is not a child this extension created for a judging role. A prompt rule would not stop a
// parent session from calling it — the tool is visible there, because the same entry provides the `report` wrap — so the
// refusal is the tool's own, decided from the calling conversation against the children it recorded.
import { defineTool, type ToolRegistration } from "@earendil-works/pi-durable";
import { arr, int, obj, oneOf, opt, str, type Static } from "@earendil-works/pi-schema";
import { isJudgingChild, readLedger, recordVerdict, type Finding, type Verdict } from "./ledger.ts";

export const verdictParameters = obj({
  verdict: oneOf(["pass", "fail"] as const, { description: "pass: the work meets the acceptance criteria. fail: it does not" }),
  // Optional in the schema and required in substance for a fail: a schema-level `required` would also demand it on a
  // pass, and `missingFindings` below is where the asymmetry belongs.
  findings: opt(
    arr(
      obj({
        file: opt(str({ description: "The file the finding is about. Omit for a finding about the ticket as a whole" })),
        line: opt(int({ minimum: 1, description: "The line, when the finding is about one line" })),
        claim: str({ description: "What is wrong, in one sentence a person can check" }),
        evidence: str({ description: "The command you ran and what it printed, or the file and line you read" }),
      }),
    ),
  ),
});
export type VerdictArgs = Static<typeof verdictParameters>;

// Fails are meaningless without findings: the session has to be told what to fix. Pass may carry none.
export function missingFindings(args: VerdictArgs): boolean {
  return args.verdict === "fail" && (args.findings === undefined || args.findings.length === 0);
}

export function verdictTool(): ToolRegistration {
  return defineTool({
    name: "verdict",
    description: [
      "Deliver your judgement of the work you were asked to judge.",
      "Call this exactly once, as your last action. `pass` means the work meets the acceptance criteria; `fail` means it",
      "does not, and then every finding must name what is wrong and the command or file that shows it.",
      "You cannot write files and you cannot report for the ticket: your verdict is what the coordinator acts on.",
    ].join(" "),
    parameters: verdictParameters,
    async execute(args, api, context) {
      if (missingFindings(args)) {
        return {
          output: [{ type: "text", text: "A fail verdict needs at least one finding: what is wrong, and the command or file that shows it." }],
          isError: true,
        };
      }
      // A judging child's cwd is the Ticket's work directory, the same one its parent writes to. Having a directory is not
      // enough: the parent has one too, so membership is read from the ledger `delegate` wrote when it made the child.
      const cwd = api.env?.cwd;
      const ledgerNow = cwd === undefined ? undefined : await readLedger(cwd);
      if (cwd === undefined || ledgerNow === undefined || !isJudgingChild(ledgerNow, api.conversationId)) {
        // Not a child this extension made. The message says who may deliver a verdict, because the caller is a model that
        // can act on it: a parent session reading this must delegate instead of judging its own work.
        return {
          output: [
            {
              type: "text",
              text: "Only a reviewer session may deliver a verdict, and this conversation is not one. Delegate the judgement to a role whose tools include `verdict`.",
            },
          ],
          isError: true,
        };
      }
      const findings: Finding[] = (args.findings ?? []).map((finding) => ({
        ...(finding.file === undefined ? {} : { file: finding.file }),
        ...(finding.line === undefined ? {} : { line: finding.line }),
        claim: finding.claim,
        evidence: finding.evidence,
      }));
      const ledger = await recordVerdict(cwd, args.verdict as Verdict, findings);
      return {
        output: [{ type: "text", text: `Verdict recorded: ${args.verdict}. Round ${ledger.rounds} of this review.` }],
        structuredOutput: { verdict: args.verdict, rounds: ledger.rounds, findings: findings.length },
      };
    },
  });
}
