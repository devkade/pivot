// A Ticket's plan card, checked at the boundary where it enters the core. The model writes the card; the core decides
// whether it may be stored: a deliverable or artifact path stays inside the Ticket's working directory, every criterion
// names how it is judged, and the goal is about the brief rather than some other job. The state machine is deliberately
// small (P1): a write is a draft, a proposal, or — with approval off — an approval, always as a new revision.
import { isAbsolute, normalize, sep } from "node:path";
import type { PlanApproval, PlanCheck, PlanCriterion, PlanCriterionKind, PlanDeliverable, PlanLedgerEntry, PlanState, PlanValue, PlanVerification } from "./api.ts";
import type { PlanRecordValue } from "./docs.ts";
import { CoreError } from "./errors.ts";

// What the `plan` tool hands over, before the core assigns the revision and state. Field types stay loose here because a
// model wrote them: every value is checked below, and a tool-registered schema is not the last word.
export type PlanCheckInput = {
  readonly cmd?: readonly string[] | undefined;
  readonly expect?: number | undefined;
  readonly pattern?: string | undefined;
  readonly path?: string | undefined;
  readonly sha256?: string | undefined;
  readonly pr?: number | undefined;
  readonly evidence?: string | undefined;
};

export type PlanCriterionInput = {
  readonly id: string;
  readonly statement: string;
  readonly kind: string;
  readonly check: PlanCheckInput;
  readonly required?: boolean | undefined;
};

export type PlanDeliverableInput = { readonly path: string; readonly kind: string; readonly mustExist?: boolean | undefined };

export type PlanVerificationInput = { readonly cmd: readonly string[]; readonly expect?: number | undefined };

export type PlanWriteInput = {
  /** A standalone plan: the request it answers, named explicitly; the core saves its text as the Ticket's brief. */
  readonly triggerRef?: string;
  /** What the card is about, in the person's language; the Ticket created from the approved card inherits it. */
  readonly title: string;
  readonly goal: string;
  readonly inputs: readonly string[];
  readonly deliverables: readonly PlanDeliverableInput[];
  readonly stop: string;
  readonly criteria: readonly PlanCriterionInput[];
  readonly nonGoals?: readonly string[] | undefined;
  readonly assumptions?: readonly string[] | undefined;
  readonly risks?: readonly string[] | undefined;
  readonly verification?: readonly PlanVerificationInput[] | undefined;
};

/** The card's content, validated: what a write replaces, before revision and state are assigned. */
export type PlanDraft = Omit<PlanValue, "rev" | "state" | "approval" | "approvedAt" | "approvedBy">;

function refuse(why: string): never {
  throw new CoreError("invalid_input", `plan: ${why}`);
}

const filled = (value: string | undefined, what: string): string => {
  const trimmed = value?.trim() ?? "";
  if (trimmed === "") refuse(`${what} is empty`);
  return trimmed;
};

const filledList = (values: readonly string[] | undefined, what: string): string[] => (values ?? []).map((value, index) => filled(value, `${what}[${index}]`));

// A deliverable or an artifact is a path inside the Ticket's working directory. The core cannot see symbolic links here,
// so the rule is the spelling a model controls: relative, and normalized it never climbs out.
export function planPathInside(path: string | undefined, what: string): string {
  const given = filled(path, `${what}: path`);
  if (isAbsolute(given)) refuse(`${what}: ${given} is absolute; a plan names paths inside the Ticket's working directory`);
  const normalized = normalize(given);
  if (normalized === ".." || normalized.startsWith(`..${sep}`)) refuse(`${what}: ${given} leaves the Ticket's working directory`);
  return normalized;
}

const TERMS = /[\p{L}\p{N}]+/gu;
const termsOf = (text: string): string[] => (text.toLowerCase().match(TERMS) ?? []).filter((term) => term.length >= 2);

// Whether the goal is about this Ticket's brief at all. One shared word of four or more characters (allowing for a
// language's endings, so a word contains the other) is enough: shorter words are the grammar both sentences share ("the",
// "and", "its"). This catches a plan for a different job; the semantic review lands with P3.
export function goalMentionsBrief(goal: string, brief: string): boolean {
  const briefTerms = termsOf(brief);
  if (briefTerms.length === 0) return true;
  const floor = briefTerms.some((term) => term.length >= 4) ? 4 : 2;
  const shared = briefTerms.filter((term) => term.length >= floor);
  return termsOf(goal).some((goalTerm) => goalTerm.length >= floor && shared.some((briefTerm) => goalTerm.includes(briefTerm) || briefTerm.includes(goalTerm)));
}

