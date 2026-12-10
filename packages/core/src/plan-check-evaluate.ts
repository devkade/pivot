// The plan's evaluators: one criterion's verdict, run when a ready Report arrives. A command runs in the Assignment's
// working directory with a time limit; an artifact evaluates every declared condition (path, hash, pull request) and never
// turns "cannot check" into a pass — a symbolic link does not stand in for the file it points at; an owner criterion waits
// for a person. Nothing here decides completion: verdictOf separates what failed from what could not be judged, and the
// caller completes only when nothing of either remains.

import { createHash } from "node:crypto";
import { lstat, readFile, stat } from "node:fs/promises";
import { isAbsolute, normalize, sep } from "node:path";
import type { PlanCheck, PlanCriterion, PlanCriterionFeedback, PlanCriterionResult } from "./api.ts";
import { COMMAND_LIMIT_MS, runCommand } from "./plan-check-run.ts";

export type Judged = PlanCriterionResult;

// The directory the Assignment's evidence lives in, checked once per judgement: missing means it cannot be checked.
async function workingDirProblem(workingDir: string | undefined, what: "run in" | "check in"): Promise<Judged | undefined> {
  if (workingDir === undefined || workingDir === "") return { status: "pending", detail: `no working directory to ${what}` };
  try {
    const info = await stat(workingDir);
    if (!info.isDirectory()) return { status: "pending", detail: `${workingDir} is not a directory` };
    return undefined;
  } catch (error) {
    return { status: "pending", detail: `the working directory could not be read: ${String(error)}` };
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
    // Check every component: lstat on only the leaf follows a symbolic-link parent outside the Assignment.
    let component = workingDir as string;
    for (const part of normalize(path).split(sep)) {
      component += `${sep}${part}`;
      if ((await lstat(component)).isSymbolicLink()) return { status: "unmet", detail: `${path} is a symbolic link, not the file itself` };
    }
    const info = await lstat(file);
    if (digest !== undefined) {
      if (!info.isFile()) return { status: "unmet", detail: `${path} is not a file` };
      const actual = sha256(await readFile(file));
      if (actual !== digest) return { status: "unmet", detail: `${path} hashed ${actual}` };
    }
    return { status: "met" };
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") return { status: "unmet", detail: `${path} is missing` };
    return { status: "pending", detail: `${path} could not be checked: ${String(error)}` };
  }
}

async function judgePullRequest(pr: number, workingDir: string, limitMs: number): Promise<Judged> {
  // gh answers for the repository of its working directory; the Assignment's own directory is the only identity this
  // check has, so a host directory is never inherited.
  const run = await runCommand(["gh", "pr", "view", String(pr), "--json", "state", "--jq", ".state"], workingDir, limitMs, undefined);
  if ("error" in run) return { status: "pending", detail: `gh pr view: ${run.error}; output: ${JSON.stringify(run.output)}` };
  const state = run.output.trim();
  if (run.code !== 0) return { status: "pending", detail: `gh pr view exited ${run.code}, expected 0; output: ${JSON.stringify(run.output)}` };
  if (state === "OPEN") return { status: "met" };
  if (state === "CLOSED" || state === "MERGED") return { status: "unmet", detail: `pull request ${pr} is ${state}` };
  return { status: "pending", detail: `pull request ${pr} returned an unknown state: ${state}` };
}

export async function judgeCheck(check: PlanCheck, workingDir: string | undefined, limitMs = COMMAND_LIMIT_MS): Promise<Judged> {
  if ("cmd" in check) {
    const problem = await workingDirProblem(workingDir, "run in");
    if (problem !== undefined) return problem;
    const run = await runCommand(check.cmd, workingDir as string, limitMs, check.pattern);
    if ("error" in run) return { status: "pending", detail: `${run.error}; output: ${JSON.stringify(run.output)}` };
    const expected = check.expect ?? 0;
    if (run.code !== expected) return { status: "unmet", detail: `exit ${run.code}, expected ${expected}; output: ${JSON.stringify(run.output)}` };
    if (check.pattern !== undefined && !run.patternHit) return { status: "unmet", detail: `exit ${run.code}, expected ${expected}; output did not contain ${JSON.stringify(check.pattern)}; output: ${JSON.stringify(run.output)}` };
    return { status: "met" };
  }
  if ("reason" in check) return { status: "pending", detail: `a person judges it: ${check.reason}` };
  // Every artifact condition is evidence from the Assignment's directory; without it nothing can be checked, PR included.
  const problem = await workingDirProblem(workingDir, "check in");
  if (problem !== undefined) return problem;
  const declared: Judged[] = [];
  if (check.pr !== undefined) declared.push(await judgePullRequest(check.pr, workingDir as string, limitMs));
  if (check.path !== undefined) declared.push(await judgeArtifact(check.path, check.sha256, workingDir));
  if (declared.length === 0) return { status: "pending", detail: "a criterion with no check" };
  return combine(declared);
}

/** One criterion's verdict: an owner criterion waits for a person, the other kinds go through their check. */
export async function judgeCriterion(criterion: PlanCriterion, workingDir: string | undefined, limitMs = COMMAND_LIMIT_MS): Promise<Judged> {
  return judgeCheck(criterion.check, workingDir, limitMs);
}

/**
 * The plan judgement's effect on completion: a required criterion that failed returns the Report, and a required criterion
 * left pending (a person's owner criterion, or a check the core could not run) keeps the completion from being recorded at
 * all. An optional criterion never blocks either way.
 */
export function verdictOf(
  criteria: readonly PlanCriterion[],
  results: Readonly<Record<string, PlanCriterionResult>>,
): { unmet: PlanCriterion[]; pending: PlanCriterionFeedback[] } {
  const required = criteria.filter((criterion) => criterion.required !== false);
  const unmet = required.filter((criterion) => results[criterion.id]?.status === "unmet");
  const pending = required.flatMap((criterion) => {
    const result = results[criterion.id];
    if ((result?.status ?? "pending") !== "pending") return [];
    return [{ id: criterion.id, text: criterion.statement, check: criterion.check, detail: result?.detail ?? "cannot check" }];
  });
  return { unmet, pending };
}
