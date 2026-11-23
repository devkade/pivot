import type { Context } from "@earendil-works/chord";
import { configure, defineTool, type ConversationId, type ToolExecutionApi, type ToolRegistration } from "@earendil-works/pi-durable";
import { arr, obj, opt, str, type Static } from "@earendil-works/pi-schema";
import { GRAPH_FILE } from "@pivot/extension-api";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { workDigest } from "./digest.ts";
import type { LoadedSubagent } from "./subagents.ts";
import { personRequests } from "./requests.ts";
import { entriesOf, toolResults, userTexts } from "./transcript.ts";
import { isDefect, parseVerdict, type Finding, type Verdict } from "./verdict.ts";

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

const NOTES_HEADING = "Notes (advisory, not blocking):";
const NOTES_MARKER = `\n\n${NOTES_HEADING}\n`;

function indented(text: string): string {
  return text.replace(/\n/g, "\n   ");
}

function findingLine(finding: Finding): string {
  const where = finding.file === undefined ? "" : ` (${finding.file}${finding.line === undefined ? "" : `:${finding.line}`})`;
  const criterion = finding.criterion === undefined ? "" : ` [${finding.criterion}]`;
  const ran = finding.command === undefined ? "" : `\n   Ran: ${indented(finding.command)}`;
  const printed = finding.output === undefined ? "" : `\n   Printed: ${indented(finding.output)}`;
  return `${indented(finding.claim)}${where}${criterion} - ${indented(finding.evidence)}${ran}${printed}`;
}

export function findingsLine(findings: readonly Finding[]): string {
  if (findings.length === 0) return "(the reviewer named no defect)";
  return findings.map((finding, index) => `D${index + 1}. ${findingLine(finding)}`).join("\n");
}

export function reviewText(verdict: Verdict, digest: string): string {
  const head = `review ${verdict.verdict} ${digest}`;
  const criteria = (verdict.criteria ?? []).map((criterion) => `\n${criterion.id}: ${criterion.result}`).join("");
  const witnessed = verdict.findings.filter(isDefect);
  const defects = verdict.verdict === "pass" ? [] : witnessed.length === 0 ? verdict.findings : witnessed;
  const notes = verdict.findings.filter((finding) => !defects.includes(finding));
  const noteBlock = notes.length === 0 ? "" : `${NOTES_MARKER}${notes.map((note) => `- ${findingLine(note)}`).join("\n")}`;
  if (verdict.verdict === "pass") {
    return `${head}${criteria}\nThe reviewer passed the work as it stands now. Changing any file after this needs another review.${noteBlock}`;
  }
  return `${head}${criteria}\nThe reviewer failed the work. Defects:\n${findingsLine(defects)}${noteBlock}`;
}

export interface ReviewerExtras {
  readonly graph?: string;
  readonly rebuttals?: readonly { readonly finding: string; readonly evidence: string }[];
  readonly scratch?: string;
}

export function reviewerInput(requests: readonly string[], workDir: string, extras: ReviewerExtras = {}): string {
  const numbered = requests.map((text, index) => (requests.length === 1 ? text : `[${index + 1}]\n${text}`)).join("\n\n");
  const base = [
    "The request, as Pivot delivered it to the session that did the work (the first is the brief, later ones are follow-ups):",
    "",
    numbered,
    "",
    `The work is in your working directory, ${workDir}. Nothing in this message was written by the worker.`,
  ].join("\n");
  const scratch =
    extras.scratch === undefined
      ? ""
      : `\n\nScratch directory for this review: ${extras.scratch}. Create it before use. A check that writes files writes them there, not elsewhere under /tmp, so another reviewer's files never mix with yours.`;
  const graph =
    extras.graph === undefined
      ? ""
      : [
          "",
          "",
          "The session's criteria: the request split into items and the nodes that serve them. The session that did the work wrote them;",
          "check them against the request, do not trust them.",
          "",
          extras.graph,
        ].join("\n");
  const rebuttals =
    extras.rebuttals === undefined
      ? ""
      : [
          "",
          "",
          "An earlier review failed this work. The session answers these findings. Rerun what each rebuttal shows and decide that finding again.",
          ...extras.rebuttals.flatMap((rebuttal) => ["", `Earlier finding: ${rebuttal.finding}`, `Rebuttal evidence: ${rebuttal.evidence}`]),
        ].join("\n");
  return `${base}${scratch}${graph}${rebuttals}`;
}

const reviewParameters = obj({
  rebuttals: opt(
    arr(
      obj({
        defect: str({ pattern: "^D[0-9]+$", description: "The id of a defect in the latest failed review, as printed there (D1, D2, ...)" }),
        evidence: str({ description: "The command you ran and what it printed, showing the finding is wrong" }),
      }),
    ),
  ),
});
type ReviewArgs = Static<typeof reviewParameters>;