const CRITERION_KINDS: readonly string[] = ["command", "artifact", "owner"];

// Each kind has one way of being judged, and a criterion without it is refused: a command without a command, an artifact
// without a path, an owner criterion without the evidence it needs.
function checkOf(kind: PlanCriterionKind, check: PlanCheckInput | undefined, where: string): PlanCheck {
  if (check === undefined) refuse(`${where}: a check is required`);
  switch (kind) {
    case "command": {
      const cmd = (check.cmd ?? []).map((part, index) => filled(part, `${where}: check.cmd[${index}]`));
      if (cmd.length === 0) refuse(`${where}: a command criterion needs check.cmd`);
      if (check.expect !== undefined && !Number.isInteger(check.expect)) refuse(`${where}: check.expect must be an exit code`);
      if (check.pattern !== undefined) filled(check.pattern, `${where}: check.pattern`);
      return { cmd, ...(check.expect === undefined ? {} : { expect: check.expect }), ...(check.pattern === undefined ? {} : { pattern: check.pattern }) };
    }
    case "artifact": {
      const pr = check.pr;
      if (pr !== undefined && (!Number.isInteger(pr) || pr < 1)) refuse(`${where}: check.pr must be a pull request number`);
      if (check.path === undefined || check.path.trim() === "") {
        if (pr === undefined) refuse(`${where}: an artifact criterion needs check.path or check.pr`);
        if (check.sha256 !== undefined) refuse(`${where}: check.sha256 needs check.path`);
        return { pr };
      }
      const path = planPathInside(check.path, `${where}: artifact`);
      const sha256 = check.sha256?.trim().toLowerCase();
      if (sha256 !== undefined && !/^[0-9a-f]{64}$/.test(sha256)) refuse(`${where}: check.sha256 must be 64 hexadecimal characters`);
      return { path, ...(sha256 === undefined ? {} : { sha256 }), ...(pr === undefined ? {} : { pr }) };
    }
    case "owner":
      return { evidence: filled(check.evidence, `${where}: check.evidence`) };
  }
}

function deliverableOf(input: PlanDeliverableInput, index: number): PlanDeliverable {
  const where = `deliverables[${index}]`;
  const path = planPathInside(input.path, where);
  if (input.kind !== "file" && input.kind !== "dir") refuse(`${where}: kind must be file or dir, not ${JSON.stringify(input.kind)}`);
  return { path, kind: input.kind, mustExist: input.mustExist ?? true };
}

function criterionOf(input: PlanCriterionInput, index: number): PlanCriterion {
  const where = `criteria[${index}]`;
  const id = filled(input.id, `${where}: id`);
  if (!/^[A-Za-z0-9_-]{1,16}$/.test(id)) refuse(`${where}: id must be 1 to 16 letters, digits, _ or -`);
  const kind = CRITERION_KINDS.includes(input.kind) ? (input.kind as PlanCriterionKind) : refuse(`criterion kind must be command, artifact or owner, not ${JSON.stringify(input.kind)}`);
  return { id, statement: filled(input.statement, `${where}: statement`), kind, check: checkOf(kind, input.check, where), required: input.required ?? true, status: "pending" };
}

function verificationOf(input: PlanVerificationInput, index: number): PlanVerification {
  const where = `verification[${index}]`;
  const cmd = (input.cmd ?? []).map((part, partIndex) => filled(part, `${where}: cmd[${partIndex}]`));
  if (cmd.length === 0) refuse(`${where}: a verification needs cmd`);
  if (input.expect !== undefined && !Number.isInteger(input.expect)) refuse(`${where}: expect must be an exit code`);
  return { cmd, expect: input.expect ?? 0 };
}

