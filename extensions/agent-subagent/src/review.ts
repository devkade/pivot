import type { Context } from "@earendil-works/chord";
import { configure, defineTool, type ConversationId, type ToolExecutionApi, type ToolRegistration } from "@earendil-works/pi-durable";
import { obj } from "@earendil-works/pi-schema";
import { workDigest } from "./digest.ts";
import type { LoadedSubagent } from "./subagents.ts";
import { entriesOf, toolResults, userTexts } from "./transcript.ts";
import { parseVerdict, type Finding, type Verdict } from "./verdict.ts";

export const REVIEW_TOOL = "review";

export interface ReviewOutcome {
  readonly verdict: "pass" | "fail";
  readonly digest: string;
}

const HEAD = /^review (pass|fail) ([0-9a-f]{64})$/;

export function parseReviewHead(text: string): ReviewOutcome | undefined {
  const match = HEAD.exec(text.split("\n", 1)[0] ?? "");
  if (match === null) return undefined;
  return { verdict: match[1] as "pass" | "fail", digest: match[2]! };
}

export function findingsLine(findings: readonly Finding[]): string {
  if (findings.length === 0) return "(the reviewer named no defect)";
  return findings
    .map((finding, index) => {
      const where = finding.file === undefined ? "" : ` (${finding.file}${finding.line === undefined ? "" : `:${finding.line}`})`;
      return `${index + 1}. ${finding.claim}${where} - ${finding.evidence}`;
    })
    .join("\n");
}

export function reviewText(verdict: Verdict, digest: string): string {
  const head = `review ${verdict.verdict} ${digest}`;
  if (verdict.verdict === "pass") return `${head}\nThe reviewer passed the work as it stands now. Changing any file after this needs another review.`;
  return `${head}\nThe reviewer failed the work. Defects:\n${findingsLine(verdict.findings)}`;
}

export function reviewerInput(requests: readonly string[], workDir: string): string {
  const numbered = requests.map((text, index) => (requests.length === 1 ? text : `[${index + 1}]\n${text}`)).join("\n\n");
  return [
    "The request, as Pivot delivered it to the session that did the work (the first is the brief, later ones are follow-ups):",
    "",
    numbered,
    "",
    `The work is in your working directory, ${workDir}. Nothing in this message was written by the worker.`,
  ].join("\n");
}

export interface ReviewDeps {
  reviewer(): LoadedSubagent;
  removeExtensions: readonly string[];
}

async function lastVerdict(api: ToolExecutionApi, childId: ConversationId, context: Context): Promise<Verdict | undefined> {
  const results = toolResults(await entriesOf(api, childId, context));
  for (let index = results.length - 1; index >= 0; index -= 1) {
    const result = results[index]!;
    if (result.toolName !== "verdict" || result.isError) continue;
    const verdict = parseVerdict(result.text);
    if (verdict !== undefined) return verdict;
  }
  return undefined;
}

export function reviewTool(deps: ReviewDeps): ToolRegistration {
  return defineTool({
    name: REVIEW_TOOL,
    description: [
      "Have an independent reviewer judge the work in your working directory against the person's request.",
      "It takes no arguments: the reviewer reads the request from the Ticket and the files from disk, never from you, and",
      "writes its own checks. A `ready` Report is refused until the latest review passed and no file changed since.",
    ].join(" "),
    parameters: obj({}),
    replay: "safe",
    async execute(_args, api, context) {
      const cwd = api.env?.cwd;
      if (cwd === undefined) {
        return { output: [{ type: "text", text: "This conversation has no working directory, so there is nothing to review." }], isError: true };
      }
      const requests = userTexts(await entriesOf(api, api.conversationId, context));
      const reviewer = deps.reviewer();
      const before = await workDigest(cwd);

      const childId = await api.commit(async (tx) => {
        const existing = (await tx.scanConversations({ ownerTaskId: api.taskId }, 1)).items[0];
        if (existing !== undefined) return existing.id;
        const created = await tx.createConversation({ ownership: { kind: "task", taskId: api.taskId } });
        const installed = api.registry.tools();
        const tools = reviewer.tools.flatMap((name) => {
          const found = installed.find((entry) => entry.tool.name === name);
          return found === undefined ? [] : [found.tool];
        });
        const removed = deps.removeExtensions.flatMap((name) => {
          const extension = api.registry.extension(name);
          return extension === undefined ? [] : [extension];
        });
        await configure(tx, created.id, {
          tools,
          ...(reviewer.prompt === undefined ? {} : { instructions: reviewer.prompt }),
          ...(reviewer.model === undefined ? {} : { model: reviewer.model }),
          maxTurns: reviewer.maxTurns,
          ...(removed.length === 0 ? {} : { extensions: { remove: removed } }),
        });
        return created.id;
      }, context);
      await api.details({ conversationId: childId, subagent: reviewer.name }, context);

      const handle = await api.conversation(childId, context);
      if (handle === undefined) {
        return { output: [{ type: "text", text: "The reviewer could not be opened." }], isError: true };
      }
      const request = { type: "input" as const, content: reviewerInput(requests, cwd), requestId: `review:${childId}` };
      await (await handle.submit(request, context)).wait(context);

      const after = await workDigest(cwd);
      const given = await lastVerdict(api, childId, context);
      const verdict: Verdict =
        after !== before
          ? { verdict: "fail", findings: [{ claim: "The reviewer changed files in the work directory, so its judgement is void.", evidence: "the directory digest differs before and after the review" }] }
          : given ?? { verdict: "fail", findings: [{ claim: "The reviewer ended without a verdict.", evidence: "no successful `verdict` call in the reviewer's transcript" }] };
      return { output: [{ type: "text", text: reviewText(verdict, after) }] };
    },
  });
}
