import { setTimeout as delay } from "node:timers/promises";
import type { Context } from "@earendil-works/chord/context";
import { configure, defineTool, type ConversationHandle, type ConversationId, type EntryRecord, type ToolExecutionApi, type ToolRegistration } from "@earendil-works/pi-durable";
import { arr, obj, opt, str } from "@earendil-works/pi-schema";
import { baseOf } from "./base.ts";
import { changeBlock, sinceBlock, snapshotTree } from "./change.ts";
import { workDigest } from "./digest.ts";
import { readGraphText } from "@pivot/extension-api";
import { criteriaToJudge, ledgerOf, nextLedger, REVIEW_TOOL, type Ledger } from "./ledger.ts";
import { noVerdictText, reviewText } from "./review-text.ts";
import { reviewerInput, unownedChanges, unownedLine, type OpenForReview } from "./review-input.ts";
import type { LoadedSubagent } from "./subagents.ts";
import { personRequests } from "./requests.ts";
import { entriesOf, toolResults, userTexts } from "./transcript.ts";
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
  readonly failures?: number;
  readonly unjudged?: number;
}

// allow-comment: an answer or follow-up from the person is new work, so it opens a fresh review budget
// The index into toolResults(entries) where the current budget starts: right after the latest message from the person.
export function budgetStart(entries: readonly EntryRecord[]): number {
  let results = 0;
  let start = 0;
  for (const entry of entries) {
    if (entry.kind === "pi.tool-result") results += toolResults([entry]).length;
    else if (entry.kind === "pi.user" && personRequests(userTexts([entry]), true).length > 0) start = results;
  }
  return start;
}

export function reviewHistory(results: readonly { toolName: string; isError: boolean; text: string }[], from = 0, bundle1 = false): ReviewHistory {
  let latest: ReviewOutcome | undefined;
  let reviews = 0;
  let failures = 0;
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
    if (index >= from) {
      reviews += 1;
      if (outcome.verdict === "fail") failures += 1;
    }
  });
  return { latest, reviews, ...(bundle1 ? { failures } : {}), ...(unjudged === 0 ? {} : { unjudged }) };
}

export function reviewsWord(n: number): string {
  return `${n} failing review${n === 1 ? "" : "s"}`;
}

// allow-comment: a reviewer that cannot produce a verdict must not loop the Ticket either, so non-verdicts are bounded apart from rounds
export const UNJUDGED_LIMIT = 3;

export function budgetRefusal(reviews: number, rounds: number): string | undefined {
  if (reviews < rounds) return undefined;
  return `review refused: this Ticket has had ${reviews} reviews, which is the limit (${rounds}). Report now: ready if the latest review passed and no file changed since, otherwise blocked, naming the defects that remain.`;
}

export function budgetRefusalB1(history: ReviewHistory, rounds: number): string | undefined {
  const unjudged = history.unjudged ?? 0;
  if (unjudged >= UNJUDGED_LIMIT) {
    return `review refused: the reviewer ended without a verdict ${unjudged} times on this request, which is the limit (${UNJUDGED_LIMIT}). Report blocked, saying the review could not judge this work. A new message from the person starts a new count.`;
  }
  const failures = history.failures ?? 0;
  if (failures < rounds) return undefined;
  return `review refused: this request has had ${reviewsWord(failures)}, which is the limit (${rounds}). Report now: ready if the latest review passed and no file changed since, otherwise blocked, naming the defects and unmet criteria that remain. A new message from the person starts a new count.`;
}

const REBUTTAL_DEFECT = str({ pattern: "^D[0-9]+$", description: "The id of a defect in the latest failed review, as printed there (D1, D2, ...)" });

const reviewParameters = obj({
  rebuttals: opt(
    arr(
      obj({
        defect: REBUTTAL_DEFECT,
        evidence: str({ description: "The command you ran and what it printed, showing the finding is wrong" }),
      }),
    ),
  ),
});

const reviewParametersB1 = obj({
  rebuttals: opt(
    arr(
      obj({
        defect: REBUTTAL_DEFECT,
        command: str({ minLength: 1, description: "The command you ran that shows the finding is wrong" }),
        output: str({ minLength: 1, description: "What that command printed" }),
      }),
    ),
  ),
});

interface ReviewArgs {
  readonly rebuttals?: readonly { readonly defect: string; readonly evidence?: string; readonly command?: string; readonly output?: string }[];
}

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
  bundle1?: boolean;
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

async function retryProviderErrors(api: ToolExecutionApi, childId: ConversationId, handle: ConversationHandle, context: Context, bundle1: boolean): Promise<void> {
  if (!bundle1) {
    if ((await lastVerdict(api, childId, context)) === undefined && (await endedInProviderError(api, childId, context))) {
      await (await handle.submit({ type: "input", content: RETRY_INPUT, requestId: `review:${childId}:retry` }, context)).wait(context);
    }
    return;
  }
  for (const wait of PROVIDER_RETRY_DELAYS_MS) {
    if ((await lastVerdict(api, childId, context)) !== undefined || !(await endedInProviderError(api, childId, context))) return;
    await retryWait.sleep(wait);
    await (await handle.submit({ type: "input", content: RETRY_INPUT, requestId: `review:${childId}:retry:${wait}` }, context)).wait(context);
  }
}

function openForReview(ledger: Ledger, args: ReviewArgs, bundle1: boolean) {
  const open: OpenForReview[] = ledger.open.map((defect) => {
    const answer = args.rebuttals?.find((item) => item.defect === defect.id);
    if (answer === undefined) return { id: defect.id, finding: defect.finding };
    if (!bundle1) return { id: defect.id, finding: defect.finding, rebuttal: answer.evidence ?? "" };
    return { id: defect.id, finding: defect.finding, answer: { command: answer.command ?? "", output: answer.output ?? "" } };
  });
  const withheld = bundle1 ? ledger.open.map((defect) => ({ id: defect.id, claim: defect.finding.claim, evidence: defect.finding.evidence })) : [];
  return { open, withheld };
}

