import assert from "node:assert/strict";
import { test } from "node:test";
import { blockersOf, dangling, fromGitHub, type GitHubIssue, loadIssues, report, statusOf } from "./issues.ts";

const issue = (number: number, title: string, status: string, blocked?: string, extra = ""): GitHubIssue => {
  const closed = status === "resolved" || status === "wontfix";
  return {
    number,
    title,
    state: closed ? "CLOSED" : "OPEN",
    stateReason: status === "resolved" ? "COMPLETED" : status === "wontfix" ? "NOT_PLANNED" : "",
    labels: closed ? [{ name: "task" }] : [{ name: status }, { name: "task" }, { name: "area:a" }],
    body: `${blocked === undefined ? "" : `Blocked by: ${blocked}\r\n`}${extra}\r\n## What\r\n`,
  };
};

const tracker: GitHubIssue[] = [
  issue(1, "Done", "resolved"),
  issue(2, "Next", "needs-triage", "#1"),
  issue(3, "Dead", "wontfix"),
  issue(4, "Stuck", "ready-for-agent", "#3"),
  issue(5, "Lost", "needs-triage", "#99"),
  issue(6, "Later", "needs-triage", undefined, "Deferred: the person decided not yet.\n"),
];

test("blockers: every #N on the line is one, and prose and pre-migration references are ignored", () => {
  assert.deepEqual(blockersOf("#18"), ["#18"]);
  assert.deepEqual(blockersOf("#18, #19"), ["#18", "#19"]);
  assert.deepEqual(blockersOf("#18,#19 (paths), unless done together"), ["#18", "#19"]);
  assert.deepEqual(blockersOf("layout/02 (resolved before the move to GitHub; local record) (paths), docs ADR for Cron"), []);
  assert.deepEqual(blockersOf("devkade/pivot#7 and ##8 are not ours"), []);
  assert.deepEqual(blockersOf(undefined), []);
});

test("status: an open issue's triage label, wontfix for not planned or the label, resolved for any other close", () => {
  assert.equal(statusOf(issue(1, "x", "ready-for-human")), "ready-for-human");
  assert.equal(statusOf({ ...issue(1, "x", "needs-triage"), labels: [{ name: "bug" }] }), "none");
  assert.equal(statusOf(issue(1, "x", "wontfix")), "wontfix");
  assert.equal(statusOf({ ...issue(1, "x", "resolved"), labels: [{ name: "wontfix" }] }), "wontfix");
  assert.equal(statusOf({ ...issue(1, "x", "resolved"), stateReason: "" }), "resolved");
});

test("an issue is open until it is closed, and a wontfix or missing blocker can never clear", () => {
  const issues = fromGitHub([...tracker].reverse());
  assert.deepEqual(
    issues.map((entry) => entry.id),
    ["#1", "#2", "#3", "#4", "#5", "#6"],
    "sorted by number whatever order gh returns",
  );
  assert.deepEqual(
    report(issues, "frontier").filter((text) => text.startsWith("#")).map((text) => text.split(" ")[0]),
    ["#2"],
    "#2 is unblocked; #4 and #5 name blockers that cannot clear; #6 is deferred",
  );
  assert.deepEqual(
    dangling(issues).map(({ issue: stuck, blocker }) => `${stuck.id}->${blocker.ref}:${blocker.found ? blocker.status : "missing"}`),
    ["#4->#3:wontfix", "#5->#99:missing"],
  );
});

test("a closed issue keeps its blocker line as history: it is not reported as dangling", () => {
  const issues = fromGitHub([issue(1, "loader", "wontfix"), issue(2, "done", "resolved", "#1")]);
  assert.deepEqual(dangling(issues), []);
});

test("an open issue with the wontfix label is terminal: labelled but not yet closed, or its close failed", () => {
  const labelledOnly: GitHubIssue = { ...issue(1, "dropped", "ready-for-agent"), labels: [{ name: "ready-for-agent" }, { name: "wontfix" }] };
  assert.equal(statusOf(labelledOnly), "wontfix");
  const issues = fromGitHub([labelledOnly, issue(2, "waits on it", "needs-triage", "#1")]);
  assert.deepEqual(
    report(issues, "frontier").filter((text) => text.startsWith("#")).map((text) => text.split(" ")[0]),
    [],
    "#1 is not in the frontier, and #2 names a blocker that can never clear",
  );
  assert.deepEqual(
    dangling(issues).map(({ issue: stuck, blocker }) => `${stuck.id}->${blocker.ref}:${blocker.status}`),
    ["#2->#1:wontfix"],
  );
});

test("the report says which issues can start, which are blocked, and prints a dangling blocker as an error", () => {
  const issues = fromGitHub(tracker.slice(0, 4));
  const front = report(issues, "frontier");
  assert.deepEqual(front[0], "dangling blocker: #4 names #3, which is wontfix; it can never clear");
  assert.ok(front.some((text) => text.startsWith("#2 ")), "the unblocked issue is in the frontier");
  assert.ok(front.at(-1)?.includes("1 can start now"));
  assert.ok(report(issues, "blockers").some((text) => text.includes("blocked by #1 (resolved)")));
  assert.ok(report(issues, "status").at(-1)?.startsWith("4 issues: 2 open"), "#1 and #3 are closed");
});

test("the loader asks gh for closed issues too, so a closed blocker reads as cleared rather than missing", async () => {
  let asked: readonly string[] = [];
  const issues = await loadIssues(async (args) => {
    asked = args;
    return JSON.stringify(tracker.slice(0, 2));
  });
  assert.deepEqual(asked.slice(0, 4), ["issue", "list", "--state", "all"]);
  assert.ok(asked.includes("number,title,state,stateReason,labels,body"));
  assert.deepEqual(issues[1]?.blockedBy, [{ ref: "#1", found: true, status: "resolved" }]);
});
