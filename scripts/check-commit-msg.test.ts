import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { commitMessageProblems } from "./check-commit-msg.ts";

describe("the commit message shape", () => {
  it("passes a typed subject, with or without a scope, and the subjects git and a release write", () => {
    for (const subject of ["fix(core): stop a resend", "docs: say what runs", "feat(console)!: drop the old rail", 'Revert "fix(core): x"', "Merge pull request #1 from a/b", "fixup! fix(core): x", "Release v0.4.1"]) {
      assert.deepEqual(commitMessageProblems(`${subject}\n\nbody\n`), [], subject);
    }
  });

  it("refuses an untyped subject and an emoji anywhere, and ignores git's comment lines", () => {
    assert.equal(commitMessageProblems("Keep new Report tables in Markdown\n").length, 1);
    assert.equal(commitMessageProblems("wip(core): try\n").length, 1, "a type outside the list");
    assert.deepEqual(commitMessageProblems("fix(core): x\n\nbody \u{1F389}\n"), ["line 3 carries an emoji; write the word instead"]);
    assert.deepEqual(commitMessageProblems("# Please enter the commit message\nfix(core): x\n"), []);
  });
});
