// A Ticket's plan, checked where it enters the core. Main writes the plan with create_ticket (or rewrites it after a
// rejection while the Ticket waits for approval); the core decides whether it may be stored. The plan is fixed at
// approval and never changes while the Ticket runs: a plan that turns out wrong ends the Ticket and Main writes a new
// plan for a new Ticket.
import { isAbsolute, normalize, sep } from "node:path";
import type {
  PlanCheck,
  PlanCheckInput,
  PlanCriterion,
  PlanCriterionInput,
  PlanDeliverable,
  PlanDeliverableInput,
  PlanInput,
  Plan,
} from "./api.ts";
import { CoreError } from "./errors.ts";

/** The plan's content, validated, before the core assigns its revision and state. */
export type PlanDraft = Omit<Plan, "rev" | "state" | "approvedAt" | "rejectedAt" | "rejectedReason" | "cancelledAt">;

function refuse(why: string): never {
  throw new CoreError("invalid_input", `plan: ${why}`);
}

const filled = (value: string | undefined, what: string): string => {
  if (typeof value !== "string") refuse(`${what} must be a string`);
  const trimmed = value.trim();
  if (trimmed === "") refuse(`${what} is empty`);
  return trimmed;
};

const list = <T>(values: readonly T[] | undefined, what: string): readonly T[] => {
  if (values === undefined) return [];
  if (!Array.isArray(values)) refuse(`${what} must be an array`);
  return values;
};

const filledList = (values: readonly string[] | undefined, what: string): string[] => Array.from(list(values, what), (value, index) => filled(value, `${what}[${index}]`));

// A path inside the Ticket's working directory: relative, and normalized it never climbs out. The core cannot see symbolic
// links here, so the rule is the spelling a model controls.
export function planPathInside(path: string | undefined, what: string): string {
  const given = filled(path, `${what}: path`);
  if (given.includes("\0")) refuse(`${what}: path contains a null character`);
  if (isAbsolute(given)) refuse(`${what}: ${given} is absolute; a plan names paths inside the Ticket's working directory`);
  const normalized = normalize(given);
  if (normalized === ".." || normalized.startsWith(`..${sep}`)) refuse(`${what}: ${given} leaves the Ticket's working directory`);
  return normalized;
}

const DELIVERABLE_KINDS: readonly string[] = ["file", "dir", "pr"];
const CRITERION_KINDS: readonly string[] = ["command", "artifact", "owner"];

function deliverableOf(input: PlanDeliverableInput, index: number): PlanDeliverable {
  const where = `deliverables[${index}]`;
  if (input === null || typeof input !== "object") refuse(`${where} must be an object`);
  const kind = DELIVERABLE_KINDS.includes(input.kind) ? (input.kind as PlanDeliverable["kind"]) : refuse(`${where}: kind must be file, dir or pr, not ${JSON.stringify(input.kind)}`);
  // A pull request is not a file in the worktree; its path is a label, so only its spelling inside the worktree is checked.
  const path = kind === "pr" ? filled(input.path, `${where}: path`) : planPathInside(input.path, where);
  return { path, kind };
}

