import { setTimeout as delay } from "node:timers/promises";
import type { Context } from "@earendil-works/chord";
import { configure, defineTool, type ConversationHandle, type ConversationId, type EntryRecord, type ToolExecutionApi, type ToolRegistration } from "@earendil-works/pi-durable";
import { arr, obj, opt, str, type Static } from "@earendil-works/pi-schema";
import { baseOf } from "./base.ts";
import { changedPaths, changeBlock, sinceBlock, snapshotTree, writesCover } from "./change.ts";
import { workDigest } from "./digest.ts";
import { parseGraph, readGraphText } from "@pivot/extension-api";
import { criteriaToJudge, defectsOf, EMPTY_LEDGER, ledgerOf, nextLedger, REVIEW_TOOL, unmetCriteria, type Criterion, type Ledger, type Raised } from "./ledger.ts";
import type { LoadedSubagent } from "./subagents.ts";
import { personRequests } from "./requests.ts";
import { entriesOf, toolResults, userTexts } from "./transcript.ts";
import type { Finding } from "./finding.ts";
import { parseVerdict, type Verdict } from "./verdict.ts";

export { REVIEW_TOOL };

export interface ReviewOutcome {
  readonly verdict: "pass" | "fail";
  readonly digest: string;
}

const CHANGED_LINE = "Review changed the work: files differ from before the review. This verdict covers the work as the reviewer left it.";

const HEAD = /^review (pass|fail) ([0-9a-f]{64})$/;
const NONE_HEAD = /^review none [0-9a-f]{64}$/;

export function parseReviewHead(text: string): ReviewOutcome | undefined {
  const [, verdict, digest] = HEAD.exec(text.split("\n", 1)[0] ?? "") ?? [];
  if ((verdict !== "pass" && verdict !== "fail") || digest === undefined) return undefined;
  return { verdict, digest };
}

export function isNoVerdict(text: string): boolean {
  return NONE_HEAD.test(text.split("\n", 1)[0] ?? "");
}

export interface ReviewHistory {
  readonly latest: ReviewOutcome | undefined;
  readonly reviews: number;
  readonly unjudged: number;
}

// allow-comment: an answer or follow-up from the person is new work, so it opens a fresh review budget
// The index into toolResults(entries) where the current budget starts: right after the latest message from the person.
export function budgetStart(entries: readonly EntryRecord[]): number {
  let results = 0;
  let start = 0;
  for (const entry of entries) {
    if (entry.kind === "pi.tool-result") results += toolResults([entry]).length;
    else if (entry.kind === "pi.user" && personRequests(userTexts([entry])).length > 0) start = results;
  }
  return start;
}

export function reviewHistory(results: readonly { toolName: string; isError: boolean; text: string }[], from = 0): ReviewHistory {
  let latest: ReviewOutcome | undefined;
  let reviews = 0;
  let unjudged = 0;
  results.forEach((result, index) => {
    if (result.toolName !== REVIEW_TOOL || result.isError) return;
    if (isNoVerdict(result.text)) {
      if (index >= from) unjudged += 1;
      return;
    }
    const outcome = parseReviewHead(result.text);
    if (outcome === undefined) return;
    latest = outcome;
    if (index >= from) reviews += 1;
  });
  return { latest, reviews, unjudged };
}

export function reviewsWord(n: number): string {
  return `${n} review${n === 1 ? "" : "s"}`;
}

// allow-comment: a reviewer that cannot produce a verdict must not loop the Ticket either, so non-verdicts are bounded apart from rounds
export const UNJUDGED_LIMIT = 3;

