import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";
import { commitMessageProblems } from "./check-commit-msg.ts";

describe("the commit message shape", () => {
  it("passes a typed subject, with or without a scope, and the subjects git and a release write", () => {
    for (const subject of ["docs(ci): say what runs", "test: pin the fold", "chore!: drop the old rail", 'Revert "fix(core): x"', "Merge pull request #1 from a/b", "fixup! fix(core): x", "Release v0.4.1"]) {
      assert.deepEqual(commitMessageProblems(`${subject}\n\nbody\n`), [], subject);
    }
  });

  it("refuses an untyped subject and an emoji anywhere, and ignores git's comment lines", () => {
    assert.equal(commitMessageProblems("Keep new Report tables in Markdown\n").length, 1);
    assert.equal(commitMessageProblems("wip(core): try\n").length, 1, "a type outside the list");
    assert.deepEqual(commitMessageProblems("docs(core): x\n\nbody \u{1F389}\n"), ["line 3 carries an emoji; write the word instead"]);
    assert.deepEqual(commitMessageProblems("# Please enter the commit message\ndocs(core): x\n"), []);
  });
});

describe("what a change says verified it", () => {
  const fix = (trailers: string) => `fix(console): drop a repeated read before it splits a run\n\nWhy.\n\n${trailers}\n`;
  /** The paths a commit changed, as a commit that keeps every one of them. */
  const kept = (...paths: readonly string[]) => paths.map((path) => ({ path }));

  it("asks a feat, fix, perf or refactor commit for a Tested or Not-tested trailer", () => {
    assert.equal(commitMessageProblems(fix(""), kept("packages/console/test/fold.test.ts")).length, 1);
    assert.deepEqual(commitMessageProblems(fix("Tested: node --test packages/console/test/fold.test.ts (23 pass)"), kept("packages/console/test/fold.test.ts")), []);
    assert.deepEqual(commitMessageProblems("docs: trim\n"), [], "a docs commit needs none");
  });

  it("asks a fix to production code to stage its test, unless Not-tested says why", () => {
    const src = kept("packages/console/src/state/rows.ts");
    assert.deepEqual(commitMessageProblems(fix("Tested: by hand"), src), [
      "a fix to production code stages the test that pins it; if no test can hold it, say why in a `Not-tested:` trailer",
    ]);
    assert.deepEqual(commitMessageProblems(fix("Tested: fold.test.ts"), [...src, ...kept("packages/console/test/fold.test.ts")]), []);
    assert.deepEqual(commitMessageProblems(fix("Not-tested: a race only a live provider shows"), src), []);
    assert.deepEqual(commitMessageProblems(fix("Tested: prompt-files.test.ts"), kept("packages/core/prompts/main.md")), [], "wording is not production code");
  });

  it("counts a deleted production file as a production change, and a deleted test as no test", () => {
    const removal = [{ path: "packages/console/src/state/rows.ts", deleted: true }];
    const pinned = ["a fix to production code stages the test that pins it; if no test can hold it, say why in a `Not-tested:` trailer"];
    assert.deepEqual(commitMessageProblems(fix("Tested: by hand"), removal), pinned, "a fix that only deletes production code is a production fix");
    assert.deepEqual(commitMessageProblems(fix("Tested: by hand"), [...removal, { path: "packages/console/test/fold.test.ts", deleted: true }]), pinned, "a deleted test does not pin it");
    assert.deepEqual(commitMessageProblems(fix("Tested: fold.test.ts"), [...removal, { path: "packages/console/test/fold.test.ts" }]), []);
    assert.deepEqual(commitMessageProblems(fix("Not-tested: the removal leaves nothing to run"), removal), []);
    assert.deepEqual(commitMessageProblems(fix("Tested: by hand"), [{ path: "packages/console/test/fold.test.ts", deleted: true }]), [], "deleting only a test changes no production code");
  });

  it("requires nonempty values in the final trailer block", () => {
    for (const trailer of ["Tested:\nNot-tested:", "Tested:\nSome prose", "Tested: pass\n\nMore prose."]) {
      assert.ok(commitMessageProblems(fix(trailer)).length > 0, trailer);
    }
    assert.deepEqual(commitMessageProblems(fix("Tested: pass\nConfidence: high")), []);
  });
});