/** The card's content, validated against the Ticket's brief; throws `invalid_input` with the rule it broke. */
export function validatePlan(input: PlanWriteInput, brief: string): PlanDraft {
  const title = filled(input.title, "title");
  const goal = filled(input.goal, "goal");
  if (!goalMentionsBrief(goal, brief)) refuse("goal shares no word with the Ticket's brief; plan the work the brief asks for");
  const inputs = filledList(input.inputs, "inputs");
  if (inputs.length === 0) refuse("inputs is empty; name what the plan starts from, the brief at least");
  const deliverables = input.deliverables.map(deliverableOf);
  if (deliverables.length === 0) refuse("deliverables is empty; name what the work produces");
  const criteria = input.criteria.map(criterionOf);
  if (criteria.length === 0) refuse("criteria is empty; name at least one way completion is judged");
  const ids = new Set<string>();
  for (const criterion of criteria) {
    if (ids.has(criterion.id)) refuse(`criteria: id ${criterion.id} is used twice`);
    ids.add(criterion.id);
  }
  return {
    title,
    goal,
    inputs,
    deliverables,
    stop: filled(input.stop, "stop"),
    criteria,
    nonGoals: filledList(input.nonGoals, "nonGoals"),
    assumptions: filledList(input.assumptions, "assumptions"),
    risks: filledList(input.risks, "risks"),
    verification: (input.verification ?? []).map(verificationOf),
  };
}

export type PlanWriteState = "draft" | "proposed";

/** The state a write aims at: the draft itself, or the approval the mode gives it. */
export function planTargetState(state: PlanWriteState, approval: PlanApproval): PlanState {
  return state === "draft" ? "draft" : approval === "off" ? "approved" : "proposed";
}

// The comparable content of a card: the fields a write replaces, with each check's defaults and each criterion's judged
// status left out, so the same words compare equal whatever the writer or an earlier judge filled in.
function comparable(card: PlanDraft): string {
  const check = (value: PlanCheck): unknown => {
    if ("cmd" in value) return { cmd: value.cmd, expect: value.expect ?? 0, pattern: value.pattern ?? null };
    if ("evidence" in value) return { evidence: value.evidence };
    return { path: value.path ?? null, sha256: value.sha256 ?? null, pr: value.pr ?? null };
  };
  return JSON.stringify({
    title: card.title,
    goal: card.goal,
    inputs: card.inputs,
    deliverables: card.deliverables.map((item) => ({ path: item.path, kind: item.kind, mustExist: item.mustExist })),
    stop: card.stop,
    criteria: card.criteria.map((criterion) => ({ id: criterion.id, statement: criterion.statement, kind: criterion.kind, check: check(criterion.check), required: criterion.required })),
    nonGoals: card.nonGoals,
    assumptions: card.assumptions,
    risks: card.risks,
    verification: card.verification.map((item) => ({ cmd: item.cmd, expect: item.expect })),
  });
}

/**
 * Whether a write would store exactly what the card already says, in the state it already has. A retried call after a
 * lost answer, or a model writing the same card again after a provider failure, then changes no revision and no ledger.
 */
export function samePlan(current: PlanValue | undefined, draft: PlanDraft, target: PlanState, approval: PlanApproval): boolean {
  return current !== undefined && current.state === target && current.approval === approval && comparable(current) === comparable(draft);
}

/** The card's next revision and the ledger entry that records the move: the whole of P1's approval chain. */
export function planMove(
  current: PlanValue | undefined,
  draft: PlanDraft,
  input: { readonly approval: PlanApproval; readonly state: PlanWriteState; readonly at: number; readonly by: "main" | "executor" },
): { readonly plan: PlanValue; readonly event: PlanLedgerEntry } {
  const to = planTargetState(input.state, input.approval);
  return {
    plan: {
      ...draft,
      rev: (current?.rev ?? 0) + 1,
      state: to,
      approval: input.approval,
      ...(to === "approved" ? { approvedAt: input.at, approvedBy: "auto" as const } : {}),
    },
    event: { rev: (current?.rev ?? 0) + 1, at: input.at, from: current?.state ?? "none", to, by: to === "approved" ? "auto" : input.by },
  };
}

/** A standalone plan's next revision and its own ledger: the same move the Ticket card made, keyed by planId. */
export function planRecordMove(
  current: PlanRecordValue | undefined,
  draft: PlanDraft,
  input: { readonly planId: string; readonly approval: PlanApproval; readonly state: PlanWriteState; readonly at: number; readonly by: "main" | "executor" },
): PlanRecordValue {
  const rev = (current?.rev ?? 0) + 1;
  const to = planTargetState(input.state, input.approval);
  const event: PlanLedgerEntry = { rev, at: input.at, from: current?.state ?? "none", to, by: to === "approved" ? "auto" : input.by };
  return {
    ...draft,
    planId: input.planId,
    rev,
    state: to,
    approval: input.approval,
    ...(to === "approved" ? { approvedAt: input.at, approvedBy: "auto" as const } : {}),
    ledger: [...(current?.ledger ?? []), event],
  };
}

