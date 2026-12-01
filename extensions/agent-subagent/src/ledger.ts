import { arr, compile, int, obj, oneOf, opt, str, type Static } from "@earendil-works/pi-schema";
import { findingSchemaB1, isDefect, type Finding } from "./finding.ts";
import type { ToolResultText } from "./transcript.ts";

export const REVIEW_TOOL = "review";

const DEFECT_ID = "^D[0-9]+$";

const criterionSchema = obj({ id: str(), statement: str(), added: opt(str()) });
const openDefectSchema = obj({ id: str({ pattern: DEFECT_ID }), finding: findingSchemaB1 });
const unmetSchema = obj({ id: str(), evidence: str() });
const ledgerSchema = obj({ criteria: arr(criterionSchema), open: arr(openDefectSchema), raised: int({ minimum: 0 }), unmet: opt(arr(unmetSchema)), passed: opt(str()) });

const JUDGED_ID = str({ description: "The criterion's id, as given in the criteria" });
const JUDGED_STATEMENT = str({ description: "What the criterion asserts, in one sentence" });
const JUDGED_ADDED = opt(str({ minLength: 1, description: "Only for a criterion the given list leaves out: why the request needs it" }));

export const judgedSchema = obj({
  id: JUDGED_ID,
  statement: JUDGED_STATEMENT,
  result: oneOf(["met", "missed", "unproven"] as const, { description: "unproven is not met" }),
  evidence: str({ description: "The command you ran and what it printed, or the file and line you read" }),
  added: JUDGED_ADDED,
});

export const judgedSchemaB1 = obj({
  id: JUDGED_ID,
  statement: JUDGED_STATEMENT,
  result: oneOf(["met", "missed", "unproven"] as const, { description: "unproven is not met. A pass needs every criterion met" }),
  evidence: str({ description: "The command you ran and what it printed, or the file and line you read. For missed or unproven: why it is not met, or what would show it met" }),
  added: JUDGED_ADDED,
});

export const previousSchema = obj({
  id: str({ pattern: DEFECT_ID, description: "The id of an open defect, as given to you (D1, D2, ...)" }),
  status: oneOf(["fixed", "open", "invalid"] as const, { description: "fixed: the work no longer shows it. open: it still shows. invalid: it was never a defect" }),
  evidence: str({ description: "Why: for invalid, what the rebuttal or a run shows; otherwise what you saw" }),
  command: opt(str({ minLength: 1, description: "For fixed and open: the command you ran now" })),
  output: opt(str({ minLength: 1, description: "For fixed and open: what it printed" })),
});

export type Criterion = Static<typeof criterionSchema>;
export type OpenDefect = Static<typeof openDefectSchema>;
export type Ledger = Static<typeof ledgerSchema>;
export type Judged = Static<typeof judgedSchemaB1>;
export type Previous = Static<typeof previousSchema>;

export interface Judgement {
  readonly verdict: "pass" | "fail";
  readonly findings?: readonly Finding[];
  readonly criteria?: readonly Judged[];
  readonly previous?: readonly Previous[];
}

export const EMPTY_LEDGER: Ledger = { criteria: [], open: [], raised: 0 };

const isLedger = compile(ledgerSchema).check;

export function ledgerOf(results: readonly ToolResultText[]): Ledger {
  let ledger = EMPTY_LEDGER;
  for (const result of results) {
    if (result.toolName !== REVIEW_TOOL || result.isError) continue;
    const details = result.details;
    if (typeof details === "object" && details !== null && "ledger" in details && isLedger(details.ledger)) ledger = details.ledger;
  }
  return ledger;
}

export function unmetCriteria(criteria: readonly Judged[] | undefined): Judged[] {
  return (criteria ?? []).filter((item) => item.result !== "met");
}

export function criteriaToJudge(ledger: Ledger, graphExists: boolean): readonly Criterion[] {
  return graphExists ? [] : ledger.criteria;
}