export function budgetRefusal(history: Pick<ReviewHistory, "reviews" | "unjudged">, rounds: number): string | undefined {
  if (history.unjudged >= UNJUDGED_LIMIT) {
    return `review refused: the reviewer ended without a verdict ${history.unjudged} times on this request, which is the limit (${UNJUDGED_LIMIT}). Report blocked, saying the review could not judge this work. A new message from the person starts a new count.`;
  }
  if (history.reviews < rounds) return undefined;
  return `review refused: this request has had ${reviewsWord(history.reviews)} with a verdict, which is the limit (${rounds}). Report now: ready if the latest review passed and no file changed since, otherwise blocked, naming the defects and unmet criteria that remain. A new message from the person starts a new count.`;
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

export function findingsLine(defects: readonly Raised[]): string {
  if (defects.length === 0) return "(the reviewer named no defect)";
  return defects.map((defect) => `${defect.id}. ${findingLine(defect.finding)}`).join("\n");
}

function criterionLine(item: { id: string; result: string; statement: string; added?: string }): string {
  const added = item.added === undefined ? "" : ` (added: ${item.added})`;
  return `\n${item.id}: ${item.result} \u2014 ${item.statement}${added}`;
}

export function reviewText(verdict: Verdict, digest: string, ledger: Ledger = EMPTY_LEDGER): string {
  const head = `review ${verdict.verdict} ${digest}`;
  const criteria = (verdict.criteria ?? []).map(criterionLine).join("");
  const previous = verdict.previous === undefined ? "" : `\nPrevious defects:${verdict.previous.map((item) => `\n${item.id}: ${item.status}`).join("")}`;
  const defects = defectsOf(ledger, verdict);
  const unmet = unmetCriteria(verdict.criteria);
  const noDefectFail = verdict.verdict === "fail" && defects.length === 0 && unmet.length === 0;
  const notes = verdict.findings.filter((finding) => !defects.some((defect) => defect.finding === finding) && !noDefectFail);
  const noteBlock = notes.length === 0 ? "" : `${NOTES_MARKER}${notes.map((note) => `- ${findingLine(note)}`).join("\n")}`;
  if (verdict.verdict === "pass") {
    return `${head}${criteria}${previous}\nThe reviewer passed the work as it stands now. Changing any file after this needs another review.${noteBlock}`;
  }
  const listed = defects.length > 0 ? findingsLine(defects) : noDefectFail ? verdict.findings.map((finding) => `- ${findingLine(finding)}`).join("\n") : "";
  const unmetBlock = unmet.length === 0 ? "" : `\n\nCriteria missed or unproven. Fix the work so each is met, or show with a command that it already is:\n${unmet.map((item) => `- ${item.id} (${item.result}): ${indented(item.statement)} - ${indented(item.evidence)}`).join("\n")}`;
  const defectBlock = listed === "" && unmet.length > 0 ? "" : ` Defects:\n${listed}`;
  return `${head}${criteria}${previous}\nThe reviewer failed the work.${defectBlock}${unmetBlock}${noteBlock}`;
}

export function noVerdictText(digest: string): string {
  return `review none ${digest}\nThe reviewer ended without a verdict: no successful \`verdict\` call in its transcript. This review judged nothing and is not counted. Call \`review\` again.`;
}

export interface OpenForReview {
  readonly id: string;
  readonly finding: Finding;
  readonly answer?: { readonly command: string; readonly output: string };
}

export interface ReviewerExtras {
  readonly graph?: string;
  readonly frozen?: readonly Criterion[];
  readonly open?: readonly OpenForReview[];
  readonly unmet?: readonly string[];
  readonly scratch?: string;
  readonly change?: string;
  readonly unowned?: readonly string[];
  readonly since?: string;
}

function unownedLine(paths: readonly string[]): string {
  return `Changed files no node's writes cover: ${paths.join(", ")}.`;
}

async function unownedChanges(cwd: string, graphText: string | undefined, base: string | undefined): Promise<string[]> {
  const graph = graphText === undefined ? undefined : parseGraph(graphText);
  if (graph === undefined || base === undefined) return [];
  const now = await snapshotTree(cwd);
  const changed = now === undefined ? undefined : await changedPaths(cwd, base, now);
  return (changed ?? []).filter((path) => !graph.nodes.some((node) => writesCover(node.writes ?? [], path)));
}

function openLine(defect: OpenForReview): string {
  const { finding } = defect;
  const where = finding.file === undefined ? "" : ` (${finding.file}${finding.line === undefined ? "" : `:${finding.line}`})`;
  const criterion = finding.criterion === undefined ? "" : ` [${finding.criterion}]`;
  const ran = finding.command === undefined ? "" : `\n   Earlier run: ${indented(finding.command)}`;
  const printed = finding.output === undefined ? "" : `\n   Printed: ${indented(finding.output)}`;
  const answer = defect.answer === undefined ? "" : `\n   The worker ran in answer: ${indented(defect.answer.command)}\n   Printed: ${indented(defect.answer.output)}`;
  return `${defect.id}.${criterion}${where}${ran}${printed}${answer}`;
}

function openBlock(open: readonly OpenForReview[] | undefined): string {
  if (open === undefined || open.length === 0) return "";
  return [
    "",
    "",
    "Earlier reviews left these defects open. Account for each one in `previous` of your verdict, by its id. You get where each was found, what was run and what it printed, and what the worker ran in answer; the earlier reviewer's wording and the worker's argument are left out. Run each again and judge it yourself:",
    ...open.flatMap((defect) => ["", openLine(defect)]),
  ].join("\n");
}

function unmetBlock(unmet: readonly string[] | undefined): string {
  if (unmet === undefined || unmet.length === 0) return "";
  return `\n\nThese criteria were missed or unproven in the last review: ${unmet.join(", ")}. Judge each again from the work as it is.`;
}

export function reviewerInput(requests: readonly string[], workDir: string, extras: ReviewerExtras = {}): string {
  const numbered = requests.map((text, index) => (requests.length === 1 ? text : `[${index + 1}]\n${text}`)).join("\n\n");
  const base = [
    "The request, as Pivot delivered it to the session that did the work. The first message is Main's brief; the person's own words, when they differ from it, follow it between <<< and >>>; later messages are follow-ups:",
    "",
    numbered,
    "",
    `The work is in your working directory, ${workDir}. Nothing in this message was written by the worker.`,
  ].join("\n");
  const change = extras.change === undefined ? "" : `\n\n${extras.change}`;
  const unowned =
    extras.unowned === undefined || extras.unowned.length === 0
      ? ""
      : `\n\n${unownedLine(extras.unowned)} Judge whether each belongs to the request; it is not by itself a defect.`;
  const since = extras.since === undefined ? "" : `\n\n${extras.since}`;
  const scratch =
    extras.scratch === undefined
      ? ""
      : `\n\nScratch directory for this review: ${extras.scratch}. Create it before use. A scratch file that need not sit in the work goes there, not elsewhere under /tmp, so another reviewer's files never mix with yours.`;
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
  const frozen =
    extras.frozen === undefined || extras.frozen.length === 0
      ? ""
      : [
          "",
          "",
          "The criteria of an earlier review of this work, frozen. Judge the work against these same criteria; your verdict must judge every id.",
          "",
          ...extras.frozen.map((criterion) => `${criterion.id}: ${criterion.statement}${criterion.added === undefined ? "" : ` (added: ${criterion.added})`}`),
        ].join("\n");
  const open = openBlock(extras.open);
  const unmet = unmetBlock(extras.unmet);
  const scope =
    frozen === "" && open === "" && unmet === ""
      ? ""
      : "\n\nThis review covers the criteria above, the open defects, regressions the fixes introduced, and new defects only when you show them by running something. Number a new defect after the ones already given.";
  return `${base}${change}${unowned}${since}${scratch}${graph}${frozen}${open}${unmet}${scope}`;
}

const reviewParameters = obj({
  rebuttals: opt(
    arr(
      obj({
        defect: str({ pattern: "^D[0-9]+$", description: "The id of a defect in the latest failed review, as printed there (D1, D2, ...)" }),
        command: str({ minLength: 1, description: "The command you ran that shows the finding is wrong" }),
        output: str({ minLength: 1, description: "What that command printed" }),
      }),
    ),
  ),
});
type ReviewArgs = Static<typeof reviewParameters>;

function rebuttalError(args: ReviewArgs, ledger: Ledger): string | undefined {
  if (args.rebuttals === undefined || ledger.open.length === 0) return undefined;
  const bad = args.rebuttals.find((rebuttal) => !ledger.open.some((defect) => defect.id === rebuttal.defect));
  return bad === undefined ? undefined : `The open defects are ${ledger.open.map((defect) => defect.id).join(", ")}; there is no open defect ${bad.defect}.`;
}

export type ReviewerSpec = Omit<LoadedSubagent, "maxTurns"> & { readonly maxTurns: number | null };

export interface ReviewDeps {
  reviewer(): ReviewerSpec;
  removeExtensions: readonly string[];
  rounds: number;
}

async function lastVerdict(api: ToolExecutionApi, childId: ConversationId, context: Context): Promise<Verdict | undefined> {
  const results = toolResults(await entriesOf(api, childId, context));
  for (let index = results.length - 1; index >= 0; index -= 1) {
    const result = results[index];
    if (result === undefined || result.toolName !== "verdict" || result.isError) continue;
    const verdict = parseVerdict(result.text);
    if (verdict !== undefined) return verdict;
  }
  return undefined;
}

const RETRY_INPUT = "The previous attempt failed at the model provider. Continue the review where you stopped and end with one `verdict` call.";

export const PROVIDER_RETRY_DELAYS_MS: readonly number[] = [30_000, 120_000, 300_000];

export const retryWait: { sleep: (ms: number) => Promise<void> } = { sleep: (ms) => delay(ms) };

async function endedInProviderError(api: ToolExecutionApi, childId: ConversationId, context: Context): Promise<boolean> {
  const entries = await entriesOf(api, childId, context);
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const entry = entries[index];
    if (entry?.kind !== "pi.assistant") continue;
    const last = (entry.model ?? []).filter((message) => message.role === "assistant").at(-1);
    return last?.stopReason === "error";
  }
  return false;
}

