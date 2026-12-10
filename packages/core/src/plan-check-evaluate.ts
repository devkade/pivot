// The evaluators: one criterion kind's verdict. A custom command goes through the runner; an artifact evaluates every
// declared condition (path, hash, pull request) and never turns "cannot check" into a pass; an owner criterion waits for
// a person. A check with no working directory at all is pending, PR included, because gh answers for its directory's
// repository and the host's directory is not this Assignment's evidence.

import { createHash } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import { isAbsolute, normalize, sep } from "node:path";
import type { PlanCheck, PlanCriterion, PlanCriterionResult } from "./api.ts";
import { COMMAND_LIMIT_MS, runCommand } from "./plan-check-run.ts";

export type Judged = PlanCriterionResult;

// The directory the Assignment's evidence lives in, checked once per judgement: missing means it cannot be checked.
async function workingDirProblem(workingDir: string | undefined, what: "run in" | "check in"): Promise<Judged | undefined> {
  if (workingDir === undefined || workingDir === "") return { status: "pending", detail: `no working directory to ${what}` };
  try {
    const info = await stat(workingDir);
    if (!info.isDirectory()) return { status: "pending", detail: `${workingDir} is not a directory` };
    return undefined;
  } catch {
    return { status: "pending", detail: "the working directory is gone" };
  }
}

function artifactPath(path: string, workingDir: string): string | undefined {
  if (isAbsolute(path)) return undefined;
  const normalized = normalize(path);
  if (normalized === ".." || normalized.startsWith(`..${sep}`)) return undefined;
  return `${workingDir}${sep}${normalized}`;
}

function sha256(buffer: Buffer): string {
  return createHash("sha256").update(buffer).digest("hex");
}

// Every declared artifact condition is evaluated; one meeting does not excuse another failing, and one that cannot run
// keeps the whole check pending instead of reading as a pass.
function combine(results: readonly Judged[]): Judged {
  const unmet = results.filter((result) => result.status === "unmet");
  if (unmet.length > 0) return { status: "unmet", detail: unmet.map((result) => result.detail ?? "unmet").join("; ") };
  const pending = results.filter((result) => result.status === "pending");
  if (pending.length > 0) return { status: "pending", detail: pending.map((result) => result.detail ?? "cannot check").join("; ") };
  return { status: "met" };
}

async function judgeArtifact(path: string, digest: string | undefined, workingDir: string | undefined): Promise<Judged> {
  const problem = await workingDirProblem(workingDir, "check in");
  if (problem !== undefined) return problem;
  const file = artifactPath(path, workingDir as string);
  if (file === undefined) return { status: "unmet", detail: `${path} is outside the working directory` };
  try {
    const info = await stat(file);
    if (digest !== undefined) {
      if (!info.isFile()) return { status: "unmet", detail: `${path} is not a file` };
      const actual = sha256(await readFile(file));
      if (actual !== digest) return { status: "unmet", detail: `${path} hashed ${actual}` };
    }
    return { status: "met" };
  } catch {
    return { status: "unmet", detail: `${path} is missing` };
  }
}

async function judgePullRequest(pr: number, workingDir: string, limitMs: number): Promise<Judged> {
  // gh answers for the repository of its working directory; the Assignment's own directory is the only identity this
  // check has, so a host directory is never inherited.
  const run = await runCommand(["gh", "pr", "view", String(pr), "--json", "state", "--jq", ".state"], workingDir, limitMs, undefined);
  if ("error" in run) return { status: "pending", detail: run.error };
  const state = run.output.trim();
  if (run.code !== 0) return { status: "unmet", detail: state === "" ? `gh exited ${run.code}` : state };
  return state === "OPEN" ? { status: "met" } : { status: "unmet", detail: `pull request ${pr} is ${state || "unknown"}` };
}

export async function judgeCheck(check: PlanCheck, workingDir: string | undefined, limitMs = COMMAND_LIMIT_MS): Promise<Judged> {
  if ("cmd" in check) {
    const problem = await workingDirProblem(workingDir, "run in");
    if (problem !== undefined) return problem;
    const run = await runCommand(check.cmd, workingDir as string, limitMs, check.pattern);
    if ("error" in run) return { status: "pending", detail: run.error };
    const expected = check.expect ?? 0;
    if (run.code !== expected) return { status: "unmet", detail: `exit ${run.code}, expected ${expected}` };
    if (check.pattern !== undefined && !run.patternHit) return { status: "unmet", detail: `output did not contain ${JSON.stringify(check.pattern)}` };
    return { status: "met" };
  }
  if ("evidence" in check) return { status: "pending", detail: "an owner criterion waits for a person" };
  // Every artifact condition is evidence from the Assignment's directory; without it nothing can be checked, PR included.
  const problem = await workingDirProblem(workingDir, "check in");
  if (problem !== undefined) return problem;
  const declared: Judged[] = [];
  if (check.pr !== undefined) declared.push(await judgePullRequest(check.pr, workingDir as string, limitMs));
  if (check.path !== undefined) declared.push(await judgeArtifact(check.path, check.sha256, workingDir));
  if (declared.length === 0) return { status: "pending", detail: "a criterion with no check" };
  return combine(declared);
}

/** One criterion's verdict: an owner criterion waits for a person, the other kinds go through leader judging. */
export async function judgeCriterion(criterion: PlanCriterion, workingDir: string | undefined, limitMs = COMMAND_LIMIT_MS): Promise<Judged> {
  if (criterion.kind === "owner") {
    // A person's judgement recorded on the card before this Assignment's ready Report (the console's 확인) is the verdict;
    // otherwise the criterion waits for one.
    if (criterion.status === "met" || criterion.status === "waived") return { status: criterion.status };
    return { status: "pending", detail: "an owner criterion waits for a person" };
  }
  return judgeCheck(criterion.check, workingDir, limitMs);
}

/**
 * The card judgement's effect on completion: a required criterion whose verdict is `unmet` blocks it, a criterion left
 * `pending` (uncheckable, or an owner's to judge) completes it with the `unchecked` mark, and `met` or `waived` does
 * neither.
 */
export function verdictOf(
  criteria: readonly PlanCriterion[],
  results: Readonly<Record<string, PlanCriterionResult>>,
): { unmet: PlanCriterion[]; unchecked: { id: string; text: string; detail?: string }[] } {
  const unmet = criteria.filter((criterion) => criterion.required !== false && results[criterion.id]?.status === "unmet");
  const unchecked = criteria.flatMap((criterion) => {
    const result = results[criterion.id];
    if ((result?.status ?? "pending") !== "pending") return [];
    return [{ id: criterion.id, text: criterion.statement, ...(result?.detail === undefined ? {} : { detail: result.detail }) }];
  });
  return { unmet, unchecked };
}