export function verdictRefusal(judgement: Judgement, ledger: Ledger, graphExists: boolean, bundle1 = false): string | undefined {
  const frozen = criteriaToJudge(ledger, graphExists);
  const judged = judgement.criteria ?? [];
  if (frozen.length > 0) {
    const missing = frozen.filter((criterion) => !judged.some((item) => item.id === criterion.id)).map((criterion) => criterion.id);
    if (missing.length > 0) return `The verdict must judge every criterion of the earlier review. Missing: ${missing.join(", ")}.`;
    const unlisted = judged.filter((item) => item.added === undefined && !frozen.some((criterion) => criterion.id === item.id)).map((item) => item.id);
    if (unlisted.length > 0) return `Criteria ${unlisted.join(", ")} are not in the given list. Add one only with \`added\`, saying why the request needs it.`;
  }
  const previous = judgement.previous ?? [];
  const openIds = ledger.open.map((defect) => defect.id);
  const unknown = previous.filter((item) => !openIds.includes(item.id)).map((item) => item.id);
  if (unknown.length > 0) return `\`previous\` names ${unknown.join(", ")}, which ${unknown.length === 1 ? "is" : "are"} not open. The open defects are: ${openIds.join(", ") || "none"}.`;
  const repeated = openIds.filter((id) => previous.filter((item) => item.id === id).length > 1);
  if (repeated.length > 0) return `\`previous\` names ${repeated.join(", ")} more than once. Account for each open defect once.`;
  const unaccounted = openIds.filter((id) => !previous.some((item) => item.id === id));
  if (unaccounted.length > 0) return `Account for every open defect in \`previous\`. Missing: ${unaccounted.join(", ")}.`;
  const unwitnessed = previous.filter((item) => item.status !== "invalid" && (item.command === undefined || item.output === undefined)).map((item) => item.id);
  if (unwitnessed.length > 0) return `${unwitnessed.join(", ")}: fixed and open each need \`command\` and \`output\`, what you ran now and what it printed.`;
  const unexplained = previous.filter((item) => item.status === "invalid" && item.evidence.trim() === "").map((item) => item.id);
  if (unexplained.length > 0) return `${unexplained.join(", ")}: invalid needs \`evidence\`, what shows it was never a defect.`;
  if (judgement.verdict === "pass" && previous.some((item) => item.status === "open")) return "A pass is refused while a previous defect is still open. Give a fail verdict, or show the defect is fixed or invalid.";
  if (!bundle1) return undefined;
  const unmet = unmetCriteria(judgement.criteria);
  if (judgement.verdict === "pass" && unmet.length > 0) return `A pass is refused while criteria are missed or unproven: ${unmet.map((item) => item.id).join(", ")}. Show each met, or give a fail verdict.`;
  const unexplainedUnmet = unmet.filter((item) => item.evidence.trim() === "").map((item) => item.id);
  if (unexplainedUnmet.length > 0) return `${unexplainedUnmet.join(", ")}: a missed or unproven criterion needs \`evidence\`, what you ran or read and why it is not met, or what would show it met.`;
  return undefined;
}

export interface Raised {
  readonly id: string;
  readonly finding: Finding;
}

function stillOpen(ledger: Ledger, previous: readonly Previous[]): Raised[] {
  return ledger.open.flatMap((defect) => {
    const answer = previous.find((item) => item.id === defect.id);
    if (answer === undefined || answer.status !== "open") return [];
    const witness = { evidence: answer.evidence, ...(answer.command === undefined ? {} : { command: answer.command }), ...(answer.output === undefined ? {} : { output: answer.output }) };
    return [{ id: defect.id, finding: { ...defect.finding, ...witness } }];
  });
}

function freshFindings(judgement: Judgement, bundle1: boolean): Finding[] {
  return judgement.verdict === "fail" ? (judgement.findings ?? []).filter((finding) => isDefect(finding, bundle1)) : [];
}

export function defectsOf(ledger: Ledger, judgement: Judgement, bundle1 = false): Raised[] {
  if (judgement.verdict === "pass") return [];
  const fresh = freshFindings(judgement, bundle1).map((finding, index) => ({ id: `D${ledger.raised + index + 1}`, finding }));
  return [...stillOpen(ledger, judgement.previous ?? []), ...fresh];
}

export function nextLedger(ledger: Ledger, judgement: Judgement, graphExists: boolean, snapshot?: string, bundle1 = false): Ledger {
  const own = (judgement.criteria ?? []).map((item) => ({ id: item.id, statement: item.statement }));
  const added = (judgement.criteria ?? []).flatMap((item) =>
    item.added === undefined || ledger.criteria.some((criterion) => criterion.id === item.id) ? [] : [{ id: item.id, statement: item.statement, added: item.added }],
  );
  const criteria = graphExists ? ledger.criteria : ledger.criteria.length === 0 ? own : [...ledger.criteria, ...added];
  const passed = judgement.verdict === "pass" ? snapshot : ledger.passed;
  const unmet = bundle1 ? unmetCriteria(judgement.criteria).map((item) => ({ id: item.id, evidence: item.evidence })) : [];
  return { criteria, open: defectsOf(ledger, judgement, bundle1), raised: ledger.raised + freshFindings(judgement, bundle1).length, ...(unmet.length === 0 ? {} : { unmet }), ...(passed === undefined ? {} : { passed }) };
}