async function readGraph(cwd: string): Promise<string | undefined> {
  try {
    return await readFile(join(cwd, GRAPH_FILE), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

const DEFECT_ID = /^(D\d+)\. /;

function defectTexts(text: string): Map<string, string> {
  const body = text.split("\n").slice(1).join("\n");
  const marker = body.indexOf("Defects:\n");
  const afterDefects = marker < 0 ? "" : body.slice(marker + "Defects:\n".length);
  const notes = afterDefects.indexOf(NOTES_MARKER);
  const list = notes < 0 ? afterDefects : afterDefects.slice(0, notes);
  const texts = new Map<string, string>();
  for (const entry of list.split(/\n(?=D\d+\. )/)) {
    const match = DEFECT_ID.exec(entry);
    if (match !== null) texts.set(match[1]!, entry.slice(match[0].length));
  }
  return texts;
}

function latestReview(results: readonly { toolName: string; isError: boolean; text: string }[]): { outcome: ReviewOutcome; text: string } | undefined {
  let latest: { outcome: ReviewOutcome; text: string } | undefined;
  for (const result of results) {
    if (result.toolName !== REVIEW_TOOL || result.isError) continue;
    const outcome = parseReviewHead(result.text);
    if (outcome !== undefined) latest = { outcome, text: result.text };
  }
  return latest;
}

function rebuttalError(args: ReviewArgs, latest: { outcome: ReviewOutcome; text: string }): string | undefined {
  if (args.rebuttals === undefined) return undefined;
  const texts = defectTexts(latest.text);
  const bad = args.rebuttals.find((rebuttal) => !texts.has(rebuttal.defect));
  return bad === undefined ? undefined : `The latest failed review has defects ${[...texts.keys()].join(", ")}; there is no defect ${bad.defect}.`;
}

export type ReviewerSpec = Omit<LoadedSubagent, "maxTurns"> & { readonly maxTurns: number | null };

export interface ReviewDeps {
  reviewer(): ReviewerSpec;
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

const RETRY_INPUT = "The previous attempt failed at the model provider. Continue the review where you stopped and end with one `verdict` call.";

async function endedInProviderError(api: ToolExecutionApi, childId: ConversationId, context: Context): Promise<boolean> {
  const entries = await entriesOf(api, childId, context);
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const entry = entries[index]!;
    if (entry.kind !== "pi.assistant") continue;
    const last = (entry.model ?? []).filter((message) => message.role === "assistant").at(-1);
    return last?.stopReason === "error";
  }
  return false;
}

export function reviewTool(deps: ReviewDeps): ToolRegistration {
  return defineTool({
    name: REVIEW_TOOL,
    description: [
      "Have an independent reviewer judge the work in your working directory against the person's request.",
      "It takes no task text: the reviewer reads the request from the Ticket, your criteria if you planned them, and the files",
      "from disk, never your account, and writes its own checks. Only a defect it showed by running a command fails the work;",
      "its other findings are notes. After a failed review, `rebuttals` may answer defects by id (D1, D2, as printed in the failed review) with a command and its",
      "output; the next reviewer decides them again. A `ready` Report is refused until the latest review passed and no file",
      "changed since.",
    ].join(" "),
    parameters: reviewParameters,
    replay: "safe",
    async execute(args, api, context) {
      const cwd = api.env?.cwd;
      if (cwd === undefined) {
        return { output: [{ type: "text", text: "This conversation has no working directory, so there is nothing to review." }], isError: true };
      }
      const entries = await entriesOf(api, api.conversationId, context);
      const latest = latestReview(toolResults(entries));
      const failed = latest !== undefined && latest.outcome.verdict === "fail" ? latest : undefined;
      const refusal = failed === undefined ? undefined : rebuttalError(args, failed);
      if (refusal !== undefined) return { output: [{ type: "text", text: refusal }], isError: true };
      const requests = personRequests(userTexts(entries));
      const graph = await readGraph(cwd);
      const texts = failed === undefined ? new Map<string, string>() : defectTexts(failed.text);
      const rebuttals = failed === undefined ? undefined : args.rebuttals?.map((rebuttal) => ({ finding: texts.get(rebuttal.defect)!, evidence: rebuttal.evidence }));
      const reviewer = deps.reviewer();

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
          modelTools: { add: tools.filter((tool) => tool.deferred === true) },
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
      const request = { type: "input" as const, content: reviewerInput(requests, cwd, { scratch: `/tmp/pivot-review-${childId}`, ...(graph === undefined ? {} : { graph }), ...(rebuttals === undefined ? {} : { rebuttals }) }), requestId: `review:${childId}` };
      await (await handle.submit(request, context)).wait(context);
      if ((await lastVerdict(api, childId, context)) === undefined && (await endedInProviderError(api, childId, context))) {
        await (await handle.submit({ type: "input", content: RETRY_INPUT, requestId: `review:${childId}:retry` }, context)).wait(context);
      }

      const after = await workDigest(cwd);
      const given = await lastVerdict(api, childId, context);
      const verdict: Verdict = given ?? {
        verdict: "fail",
        findings: [{ claim: "The reviewer ended without a verdict.", evidence: "no successful `verdict` call in the reviewer's transcript" }],
      };
      return { output: [{ type: "text", text: reviewText(verdict, after) }] };
    },
  });
}