/** The same no-op rule for a standalone plan: a repeated write stores no revision. */
export function samePlanRecord(current: PlanRecordValue | undefined, draft: PlanDraft, target: PlanState, approval: PlanApproval): boolean {
  return current !== undefined && current.rev > 0 && current.state === target && current.approval === approval && comparable(current) === comparable(draft);
}

/** A person's decision on a proposed plan (standalone, or a Ticket's pending proposal). */
export function decidedPlan<T extends PlanValue>(current: T & { readonly planId?: string; readonly ledger?: PlanLedgerEntry[] }, decision: "approve" | "reject", at: number): T {
  if (current.rev === 0 || (current.state !== "proposed" && current.state !== "draft")) refuse(`the card is ${current.state}; only a proposed card can be decided`);
  const to: PlanState = decision === "approve" ? "approved" : "rejected";
  return {
    ...current,
    state: to,
    ...(to === "approved" ? { approvedAt: at, approvedBy: "owner" as const } : {}),
    ...("ledger" in current ? { ledger: [...(current.ledger ?? []), { rev: current.rev, at, from: current.state, to, by: "owner" as const }] } : {}),
  };
}

// Whether any criterion got easier to pass: a deleted criterion, a required one made optional, a changed command, exit
// code, pattern, artifact path, hash, pull request or owner evidence. Adding criteria only strengthens.
function checkWeakens(before: PlanCheck, after: PlanCheck): boolean {
  if ("cmd" in before) {
    if (!("cmd" in after)) return true;
    return (
      before.cmd.length !== after.cmd.length ||
      before.cmd.some((part, index) => part !== after.cmd[index]) ||
      (before.expect ?? 0) !== (after.expect ?? 0) ||
      (before.pattern !== undefined && before.pattern !== after.pattern)
    );
  }
  if ("evidence" in before) return !("evidence" in after) || before.evidence !== after.evidence;
  if ("cmd" in after || "evidence" in after) return true;
  return (before.path ?? "") !== (after.path ?? "") || (before.sha256 !== undefined && before.sha256 !== after.sha256) || (before.pr !== undefined && before.pr !== after.pr);
}

/** Whether a proposed card makes the current contract easier to satisfy. Weakening needs a person in every approval mode. */
export function weakenedBy(current: PlanValue, next: PlanDraft): boolean {
  const after = new Map(next.criteria.map((criterion) => [criterion.id, criterion]));
  for (const before of current.criteria) {
    const proposed = after.get(before.id);
    if (proposed === undefined || proposed.kind !== before.kind) return true;
    if (before.required && !proposed.required) return true;
    if (checkWeakens(before.check, proposed.check)) return true;
  }
  return false;
}

/**
 * An Executor's write to its Ticket's card. The creation card is the contract: with approval off a stronger card applies at
 * once, while a weaker one — under either mode — is only a proposal a person must approve. The current revision stays
 * effective until then.
 */
export function executorCardWrite(
  current: PlanValue,
  draft: PlanDraft,
  input: { readonly approval: PlanApproval; readonly at: number },
): { readonly plan?: PlanValue; readonly proposal?: PlanValue; readonly event: PlanLedgerEntry; readonly applied: boolean } {
  const rev = current.rev + 1;
  const weakening = weakenedBy(current, draft);
  const to: PlanState = input.approval === "off" && !weakening ? "approved" : "proposed";
  const card: PlanValue = {
    ...draft,
    rev,
    state: to,
    approval: input.approval,
    ...(to === "approved" ? { approvedAt: input.at, approvedBy: "auto" as const } : {}),
  };
  return {
    ...(to === "approved" ? { plan: card } : { proposal: card }),
    event: { rev, at: input.at, from: current.state, to, by: to === "approved" ? "auto" : "executor" },
    applied: to === "approved",
  };
}

/** The card as one message reads it: what a proposal's reviewer needs before writing the revision. */
export function planSummary(card: PlanValue): string {
  return [
    `goal: ${card.goal}`,
    `deliverables: ${card.deliverables.map((item) => item.path).join(", ")}`,
    `stop: ${card.stop}`,
    ...card.criteria.map((criterion) => `${criterion.id} (${criterion.kind}) ${criterion.statement}`),
    ...(card.nonGoals.length === 0 ? [] : [`non-goals: ${card.nonGoals.join("; ")}`]),
  ].join("\n");
}
