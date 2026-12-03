// What `npm run merge` decides before it touches a branch, kept free of git and gh so recorded reviews can drive it.
// The reason it exists: #293 merged sixteen minutes after its review requested changes, because the merge step read only
// `mergeable` and draft. Here the review state is the first thing read, and a refusal names the review behind it.

export const BASE = "dev";

export interface Review {
  readonly author: { readonly login: string } | null;
  readonly state: string;
  readonly submittedAt: string;
  readonly commit: { readonly oid: string } | null;
  readonly body: string;
}

/** The fields `gh pr view --json` returns that the merge reads. */
export interface PullRequest {
  readonly number: number;
  readonly title: string;
  readonly state: string;
  readonly isDraft: boolean;
  readonly isCrossRepository: boolean;
  readonly baseRefName: string;
  readonly headRefName: string;
  readonly headRefOid: string;
  readonly reviews: readonly Review[];
  readonly statusCheckRollup?: readonly { readonly conclusion?: string; readonly state?: string }[];
}

export interface Findings {
  readonly high: number;
  readonly medium: number;
}

// The review automation opens its body with `**Verdict: …** (high N, medium N, low N)` and an in-session review ends with
// `Review findings: high N, medium N, low N`; a review written by hand may only number its findings, each led by its
// severity (`1. **medium** …`, `2. high — …`). Any of these makes a COMMENTED review a verdict.
export function findingsOf(body: string): Findings | undefined {
  const header = /\bhigh (\d+), medium (\d+)/i.exec(body);
  if (header !== null) return { high: Number(header[1]), medium: Number(header[2]) };
  const listed = [...body.matchAll(/^\s*\d+\.\s+\**\s*(high|medium)\b(?!-)/gim)].map((match) => match[1]!.toLowerCase());
  if (listed.length === 0) return undefined;
  return { high: listed.filter((level) => level === "high").length, medium: listed.filter((level) => level === "medium").length };
}

const decides = (review: Review): boolean =>
  review.state === "APPROVED" || review.state === "CHANGES_REQUESTED" || (review.state === "COMMENTED" && findingsOf(review.body) !== undefined);

/**
 * Each reviewer's latest review that decides something. A dismissed or pending review decides nothing, and neither does a
 * plain comment, so a remark after a request for changes does not clear it.
 */
export function latestVerdicts(reviews: readonly Review[]): Review[] {
  const latest = new Map<string, Review>();
  for (const review of [...reviews].sort((a, b) => a.submittedAt.localeCompare(b.submittedAt))) {
    if (decides(review)) latest.set(review.author?.login ?? "(deleted user)", review);
  }
  return [...latest.values()];
}

const short = (oid: string | undefined): string => (oid === undefined ? "an unknown commit" : oid.slice(0, 8));

/** Why the reviews stop a merge: a reviewer's latest verdict requests changes or leaves a high or medium finding open. */
export function reviewRefusals(reviews: readonly Review[]): string[] {
  return latestVerdicts(reviews).flatMap((review) => {
    const found = findingsOf(review.body) ?? { high: 0, medium: 0 };
    const changes = review.state === "CHANGES_REQUESTED";
    if (!changes && found.high + found.medium === 0) return [];
    const what = changes ? "requested changes" : "left open findings";
    return [
      `${review.author?.login ?? "a deleted user"} ${what} on ${short(review.commit?.oid)} at ${review.submittedAt} ` +
        `(high ${found.high}, medium ${found.medium}). Fix them and get a review of the new head, or dismiss the review on GitHub with the reason.`,
    ];
  });
}

export interface GateOptions {
  /** Head branches of the other PRs in the batch: a PR stacked on one of them may target it instead of dev. */
  readonly batchHeads: ReadonlySet<string>;
  /** PRs a person said may merge while still drafts. */
  readonly allowDraft: ReadonlySet<number>;
}

/** Every reason this PR must not merge; empty when it may. */
export function gate(pr: PullRequest, options: GateOptions): string[] {
  const reasons: string[] = [];
  if (pr.state !== "OPEN") reasons.push(`it is ${pr.state.toLowerCase()}, not open.`);
  if (pr.isCrossRepository) reasons.push("its branch lives in a fork, and the merge pushes the rebased head to the PR's own branch.");
  if (pr.isDraft && !options.allowDraft.has(pr.number)) reasons.push(`it is a draft; pass --allow-draft=${pr.number} if it should merge anyway.`);
  if (pr.baseRefName !== BASE && !options.batchHeads.has(pr.baseRefName)) {
    reasons.push(`it targets ${pr.baseRefName}, which is neither ${BASE} nor the branch of another PR in this batch.`);
  }
  return [...reasons, ...reviewRefusals(pr.reviews)];
}

const FAILED = new Set(["FAILURE", "ERROR", "CANCELLED", "TIMED_OUT", "ACTION_REQUIRED"]);

/** What a person should know that does not stop the merge: no GitHub review, and GitHub CI absent or red. */
export function gateNotes(pr: PullRequest): string[] {
  const notes = latestVerdicts(pr.reviews).length === 0 ? ["no review on GitHub; the PR body should name the independent review."] : [];
  const checks = pr.statusCheckRollup ?? [];
  if (checks.length === 0) return [...notes, "GitHub CI did not run; the local check stands in for it."];
  const failed = checks.filter((check) => FAILED.has(check.conclusion ?? check.state ?? ""));
  return failed.length === 0 ? notes : [...notes, `GitHub CI: ${failed.length} of ${checks.length} checks did not pass.`];
}

/** The batch in merge order: each PR after the PR whose branch it is stacked on, independent PRs in the order given. */
export function mergeOrder(prs: readonly PullRequest[]): PullRequest[] {
  const byHead = new Map(prs.map((pr) => [pr.headRefName, pr]));
  const ordered: PullRequest[] = [];
  const visit = (pr: PullRequest, path: readonly number[]): void => {
    if (ordered.includes(pr)) return;
    if (path.includes(pr.number)) throw new Error(`PRs ${[...path, pr.number].map((n) => `#${n}`).join(" -> ")} are stacked in a loop.`);
    const parent = byHead.get(pr.baseRefName);
    if (parent !== undefined) visit(parent, [...path, pr.number]);
    ordered.push(pr);
  };
  for (const pr of prs) visit(pr, []);
  return ordered;
}

/** The test files `node --test` lists under its failing tests (`test at <file>:<line>:<column>`). */
export function failingTestFiles(output: string): string[] {
  return [...new Set([...output.matchAll(/^test at (.+?\.test\.ts):\d+:\d+$/gm)].map((match) => match[1]!))].sort();
}
