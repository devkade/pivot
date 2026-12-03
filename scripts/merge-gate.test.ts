import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { failingTestFiles, findingsOf, gate, gateNotes, mergeOrder, type PullRequest, type Review, reviewRefusals } from "./merge-gate.ts";

// The twelve PRs merged on 2026-12-03, recorded with `gh pr view --json` after they merged. #293 merged with its review
// requesting changes; the others were approved or had no GitHub review.
const recorded = JSON.parse(readFileSync(new URL("./merge-gate.fixture.json", import.meta.url), "utf8")) as (PullRequest & { mergedAt: string })[];

const asMerged = (pr: PullRequest & { mergedAt: string }): readonly Review[] => pr.reviews.filter((review) => review.submittedAt < pr.mergedAt);

test("replayed on the recorded merges, the gate refuses #293 alone and names the review that requested changes", () => {
  const refused = recorded.filter((pr) => reviewRefusals(asMerged(pr)).length > 0).map((pr) => pr.number);
  assert.deepEqual(refused, [293]);
  const [reason] = reviewRefusals(asMerged(recorded.find((pr) => pr.number === 293)!));
  assert.match(reason!, /^ragna-dots requested changes on c64e69f1 at 2026-12-03T13:17:27Z \(high 0, medium 1\)/);
});

test("replayed on the recorded merges, every approved PR passes and an unreviewed one is noted, not refused", () => {
  const approved = recorded.filter((pr) => asMerged(pr).some((review) => review.state === "APPROVED")).map((pr) => pr.number);
  assert.deepEqual(approved, [274, 275, 283, 286, 287, 288, 289, 292]);
  const open = (pr: PullRequest): PullRequest => ({ ...pr, state: "OPEN", baseRefName: "dev" });
  const options = { batchHeads: new Set<string>(), allowDraft: new Set<number>() };
  for (const number of approved) assert.deepEqual(gate(open(recorded.find((pr) => pr.number === number)!), options), [], `#${number}`);
  const unreviewed = open(recorded.find((pr) => pr.number === 276)!);
  assert.deepEqual(gate(unreviewed, options), []);
  assert.deepEqual(gateNotes(unreviewed), [
    "no review on GitHub; the PR body should name the independent review.",
    "GitHub CI did not run; the local check stands in for it.",
  ]);
});

const review = (state: string, submittedAt: string, body = "", login = "reviewer"): Review => ({
  author: { login },
  state,
  submittedAt,
  commit: { oid: "0123456789abcdef" },
  body,
});

test("a later approval or a clean verdict clears a request for changes, a plain comment does not", () => {
  const changes = review("CHANGES_REQUESTED", "2026-01-01T01:00:00Z", "**Verdict: request changes** (high 0, medium 1, low 0)");
  assert.equal(reviewRefusals([changes, review("COMMENTED", "2026-01-01T02:00:00Z", "Looking again tomorrow.")]).length, 1);
  assert.deepEqual(reviewRefusals([changes, review("APPROVED", "2026-01-01T02:00:00Z")]), []);
  assert.deepEqual(reviewRefusals([changes, review("COMMENTED", "2026-01-01T02:00:00Z", "**Verdict: approve** (high 0, medium 0, low 2)")]), []);
  assert.deepEqual(reviewRefusals([review("DISMISSED", "2026-01-01T01:00:00Z", "(high 1, medium 0, low 0)")]), []);
});

test("an approval or comment that still lists a high or medium finding refuses, each reviewer judged on their latest", () => {
  const approvedWithMedium = review("APPROVED", "2026-01-01T03:00:00Z", "1. **medium** `a.ts:1`: x\n2. **low** `b.ts:2`: y");
  assert.deepEqual(findingsOf(approvedWithMedium.body), { high: 0, medium: 1 });
  assert.match(reviewRefusals([approvedWithMedium])[0]!, /^reviewer left open findings on 01234567 .*\(high 0, medium 1\)/);
  assert.deepEqual(findingsOf("1. **high — scripts/merge.ts:170:** x\n2. medium: y\n3. High-level summary"), { high: 1, medium: 1 });
  assert.deepEqual(findingsOf("Findings below.\n\nReview findings: high 0, medium 2, low 1"), { high: 0, medium: 2 });
  assert.equal(findingsOf("Looks fine; the high-level shape holds."), undefined);
  const other = review("CHANGES_REQUESTED", "2026-01-01T01:00:00Z", "", "second");
  assert.equal(reviewRefusals([other, review("APPROVED", "2026-01-01T04:00:00Z")]).length, 1);
});

const pr = (number: number, base: string, head: string, extra: Partial<PullRequest> = {}): PullRequest => ({
  number,
  title: `PR ${number}`,
  state: "OPEN",
  isDraft: false,
  isCrossRepository: false,
  baseRefName: base,
  headRefName: head,
  headRefOid: `${number}`.padEnd(40, "0"),
  reviews: [review("APPROVED", "2026-01-01T00:00:00Z")],
  ...extra,
});

test("a draft, a closed PR, a fork and a base outside the batch each refuse with their reason", () => {
  const options = { batchHeads: new Set(["feat/a"]), allowDraft: new Set([2]) };
  assert.deepEqual(gate(pr(1, "dev", "x", { isDraft: true }), options), ["it is a draft; pass --allow-draft=1 if it should merge anyway."]);
  assert.deepEqual(gate(pr(2, "dev", "x", { isDraft: true }), options), []);
  assert.deepEqual(gate(pr(3, "feat/a", "x"), options), []);
  assert.deepEqual(gate(pr(4, "main", "x", { state: "MERGED", isCrossRepository: true }), options), [
    "it is merged, not open.",
    "its branch lives in a fork, and the merge pushes the rebased head to the PR's own branch.",
    "it targets main, which is neither dev nor the branch of another PR in this batch.",
  ]);
});

test("a stacked PR merges after the PR it is stacked on, and independent PRs keep the order given", () => {
  const order = mergeOrder([pr(12, "feat/b", "feat/c"), pr(9, "dev", "feat/z"), pr(11, "feat/a", "feat/b"), pr(10, "dev", "feat/a")]);
  assert.deepEqual(
    order.map((item) => item.number),
    [10, 11, 12, 9],
  );
  assert.throws(() => mergeOrder([pr(1, "b", "a"), pr(2, "a", "b")]), /#1 -> #2 -> #1 are stacked in a loop/);
});

test("the failing test files are read from node --test's summary", () => {
  const output = "✖ failing tests:\n\ntest at packages/core/test/a.test.ts:12:3\n✖ x (3ms)\ntest at scripts/b.test.ts:1:1\ntest at packages/core/test/a.test.ts:40:3\n";
  assert.deepEqual(failingTestFiles(output), ["packages/core/test/a.test.ts", "scripts/b.test.ts"]);
});