describe("commit validation through Git", () => {
  const source = dirname(fileURLToPath(import.meta.url));
  function repository(run: (root: string, git: (...args: string[]) => string) => void) {
    const root = mkdtempSync(join(tmpdir(), "pivot-commit-rule-"));
    const git = (...args: string[]) => execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["pipe", "pipe", "pipe"] });
    try {
      git("init", "-q");
      git("config", "user.name", "Test");
      git("config", "user.email", "test@example.com");
      git("config", "commit.gpgsign", "false");
      git("config", "core.hooksPath", join(root, ".githooks"));
      mkdirSync(join(root, "packages/x/src"), { recursive: true });
      mkdirSync(join(root, "packages/x/test"), { recursive: true });
      writeFileSync(join(root, "packages/x/src/a.ts"), "original\n");
      writeFileSync(join(root, "packages/x/test/a.test.ts"), "original test\n");
      git("add", ".");
      git("commit", "-qm", "chore: initial");
      mkdirSync(join(root, "scripts/checks"), { recursive: true });
      mkdirSync(join(root, ".githooks"));
      copyFileSync(join(source, "check-commit-msg.ts"), join(root, "scripts/checks/check-commit-msg.ts"));
      // The hook lives at the repository root; this test sits one directory deeper than `scripts/`.
      copyFileSync(join(source, "../../.githooks/commit-msg"), join(root, ".githooks/commit-msg"));
      chmodSync(join(root, ".githooks/commit-msg"), 0o755);
      run(root, git);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }

  it("does not count a deleted test as a regression test", () => {
    repository((root, git) => {
      writeFileSync(join(root, "packages/x/src/a.ts"), "fixed\n");
      git("rm", "packages/x/test/a.test.ts");
      git("add", "packages/x/src/a.ts");
      const result = spawnSync("git", ["commit", "-qm", "fix: repair\n\nTested: test passed"], { cwd: root, encoding: "utf8" });
      assert.equal(result.status, 1, result.stderr);
      assert.match(result.stderr, /stages the test/);
    });
  });

  it("fails a fix that only deletes production code, by hook and by SHA", () => {
    repository((root, git) => {
      git("rm", "-q", "packages/x/src/a.ts");
      const message = "fix: drop the dead path\n\nTested: test passed";
      const hooked = spawnSync("git", ["commit", "-qm", message], { cwd: root, encoding: "utf8" });
      assert.equal(hooked.status, 1, hooked.stderr);
      assert.match(hooked.stderr, /stages the test/);
      git("-c", "core.hooksPath=/dev/null", "commit", "-qm", message);
      const bySha = spawnSync(process.execPath, [join(source, "check-commit-msg.ts"), "--commit", git("rev-parse", "HEAD").trim()], { cwd: root, encoding: "utf8" });
      assert.equal(bySha.status, 1, "CI reads the same parser");
      assert.match(bySha.stderr, /stages the test/);
      git("reset", "-q", "--hard", "HEAD~1");
      git("rm", "-q", "packages/x/src/a.ts");
      writeFileSync(join(root, "packages/x/test/a.test.ts"), "regression\n");
      git("add", "packages/x/test/a.test.ts");
      const pinned = spawnSync("git", ["commit", "-qm", message], { cwd: root, encoding: "utf8" });
      assert.equal(pinned.status, 0, "the removal's own test passes it");
    });
  });

  it("amends a fix whose test is already in HEAD", () => {
    repository((root, git) => {
      writeFileSync(join(root, "packages/x/src/a.ts"), "fixed\n");
      writeFileSync(join(root, "packages/x/test/a.test.ts"), "regression\n");
      git("add", "packages");
      git("commit", "-qm", "fix: repair\n\nTested: test passed");
      writeFileSync(join(root, "packages/x/src/a.ts"), "fixed completely\n");
      git("add", "packages");
      const result = spawnSync("git", ["commit", "--amend", "--no-edit", "-q"], { cwd: root, encoding: "utf8" });
      assert.equal(result.status, 0, result.stderr);
      writeFileSync(join(root, "packages/x/src/a.ts"), "another fix\n");
      git("add", "packages");
      const next = spawnSync("git", ["commit", "-qm", "fix: another repair\n\nTested: test passed"], { cwd: root, encoding: "utf8" });
      assert.equal(next.status, 1, "an ordinary commit cannot borrow HEAD's test");
    });
  });

  it("counts renamed tests and handles an amended root commit", () => {
    repository((root, git) => {
      git("mv", "packages/x/test/a.test.ts", "packages/x/test/renamed.test.ts");
      writeFileSync(join(root, "packages/x/src/a.ts"), "fixed\n");
      git("add", "packages");
      git("commit", "--amend", "-qm", "fix: root repair\n\nTested: test passed");
      const result = spawnSync(process.execPath, [join(source, "check-commit-msg.ts"), "--commit", git("rev-parse", "HEAD").trim()], { cwd: root, encoding: "utf8" });
      assert.equal(result.status, 0, result.stderr);
    });
  });

  it("checks committed messages and changes by SHA, skipping merges", () => {
    repository((root, git) => {
      const check = () => spawnSync(process.execPath, [join(source, "check-commit-msg.ts"), "--commit", git("rev-parse", "HEAD").trim()], { cwd: root, encoding: "utf8" });
      assert.equal(check().status, 0);
      writeFileSync(join(root, "packages/x/src/a.ts"), "fixed\n");
      git("add", "packages");
      git("-c", "core.hooksPath=/dev/null", "commit", "-qm", "fix: repair\n\nTested: test passed");
      assert.match(check().stderr, /stages the test/);
      git("checkout", "-qb", "side", "HEAD^");
      git("-c", "core.hooksPath=/dev/null", "commit", "--allow-empty", "-qm", "chore: side");
      git("-c", "core.hooksPath=/dev/null", "merge", "--no-ff", "-m", "arbitrary merge subject", "@{-1}");
      assert.equal(check().status, 0);
    });
  });
});
