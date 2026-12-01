import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { DELEGATION_B1_TEXT, DELEGATION_TEXT, REVIEWER_B1_TEXT, REVIEWER_TEXT } from "../src/index.ts";

const sha = (text: string): string => createHash("sha256").update(text).digest("hex");

test("the delegation prompt is exactly the pinned wording", () => {
  assert.equal(sha(DELEGATION_TEXT), "de68541ad396ed43ea2fc39a4ba3118fb9535b3cf96ab2cd4b102ec7f68a2863");
});

test("the reviewer prompt is exactly the pinned wording", () => {
  assert.equal(sha(REVIEWER_TEXT), "b8b609f18e13d925ac687ea5a60d058d1b6c11563311b751e5dea4c7988579b5");
});

test("the delegation prompt states all four conditions, and the cost test", () => {
  for (const phrase of ["limited enough to state in one assignment", "independent of what you are still holding", "checked by a command", "costs less than doing it here"]) {
    assert.ok(DELEGATION_TEXT.includes(phrase), `missing: ${phrase}`);
  }
});

test("the delegation prompt names the tool the gate wants and the rebuttal channel", () => {
  assert.match(DELEGATION_TEXT, /call `review`/);
  assert.ok(DELEGATION_TEXT.includes("`rebuttals`"));
  });

test("the delegation prompt keeps the files as they are after a pass, sends notes to the report, and fixes only a failed review's defects", () => {
  const flat = DELEGATION_TEXT.replace(/\s+/g, " ");
  assert.ok(flat.includes("After a pass, do not change the files for a note"));
  assert.ok(flat.includes("write each one into your report for the person"));
  assert.ok(flat.includes("Any change after a pass needs another review"));
  assert.ok(flat.includes("Fix files only for a defect of a failed review"));
});

test("the delegation prompt tells the session the reviews are limited and what to report when they are used up", () => {
  const flat = DELEGATION_TEXT.replace(/\s+/g, " ");
  assert.ok(flat.includes("A Ticket gets a fixed number of reviews, passed or failed"));
  assert.ok(flat.includes("When the reviews are used up and the latest did not pass on the files as they are, report blocked"));
});

test("the reviewer prompt checks coverage, blocks only on a witnessed defect, runs checks in place without a copy, and removes its own tests", () => {
  assert.ok(REVIEWER_TEXT.includes("Coverage."));
  assert.ok(REVIEWER_TEXT.includes("only with a witness"));
  assert.ok(REVIEWER_TEXT.includes("it does not block"));
  assert.ok(REVIEWER_TEXT.includes("git diff"));
  assert.ok(REVIEWER_TEXT.includes("narrow test"));
  assert.ok(REVIEWER_TEXT.includes("Skip a check that plainly does not apply"));
  assert.ok(REVIEWER_TEXT.includes("you do not fix"));
  assert.ok(REVIEWER_TEXT.includes("do not copy it"));
  assert.ok(REVIEWER_TEXT.includes("delete it when you are done"));
  assert.ok(!REVIEWER_TEXT.includes("Copy the work"));
});

test("the reviewer prompt judges the work and not the process, and names a process instruction once as not judged", () => {
  assert.ok(REVIEWER_TEXT.includes("Judge the work, not how it was made"));
  assert.ok(REVIEWER_TEXT.includes("not judged"));
  assert.ok(REVIEWER_TEXT.includes("reporting happens\nafter your review"));
});

test("the reviewer prompt blocks only on input the request covers or a person would meet, and keeps the rest as notes", () => {
  assert.ok(REVIEWER_TEXT.includes("a node's scenario covers"));
  assert.ok(REVIEWER_TEXT.includes("plausibly meet"));
  assert.ok(REVIEWER_TEXT.includes("input nobody asked about"));
});

test("the reviewer prompt asks for every open defect to be accounted for and for the earlier criteria to be reused", () => {
  assert.ok(REVIEWER_TEXT.includes("Account for every one"));
  assert.match(REVIEWER_TEXT, /do not write a new\s+list/);
});

test("the bundle 1 prompts are the pinned core text with the arm's rules appended, never replacing it", () => {
  assert.ok(REVIEWER_B1_TEXT.startsWith(REVIEWER_TEXT) && DELEGATION_B1_TEXT.startsWith(DELEGATION_TEXT));
  assert.equal(sha(REVIEWER_B1_TEXT), "43cc725e473201ece9cc51bf78bef16b6c00143701c0f51e34a74b7c67d2f7d7");
  assert.equal(sha(DELEGATION_B1_TEXT), "da2540bab6345a0dd5043ab0e448a503a11837a247cfb2557aecbf998871a285");
});

test("the bundle 1 reviewer prompt: pass only with every criterion met, the person's words win, no earlier sentences, a note never blocks", () => {
  const flat = REVIEWER_B1_TEXT.replace(/\s+/g, " ");
  assert.ok(flat.includes("Pass only when every criterion is met and no witnessed defect stands"));
  assert.ok(flat.includes("A missed or unproven criterion means `fail`"));
  assert.ok(flat.includes("It is not a defect and takes no defect id"));
  assert.ok(flat.includes("they win over the brief where it leaves out, narrows or changes a requirement they state"));
  assert.ok(flat.includes("write them from those words, not from the brief's wording"));
  assert.ok(flat.includes("You do not get the earlier reviewer's wording or the worker's argument"));
  assert.ok(flat.includes("give it `kind: note`") && flat.includes("it never blocks, even with a command and its output"));
});

test("the bundle 1 delegation rules say what a rebuttal carries and what a spent count asks for", () => {
  const flat = DELEGATION_B1_TEXT.replace(/\s+/g, " ");
  assert.ok(flat.includes("as `command` and `output`: the next reviewer gets those, not your argument"));
  assert.ok(flat.includes("a fixed number of failing reviews, and the last one ends the review; a pass, and a review that ends without a verdict, are not counted"));
  assert.ok(flat.includes("naming the defects and unmet criteria that remain"));
});
