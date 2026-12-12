import assert from "node:assert/strict";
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

  it("asks a feat, fix, perf or refactor commit for a Tested or Not-tested trailer", () => {
    assert.equal(commitMessageProblems(fix(""), ["packages/console/test/fold.test.ts"]).length, 1);
    assert.deepEqual(commitMessageProblems(fix("Tested: node --test packages/console/test/fold.test.ts (23 pass)"), ["packages/console/test/fold.test.ts"]), []);
    assert.deepEqual(commitMessageProblems("docs: trim\n"), [], "a docs commit needs none");
  });

  it("asks a fix to production code to stage its test, unless Not-tested says why", () => {
    const src = ["packages/console/src/state/rows.ts"];
    assert.deepEqual(commitMessageProblems(fix("Tested: by hand"), src), [
      "a fix to production code stages the test that pins it; if no test can hold it, say why in a `Not-tested:` trailer",
    ]);
    assert.deepEqual(commitMessageProblems(fix("Tested: fold.test.ts"), [...src, "packages/console/test/fold.test.ts"]), []);
    assert.deepEqual(commitMessageProblems(fix("Not-tested: a race only a live provider shows"), src), []);
    assert.deepEqual(commitMessageProblems(fix("Tested: prompt-files.test.ts"), ["packages/core/prompts/main.md"]), [], "wording is not production code");
  });
});
