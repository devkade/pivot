import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

// `verification/ticket-periods/sync-check.sh` names a commit in the skill and lists the covered files that changed since
// it. A rebase merge rewrites every SHA on the branch, so the named commit can vanish while its change is still on the
// base branch — and every branch pushed after such a merge recorded a SHA that then needs a follow-up fix (#356, #359,
// #362, #364). The script now finds the rewritten commit by its patch instead. These tests run it against small
// repositories built for the occasion, so the behaviour is checked without depending on this checkout's history.

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SCRIPT = join(ROOT, "verification/ticket-periods/sync-check.sh");

const GIT_ENV = {
  ...process.env,
  GIT_AUTHOR_NAME: "Sync Check",
  GIT_AUTHOR_EMAIL: "sync-check@example.invalid",
  GIT_COMMITTER_NAME: "Sync Check",
  GIT_COMMITTER_EMAIL: "sync-check@example.invalid",
  GIT_AUTHOR_DATE: "2026-12-07T00:00:00Z",
  GIT_COMMITTER_DATE: "2026-12-07T00:00:00Z",
};

function git(cwd: string, args: readonly string[]): string {
  return execFileSync("git", args, { cwd, env: GIT_ENV, encoding: "utf8" });
}

// A repository with the files the check reads: the skill it parses, and one covered file it diffs.
function repo(): string {
  const dir = mkdtempSync(join(tmpdir(), "sync-check-"));
  git(dir, ["init", "--quiet", "--initial-branch=main"]);
  mkdirSync(join(dir, ".agents/skills/verify-ticket-periods"), { recursive: true });
  mkdirSync(join(dir, "packages/core/src"), { recursive: true });
  mkdirSync(join(dir, "verification/ticket-periods"), { recursive: true });
  writeFileSync(join(dir, "packages/core/src/ticket-task.ts"), "export const one = 1;\n");
  writeFileSync(join(dir, "packages/core/src/recovery.ts"), "export const base = 0;\n");
  writeFileSync(join(dir, ".agents/skills/verify-ticket-periods/SKILL.md"), "## Sync record\n\nSync commit: `deadbeef`\n");
  // Only the covered-file half of the check runs here: the guards half anchors lines of real source, and this fixture is
  // about what happens to a recorded SHA. Same code, anchors dropped, so a failure is about the SHA and nothing else.
  const source = readFileSync(SCRIPT, "utf8");
  const withoutAnchors = source.replace(/^anchor .*$/gm, "");
  assert.ok(withoutAnchors.includes("Covered files changed since the sync commit"), "the covered-file half survived");
  writeFileSync(join(dir, "verification/ticket-periods/sync-check.sh"), withoutAnchors);
  chmodSync(join(dir, "verification/ticket-periods/sync-check.sh"), 0o755);
  git(dir, ["add", "-A"]);
  git(dir, ["commit", "--quiet", "-m", "the base"]);
  return dir;
}

function record(dir: string, sha: string): void {
  writeFileSync(join(dir, ".agents/skills/verify-ticket-periods/SKILL.md"), `## Sync record\n\nSync commit: \`${sha}\`\n`);
}

function check(dir: string): { readonly status: number; readonly output: string } {
  const run = spawnSync("bash", [join(dir, "verification/ticket-periods/sync-check.sh")], { cwd: dir, encoding: "utf8" });
  return { status: run.status ?? -1, output: `${run.stdout}${run.stderr}` };
}

function head(dir: string): string {
  return git(dir, ["rev-parse", "HEAD"]).trim();
}

// The same change committed twice under different parents, which is what a rebase merge does to a branch: the parents
// differ, so the SHAs do; the patch text is identical, so `git patch-id` is too.
function rewritten(dir: string): { readonly original: string; readonly rebased: string } {
  git(dir, ["checkout", "--quiet", "-b", "feature", "HEAD"]);
  writeFileSync(join(dir, "packages/core/src/ticket-task.ts"), "export const one = 1;\nexport const two = 2;\n");
  git(dir, ["commit", "--quiet", "-am", "a covered change"]);
  const original = head(dir);
  // A different parent, then the same patch on top of it. The old commit is left behind on `feature^`, so the branch that
  // carries the rewrite never has it in its history.
  git(dir, ["checkout", "--quiet", "-B", "rewritten", "feature~1"]);
  writeFileSync(join(dir, "packages/core/src/other.ts"), "export const other = 1;\n");
  git(dir, ["add", "-A"]);
  git(dir, ["commit", "--quiet", "-m", "an unrelated change"]);
  writeFileSync(join(dir, "packages/core/src/ticket-task.ts"), "export const one = 1;\nexport const two = 2;\n");
  git(dir, ["commit", "--quiet", "-am", "a covered change"]);
  const rebased = head(dir);
  assert.notEqual(original, rebased, "the two commits have different SHAs");
  const patchOf = (sha: string): string => execFileSync("git", ["diff", `${sha}^`, sha], { cwd: dir, env: GIT_ENV, encoding: "utf8" });
  assert.equal(patchOf(original), patchOf(rebased), "and the same patch text");
  return { original, rebased };
}

