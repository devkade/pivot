import assert from "node:assert/strict";
import { test } from "node:test";
import { builtinExecutorPrompt } from "../src/builtin-executor.ts";
import { MAIN_PROMPT } from "../src/messages.ts";

// The split rule is a decision the core prompt has to keep making, so it is asserted by what it says rather than only by
// the whole-file hash pin: a rewording has to keep these. The routing eval's `decomposition` scenes
// (packages/e2e/eval/routing/scenes.ts) are the scoring side of the same rule; this is the wording side.

test("REVIEW.md R-01 holds: the split sentence the rule extends is still there word for word", () => {
  assert.match(MAIN_PROMPT, /^- When one message asks for several separate pieces of work, call create_ticket once for each, with the same triggerRef and index 0, 1, 2 in turn\.$/m);
});

test("Main's core prompt states the independence test and the one-deliverable ceiling", () => {
  assert.match(MAIN_PROMPT, /a deliverable is one mergeable change and one pull request/);
  assert.match(MAIN_PROMPT, /independent only when neither needs the other's result and they share no file/);
  assert.match(MAIN_PROMPT, /Create independent pieces in one turn, each brief naming the files it expects to touch/);
});

test("Main's core prompt keeps a chain or a stack as one Ticket", () => {
  assert.match(MAIN_PROMPT, /A chain, or a stack of branches merged bottom-up, is one ticket, not several/);
});

test("a waiting dependent has the event that releases it, and a ready report is not it", () => {
  assert.match(MAIN_PROMPT, /a report that says ready does not end that wait because only a merge does/);
  // Without these the rule strands a dependent row forever: nothing in Pivot watches for a merge, and the person's
  // "merged" arrives in the prerequisite's thread, where deliver would reopen a finished Ticket.
  assert.match(MAIN_PROMPT, /tell the person the branch is ready and what it unblocks/);
  assert.match(MAIN_PROMPT, /open the dependent only once a person says the merge is done/);
  assert.match(MAIN_PROMPT, /A message saying it merged is not more work for the merged ticket, so do not deliver it there/);
});

test("Main's core prompt names the plan Ticket and its table, which is the practice a large request starts with", () => {
  assert.match(MAIN_PROMPT, /one ticket whose only deliverable is a plan/);
  assert.match(MAIN_PROMPT, /step, branch, scope \(files or areas\), depends on, and done when/);
  assert.match(MAIN_PROMPT, /dispatch from its report: independent rows at once, each dependent row held until its prerequisite merges/);
});

test("the split rule carries none of what the research says must not be in the prompt", () => {
  // A step count is not the predictor (deliverables and files are), "always split" would break the four-branch stack,
  // and a character budget on briefs measured at Spearman 0.18 against cost.
  assert.doesNotMatch(MAIN_PROMPT, /split anything over \d+ steps/);
  assert.doesNotMatch(MAIN_PROMPT, /always splits? (this|that) way/);
  assert.doesNotMatch(MAIN_PROMPT, /characters? in the brief|brief of \d+ characters/);
});

test("the plan table reaches an Executor too, without carrying Main's split rule into its prompt", () => {
  const executor = builtinExecutorPrompt();
  assert.match(executor, /step, branch, scope \(files or areas\), depends on, done when/);
  assert.ok(!executor.includes("a deliverable is one mergeable change"));
  assert.ok(!executor.includes("index 0, 1, 2 in turn"));
});
