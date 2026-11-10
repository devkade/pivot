import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { blockersOf, dangling, frontier, loadIssues, report, resolveBlockers, type Issue } from "./issues.ts";

const temp = await mkdtemp(join(tmpdir(), "pivot-issues-"));
after(() => rm(temp, { recursive: true, force: true }));

let counter = 0;
async function scratch(files: Record<string, string>): Promise<string> {
  const root = join(temp, `root-${counter++}`);
  for (const [path, content] of Object.entries(files)) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), content);
  }
  return root;
}

const issue = (title: string, status: string, blocked?: string, extra = ""): string =>
  `# ${title}\n\nStatus: ${status}\nType: task\n${blocked === undefined ? "" : `Blocked by: ${blocked}\n`}${extra}\n## What\n`;

test("blockers: a bare number means the same feature, a qualified ref stands as written, and prose is ignored", () => {
  assert.deepEqual(blockersOf("01", "layout"), ["layout/01"]);
  assert.deepEqual(blockersOf("01, 02", "cli"), ["cli/01", "cli/02"]);
  assert.deepEqual(blockersOf("layout/02 (`agent/.agents/skills/`)", "builtin-executor"), ["layout/02"]);
  assert.deepEqual(blockersOf("04 (config block), unless done together", "builtin-executor"), ["builtin-executor/04"]);
  assert.deepEqual(blockersOf("layout/02 (paths), docs ADR for Cron (see below)", "cron"), ["layout/02"]);
  assert.deepEqual(blockersOf("none; ships in the same change as layout/02", "personality"), ["layout/02"]);
  assert.deepEqual(blockersOf(undefined, "x"), []);
});

test("an issue is open until it is resolved or wontfix, and a wontfix or missing blocker can never clear", async () => {
  const root = await scratch({
    ".scratch/a/issues/01-done.md": issue("Done", "resolved"),
    ".scratch/a/issues/02-next.md": issue("Next", "needs-triage", "01"),
    ".scratch/b/issues/01-dead.md": issue("Dead", "wontfix"),
    ".scratch/b/issues/02-stuck.md": issue("Stuck", "needs-triage", "b/01"),
    ".scratch/c/issues/01-lost.md": issue("Lost", "needs-triage", "c/09"),
    ".scratch/d/issues/01-later.md": issue("Later", "needs-triage", undefined, "Deferred: the operator decided not yet.\n"),
    ".scratch/d/spec.md": "# Spec\nStatus: needs-triage\n",
  });
  const issues = await loadIssues(root);
  assert.deepEqual(
    issues.map((entry) => entry.id),
    ["a/01", "a/02", "b/01", "b/02", "c/01", "d/01"],
    "the spec file is not an issue",
  );
  assert.deepEqual(
    frontier(issues).map((entry) => entry.id),
    ["a/02"],
    "a/02 is unblocked; b/02 and c/01 name blockers that cannot clear; d/01 is deferred",
  );
  assert.deepEqual(
    dangling(issues).map(({ issue: stuck, blocker }) => `${stuck.id}->${blocker.ref}:${blocker.found ? blocker.status : "missing"}`),
    ["b/02->b/01:wontfix", "c/01->c/09:missing"],
  );
});

test("a closed issue keeps its blocker line as history: it is not reported as dangling", () => {
  const raw = [
    { id: "x/01", feature: "x", number: 1, file: "x/01.md", title: "loader", status: "wontfix" },
    { id: "x/02", feature: "x", number: 2, file: "x/02.md", title: "done", status: "resolved", blockedBy: ["x/01"] },
  ];
  const issues: Issue[] = resolveBlockers(raw);
  assert.deepEqual(dangling(issues), []);
});

test("the report says which issues can start, which are blocked, and prints a dangling blocker as an error", async () => {
  const root = await scratch({
    ".scratch/a/issues/01-done.md": issue("Done", "resolved"),
    ".scratch/a/issues/02-next.md": issue("Next", "needs-triage", "01"),
    ".scratch/b/issues/01-dead.md": issue("Dead", "wontfix"),
    ".scratch/b/issues/02-stuck.md": issue("Stuck", "needs-triage", "b/01"),
  });
  const issues = await loadIssues(root);
  const front = report(issues, "frontier");
  assert.deepEqual(front[0], "dangling blocker: b/02 names b/01, which is wontfix; it can never clear");
  assert.ok(front.some((text) => text.startsWith("a/02")), "the unblocked issue is in the frontier");
  assert.ok(front.at(-1)?.includes("1 can start now"));
  assert.ok(report(issues, "blockers").some((text) => text.includes("blocked by a/01 (resolved)")));
  assert.ok(report(issues, "status").at(-1)?.startsWith("4 issues: 2 open"), "a/01 and b/01 are closed");
});

test("this repository's tracker has no dangling blocker today, and its frontier is not empty", async () => {
  const issues = await loadIssues();
  assert.ok(issues.length >= 20, `read ${issues.length} issues; a broken walk would pass silently`);
  assert.deepEqual(dangling(issues), [], "fix the tracker line, or the entry it names");
  assert.ok(frontier(issues).length > 0, "an empty frontier on this repo means the parser broke");
});