// A pair of commits carrying the same patch, whose bases differ in a covered file. A rebase merge can do this: the patch
// text is the one being merged, and everything it did not touch comes from whatever base it landed on.
function rewrittenOntoOtherCovered(dir: string): { readonly original: string; readonly rebased: string } {
  git(dir, ["checkout", "--quiet", "-b", "feature", "HEAD"]);
  writeFileSync(join(dir, "packages/core/src/ticket-task.ts"), "export const one = 1;\nexport const two = 2;\n");
  git(dir, ["commit", "--quiet", "-am", "a covered change"]);
  const original = head(dir);
  // The same patch, on a base whose other covered file differs — a conflict resolution that kept the other side.
  git(dir, ["checkout", "--quiet", "-B", "rewritten", "feature~1"]);
  writeFileSync(join(dir, "packages/core/src/recovery.ts"), "export const base = 1;\n");
  git(dir, ["add", "-A"]);
  git(dir, ["commit", "--quiet", "-m", "a different base"]);
  writeFileSync(join(dir, "packages/core/src/ticket-task.ts"), "export const one = 1;\nexport const two = 2;\n");
  git(dir, ["commit", "--quiet", "-am", "a covered change"]);
  const rebased = head(dir);
  const patchOf = (sha: string): string => execFileSync("git", ["diff", `${sha}^`, sha], { cwd: dir, env: GIT_ENV, encoding: "utf8" });
  assert.equal(patchOf(original), patchOf(rebased), "the two commits carry the same patch");
  const blob = (sha: string, file: string): string => git(dir, ["rev-parse", `${sha}:${file}`]).trim();
  assert.notEqual(blob(original, "packages/core/src/recovery.ts"), blob(rebased, "packages/core/src/recovery.ts"), "but not the same covered state");
  return { original, rebased };
}

test("a recorded commit that is still here reports the covered files changed since it, and exits 1 when one changed", () => {
  const dir = repo();
  try {
    const { rebased } = rewritten(dir);
    record(dir, rebased);
    // The checkout is at the recorded commit, so nothing came after it.
    assert.equal(check(dir).status, 0, "nothing changed after the recorded commit");

    writeFileSync(join(dir, "packages/core/src/ticket-task.ts"), "export const one = 1;\nexport const two = 2;\nexport const three = 3;\n");
    git(dir, ["commit", "--quiet", "-am", "a later covered change"]);
    const after = check(dir);
    assert.equal(after.status, 1, "a covered file changed after the recorded commit");
    assert.match(after.output, /CHANGED\s+packages\/core\/src\/ticket-task\.ts/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// The behaviour #356, #359, #362 and #364 were opened for: a branch merged after a rebase records a SHA the merge rewrote.
// A rebase leaves the old object reachable, which is what lets the check find the rewrite by its patch.
test("a recorded commit a rebase rewrote is found by its patch, so no follow-up fix is needed", () => {
  const dir = repo();
  try {
    const { original, rebased } = rewritten(dir);
    record(dir, original);
    // The old commit is still an object here (a rebase keeps it reachable) but is not on the branch, which is exactly the
    // state a branch is in after its merge was rebased.
    const ancestor = spawnSync("git", ["merge-base", "--is-ancestor", original, "HEAD"], { cwd: dir, env: GIT_ENV });
    assert.equal(ancestor.status, 1, "the old commit is not on the branch");
    const resolved = check(dir);
    assert.equal(resolved.status, 0, `the rewritten commit is found by its patch:\n${resolved.output}`);
    assert.match(resolved.output, /REWRITTEN\s/, `the output says the SHA was rewritten\n${resolved.output}`);
    assert.ok(resolved.output.includes(`using ${rebased}`), "naming the commit that carries the patch");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// The medium finding on the first push: an equal patch is one commit's change, not an equal baseline. Accepting it would
// measure drift from a covered state the model was never synced to.
test("a rewritten commit whose covered state differs is refused, not accepted by patch alone", () => {
  const dir = repo();
  try {
    const { original } = rewrittenOntoOtherCovered(dir);
    record(dir, original);
    const resolved = check(dir);
    assert.equal(resolved.status, 1, `a different covered baseline is not a valid stand-in:\n${resolved.output}`);
    assert.match(resolved.output, /UNRESOLVED/, "it says the commit cannot be resolved rather than using it");
    assert.doesNotMatch(resolved.output, /REWRITTEN/, "and does not claim it found the rewrite");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a recorded commit nobody here carries stays unresolved, and the check says which line to fix", () => {
  const dir = repo();
  try {
    record(dir, "deadbeef");
    const result = check(dir);
    assert.equal(result.status, 1, "an unknown SHA is still an error");
    assert.match(result.output, /UNRESOLVED/);
    assert.match(result.output, /Set the Sync commit line/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