// Each criterion says how it is judged; a criterion with no check is refused. An owner criterion (only a person can judge
// it) must say why a command cannot express the check.
function checkOf(kind: string, check: PlanCheckInput | undefined, where: string): PlanCheck {
  if (check === null || typeof check !== "object" || Array.isArray(check)) refuse(`${where}: a check object is required`);
  switch (kind) {
    case "command": {
      const cmd = Array.from(list(check.cmd, `${where}: check.cmd`), (part, index) => {
        if (typeof part !== "string" || part.includes("\0")) refuse(`${where}: check.cmd[${index}] must be a string without null characters`);
        if (index === 0 && part.trim() === "") refuse(`${where}: check.cmd[0] is empty`);
        return part;
      });
      if (cmd.length === 0) refuse(`${where}: a command criterion needs check.cmd`);
      if (check.expect !== undefined && !Number.isInteger(check.expect)) refuse(`${where}: check.expect must be an exit code`);
      if (check.pattern !== undefined) filled(check.pattern, `${where}: check.pattern`);
      return { cmd, ...(check.expect === undefined ? {} : { expect: check.expect }), ...(check.pattern === undefined ? {} : { pattern: check.pattern }) };
    }
    case "artifact": {
      const pr = check.pr;
      if (pr !== undefined && (!Number.isInteger(pr) || pr < 1)) refuse(`${where}: check.pr must be a pull request number`);
      if (check.path !== undefined && typeof check.path !== "string") refuse(`${where}: check.path must be a string`);
      if (check.sha256 !== undefined && typeof check.sha256 !== "string") refuse(`${where}: check.sha256 must be a string`);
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
      return { reason: filled(check.reason, `${where}: check.reason`) };
    default:
      return refuse(`${where}: kind must be command, artifact or owner, not ${JSON.stringify(kind)}`);
  }
}

function sourceOf(input: unknown, where: string): NonNullable<PlanCriterion["source"]> {
  if (input === null || typeof input !== "object" || Array.isArray(input)) refuse(`${where}: source must be an object`);
  if (!("kind" in input)) refuse(`${where}: source.kind must be request or context`);
  if (input.kind === "request") {
    if (Object.keys(input).some((key) => key !== "kind" && key !== "quote")) refuse(`${where}: request source only accepts kind and quote`);
    if (!("quote" in input) || typeof input.quote !== "string") refuse(`${where}: source.quote must be a string`);
    filled(input.quote, `${where}: source.quote`);
    return { kind: "request", quote: input.quote };
  }
  if (input.kind === "context") {
    if (Object.keys(input).some((key) => key !== "kind" && key !== "ref" && key !== "reason")) refuse(`${where}: context source only accepts kind, ref and reason`);
    if (!("ref" in input) || typeof input.ref !== "string") refuse(`${where}: source.ref must be a string`);
    if (!("reason" in input) || typeof input.reason !== "string") refuse(`${where}: source.reason must be a string`);
    return { kind: "context", ref: filled(input.ref, `${where}: source.ref`), reason: filled(input.reason, `${where}: source.reason`) };
  }
  return refuse(`${where}: source.kind must be request or context`);
}

function criterionOf(input: PlanCriterionInput, index: number): PlanCriterion {
  const where = `criteria[${index}]`;
  if (input === null || typeof input !== "object") refuse(`${where} must be an object`);
  if (input.required !== undefined && typeof input.required !== "boolean") refuse(`${where}: required must be a boolean`);
  const id = filled(input.id, `${where}: id`);
  if (!/^[A-Za-z0-9_-]{1,16}$/.test(id)) refuse(`${where}: id must be 1 to 16 letters, digits, _ or -`);
  const kind = CRITERION_KINDS.includes(input.kind) ? input.kind : refuse(`${where}: kind must be command, artifact or owner, not ${JSON.stringify(input.kind)}`);
  return { id, statement: filled(input.statement, `${where}: statement`), kind: kind as PlanCriterion["kind"], check: checkOf(kind, input.check, where), required: input.required ?? true, ...(input.source === undefined ? {} : { source: sourceOf(input.source, where) }) };
}

/** The plan as the core stores it, checked: no empty required field, every criterion judged, every path inside the worktree. */
export function validatePlan(input: PlanInput): PlanDraft {
  if (input === undefined || input === null || typeof input !== "object") refuse("a plan is required");
  const goal = filled(input.goal, "goal");
  const deliverables = Array.from(list(input.deliverables, "deliverables"), deliverableOf);
  if (deliverables.length === 0) refuse("deliverables is empty; name what the work produces");
  const criteria = Array.from(list(input.criteria, "criteria"), criterionOf);
  if (criteria.length === 0) refuse("criteria is empty; name at least one way completion is judged");
  const ids = new Set<string>();
  for (const criterion of criteria) {
    if (ids.has(criterion.id)) refuse(`criteria: id ${criterion.id} is used twice`);
    ids.add(criterion.id);
  }
  return {
    goal,
    deliverables,
    criteria,
    stop: filled(input.stop, "stop"),
    nonGoals: filledList(input.nonGoals, "nonGoals"),
    assumptions: filledList(input.assumptions, "assumptions"),
  };
}

/** The plan's next revision: content only, waiting for approval. */
export function nextPlan(current: Plan | undefined, draft: PlanDraft): Plan {
  return { ...draft, rev: (current?.rev ?? 0) + 1, state: "pending" };
}

/** Whether the draft says exactly what the plan already says (a retried write stores no new revision). */
export function samePlan(current: Plan, draft: PlanDraft): boolean {
  return JSON.stringify({ ...current, rev: 0, state: "pending", approvedAt: undefined, rejectedAt: undefined, rejectedReason: undefined }) === JSON.stringify({ ...draft, rev: 0, state: "pending", approvedAt: undefined, rejectedAt: undefined, rejectedReason: undefined });
}
