import assert from "node:assert/strict";
import { test } from "node:test";
import { findingsOf, flowRows, formatFlow, type GitHubPr, type GitHubRun } from "./dev-flow.ts";

const pr = (over: Partial<GitHubPr>): GitHubPr => ({ number: 1, title: "feat: x", state: "MERGED", headRefName: "b1", createdAt: "2026-12-01T00:00:00Z", mergedAt: "2026-12-01T05:00:00Z", body: "", ...over });
const run = (over: Partial<GitHubRun>): GitHubRun => ({ headBranch: "b1", event: "pull_request", status: "completed", conclusion: "success", createdAt: "2026-12-01T00:01:00Z", updatedAt: "2026-12-01T00:20:00Z", attempt: 1, ...over });

test("review findings are read from the PR body's line, absent when it has none", () => {
  assert.deepEqual(findingsOf("…\nReview findings: high 0, medium 2, low 1 (independent review)\n"), { high: 0, medium: 2, low: 1 });
  assert.equal(findingsOf("no line"), undefined);
});

test("a PR's row: open time, CI time over its runs, reruns, failures and runs that never started", () => {
  const rows = flowRows(
    [pr({ body: "Review findings: high 1, medium 0, low 3" }), pr({ number: 2, headRefName: "b2", state: "OPEN", mergedAt: null })],
    [
      run({}),
      run({ createdAt: "2026-12-01T00:02:00Z", updatedAt: "2026-12-01T00:40:00Z", attempt: 2, conclusion: "failure" }),
      run({ headBranch: "b2", conclusion: "failure", createdAt: "2026-12-01T01:00:00Z", updatedAt: "2026-12-01T01:00:03Z" }),
      run({ event: "push" }),
    ],
  );
  assert.deepEqual(rows[0], { number: 1, title: "feat: x", state: "merged", openMs: 5 * 3_600_000, runs: 2, ciMs: 39 * 60_000, reruns: 1, failed: 1, fastFailed: 0, complete: true, findings: { high: 1, medium: 0, low: 3 } });
  assert.deepEqual([rows[1]?.state, rows[1]?.openMs, rows[1]?.fastFailed], ["open", undefined, 1]);
  const text = formatFlow(rows).join("\n");
  assert.match(text, /2 PRs, 1 merged; runs 3, reruns 1, failed 2, failed within 10 s 1/);
  assert.match(text, /review findings on 1 PRs: high 1, medium 0, low 3/);
});

test("a branch reused by a later PR gives each PR only the runs made while it was open", () => {
  const rows = flowRows(
    [pr({ number: 1 }), pr({ number: 2, createdAt: "2026-12-02T00:00:00Z", mergedAt: "2026-12-02T03:00:00Z" })],
    [run({}), run({ createdAt: "2026-12-02T00:05:00Z", updatedAt: "2026-12-02T00:30:00Z" }), run({ createdAt: "2026-11-30T00:00:00Z", updatedAt: "2026-11-30T00:10:00Z" })],
  );
  assert.deepEqual(rows.map((row) => row.runs), [1, 1], "the run before the first PR and the second PR's run are not the first PR's");
});

test("a PR older than the oldest fetched run is marked: its runs may be cut off by the limit", () => {
  const runs = [run({ createdAt: "2026-12-01T00:00:00Z" })];
  const rows = flowRows([pr({ createdAt: "2026-11-01T00:00:00Z" }), pr({ number: 2, headRefName: "b2" })], runs, { truncated: true });
  assert.deepEqual(rows.map((row) => row.complete), [false, true]);
  assert.deepEqual(flowRows([pr({ createdAt: "2026-11-01T00:00:00Z" })], runs).map((row) => row.complete), [true], "a list under its limit is whole");
  assert.match(formatFlow(rows).join("\n"), /#1\*/);
});