async function retryProviderErrors(api: ToolExecutionApi, childId: ConversationId, handle: ConversationHandle, context: Context): Promise<void> {
  for (const wait of PROVIDER_RETRY_DELAYS_MS) {
    if ((await lastVerdict(api, childId, context)) !== undefined || !(await endedInProviderError(api, childId, context))) return;
    await retryWait.sleep(wait);
    await (await handle.submit({ type: "input", content: RETRY_INPUT, requestId: `review:${childId}:retry:${wait}` }, context)).wait(context);
  }
}

function openForReview(ledger: Ledger, args: ReviewArgs) {
  const open: OpenForReview[] = ledger.open.map((defect) => {
    const answer = args.rebuttals?.find((item) => item.defect === defect.id);
    return { id: defect.id, finding: defect.finding, ...(answer === undefined ? {} : { answer: { command: answer.command, output: answer.output } }) };
  });
  const withheld = ledger.open.map((defect) => ({ id: defect.id, claim: defect.finding.claim, evidence: defect.finding.evidence }));
  return { open, withheld };
}

export function reviewTool(deps: ReviewDeps): ToolRegistration {
  return defineTool({
    name: REVIEW_TOOL,
    description: [
      "Have an independent reviewer judge the work in your working directory against the person's request.",
      "It takes no task text: the reviewer reads the request from the Ticket, your criteria if you planned them, and the files",
      "from disk, never your account, and writes its own checks. Only a defect it showed by running a command, or a criterion it judges missed or unproven, fails the work;",
      "its other findings are notes. After a failed review, `rebuttals` may answer defects by id (D1, D2, as printed in the failed review) with a command and its",
      "output; the next reviewer decides them again. A file the reviewer changes during review is recorded in the result, not refused. A `ready` Report is refused until the latest review passed and no file",
      `changed since. Each request from the person gets ${reviewsWord(deps.rounds)} with a verdict, passed or failed (an answer or follow-up starts a new count); after that \`review\` is refused, and unless the latest passed on the files as they are, the Report is blocked. A review that ends without a verdict is not counted.`,
    ].join(" "),
    parameters: reviewParameters,
    replay: "safe",
    async execute(args, api, context) {
      const cwd = api.env?.cwd;
      if (cwd === undefined) {
        return { output: [{ type: "text", text: "This conversation has no working directory, so there is nothing to review." }], isError: true };
      }
      const entries = await entriesOf(api, api.conversationId, context);
      const history = reviewHistory(toolResults(entries), budgetStart(entries));
      const done = history.reviews;
      const spent = budgetRefusal(history, deps.rounds);
      if (spent !== undefined) return { output: [{ type: "text", text: spent }], isError: true };
      const ledger = ledgerOf(toolResults(entries));
      const refusal = rebuttalError(args, ledger);
      if (refusal !== undefined) return { output: [{ type: "text", text: refusal }], isError: true };
      const requests = personRequests(userTexts(entries));
      const graph = await readGraphText(cwd);
      const frozen = criteriaToJudge(ledger, graph !== undefined);
      const { open, withheld } = openForReview(ledger, args);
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

      const before = await workDigest(cwd);
      const unowned = await unownedChanges(cwd, graph, baseOf(toolResults(entries)));
      const now = ledger.passed === undefined ? undefined : await snapshotTree(cwd);
      const since = ledger.passed === undefined || now === undefined ? undefined : await sinceBlock(cwd, ledger.passed, now);
      const handle = await api.conversation(childId, context);
      if (handle === undefined) {
        return { output: [{ type: "text", text: "The reviewer could not be opened." }], isError: true };
      }
      const request = { type: "input" as const, content: reviewerInput(requests, cwd, { change: await changeBlock(cwd, baseOf(toolResults(entries))), unowned, ...(since === undefined ? {} : { since }), scratch: `/tmp/pivot-review-${childId}`, ...(graph === undefined ? {} : { graph }), frozen, open, unmet: (ledger.unmet ?? []).map((item) => item.id) }), requestId: `review:${childId}` };
      await (await handle.submit(request, context)).wait(context);
      await retryProviderErrors(api, childId, handle, context);

      const after = await workDigest(cwd);
      const given = await lastVerdict(api, childId, context);
      const snapshot = given?.verdict === "pass" ? await snapshotTree(cwd) : undefined;
      const next = given === undefined ? ledger : nextLedger(ledger, given, graph !== undefined, snapshot);
      const changed = after !== before;
      const [head, ...rest] = (given === undefined ? noVerdictText(after) : reviewText(given, after, ledger)).split("\n");
      const reviewed = changed ? [head, CHANGED_LINE, ...rest].join("\n") : [head, ...rest].join("\n");
      const flagged = unowned.length === 0 ? reviewed : `${reviewed}\n\n${unownedLine(unowned)}`;
      const text = `${flagged}\n\nReviews used: ${given === undefined ? done : done + 1} of ${deps.rounds} for this request.`;
      return { output: [{ type: "text", text }], details: { conversationId: childId, subagent: reviewer.name, ledger: next, ...(withheld.length === 0 ? {} : { withheld }), ...(changed ? { changed: true } : {}) } };
    },
  });
}