const DESCRIPTION = (rounds: number): string =>
  [
    "Have an independent reviewer judge the work in your working directory against the person's request.",
    "It takes no task text: the reviewer reads the request from the Ticket, your criteria if you planned them, and the files",
    "from disk, never your account, and writes its own checks. Only a defect it showed by running a command fails the work;",
    "its other findings are notes. After a failed review, `rebuttals` may answer defects by id (D1, D2, as printed in the failed review) with a command and its",
    "output; the next reviewer decides them again. A file the reviewer changes during review is recorded in the result, not refused. A `ready` Report is refused until the latest review passed and no file",
    `changed since. A Ticket gets ${rounds} reviews, passed or failed; after that \`review\` is refused, and unless the latest passed on the files as they are, the Report is blocked.`,
  ].join(" ");

const DESCRIPTION_B1 = (rounds: number): string =>
  [
    "Have an independent reviewer judge the work in your working directory against the person's request.",
    "It takes no task text: the reviewer reads the request from the Ticket, your criteria if you planned them, and the files",
    "from disk, never your account, and writes its own checks. Only a defect it showed by running a command, or a criterion it judges missed or unproven, fails the work;",
    "its other findings are notes. After a failed review, `rebuttals` may answer defects by id (D1, D2, as printed in the failed review) with a command and its",
    "output; the next reviewer decides them again. A file the reviewer changes during review is recorded in the result, not refused. A `ready` Report is refused until the latest review passed and no file",
    `changed since. Each request from the person may have ${reviewsWord(rounds)} (an answer or follow-up starts a new count); the last one is the end: after that \`review\` is refused, and unless the latest passed on the files as they are, the Report is blocked. A pass, and a review that ends without a verdict, are not counted.`,
  ].join(" ");

const NO_VERDICT: Verdict = {
  verdict: "fail",
  findings: [{ claim: "The reviewer ended without a verdict.", evidence: "no successful `verdict` call in the reviewer's transcript" }],
};

export function reviewTool(deps: ReviewDeps): ToolRegistration {
  return defineTool({
    name: REVIEW_TOOL,
    description: deps.bundle1 === true ? DESCRIPTION_B1(deps.rounds) : DESCRIPTION(deps.rounds),
    parameters: (deps.bundle1 === true ? reviewParametersB1 : reviewParameters) as typeof reviewParametersB1,
    replay: "safe",
    async execute(args, api, context) {
      const cwd = api.env?.cwd;
      if (cwd === undefined) {
        return { output: [{ type: "text", text: "This conversation has no working directory, so there is nothing to review." }], isError: true };
      }
      const bundle1 = deps.bundle1 === true;
      const entries = await entriesOf(api, api.conversationId, context);
      const history = reviewHistory(toolResults(entries), bundle1 ? budgetStart(entries) : 0, bundle1);
      const done = bundle1 ? history.failures ?? 0 : history.reviews;
      const spent = bundle1 ? budgetRefusalB1(history, deps.rounds) : budgetRefusal(done, deps.rounds);
      if (spent !== undefined) return { output: [{ type: "text", text: spent }], isError: true };
      const ledger = ledgerOf(toolResults(entries));
      const refusal = rebuttalError(args, ledger);
      if (refusal !== undefined) return { output: [{ type: "text", text: refusal }], isError: true };
      const requests = personRequests(userTexts(entries), bundle1);
      const graph = await readGraphText(cwd);
      const frozen = criteriaToJudge(ledger, graph !== undefined);
      const { open, withheld } = openForReview(ledger, args, bundle1);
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
      const request = { type: "input" as const, content: reviewerInput(requests, cwd, { change: await changeBlock(cwd, baseOf(toolResults(entries))), unowned, ...(since === undefined ? {} : { since }), scratch: `/tmp/pivot-review-${childId}`, ...(graph === undefined ? {} : { graph }), frozen, open, ...(bundle1 ? { bundle1, unmet: (ledger.unmet ?? []).map((item) => item.id) } : {}) }), requestId: `review:${childId}` };
      await (await handle.submit(request, context)).wait(context);
      await retryProviderErrors(api, childId, handle, context, bundle1);

      const after = await workDigest(cwd);
      const given = await lastVerdict(api, childId, context);
      const verdict: Verdict | undefined = given ?? (bundle1 ? undefined : NO_VERDICT);
      const snapshot = given?.verdict === "pass" ? await snapshotTree(cwd) : undefined;
      const next = given === undefined ? ledger : nextLedger(ledger, given, graph !== undefined, snapshot, bundle1);
      const changed = after !== before;
      const [head, ...rest] = (verdict === undefined ? noVerdictText(after) : reviewText(verdict, after, ledger, bundle1)).split("\n");
      const reviewed = changed ? [head, CHANGED_LINE, ...rest].join("\n") : [head, ...rest].join("\n");
      const flagged = unowned.length === 0 ? reviewed : `${reviewed}\n\n${unownedLine(unowned)}`;
      const text = bundle1 ? `${flagged}\n\nFailing reviews: ${given?.verdict === "fail" ? done + 1 : done} of ${deps.rounds} for this request.` : `${flagged}\n\nReviews used: ${done + 1} of ${deps.rounds} for this Ticket.`;
      return { output: [{ type: "text", text }], details: { conversationId: childId, subagent: reviewer.name, ledger: next, ...(withheld.length === 0 ? {} : { withheld }), ...(changed ? { changed: true } : {}) } };
    },
  });
}
