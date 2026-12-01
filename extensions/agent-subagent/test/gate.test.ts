import assert from "node:assert/strict";
import { test } from "node:test";
import { refusalText } from "../src/gate.ts";
import { budgetRefusal, budgetRefusalB1, parseReviewHead, reviewHistory } from "../src/review.ts";
import { reviewText } from "../src/review-text.ts";
import { parseVerdict, VERDICT_PREFIX } from "../src/verdict.ts";

const D1 = "a".repeat(64);
const D2 = "b".repeat(64);
const review = (verdict: "pass" | "fail", digest = D1) => ({ toolName: "review", isError: false, text: reviewText({ verdict, findings: [] }, digest) });

test("a review result round-trips through its first line, and nothing else parses as one", () => {
  assert.deepEqual(parseReviewHead(reviewText({ verdict: "pass", findings: [] }, D1)), { verdict: "pass", digest: D1 });
  assert.equal(parseReviewHead(`review pass ${D1} trailing`), undefined);
  assert.equal(parseReviewHead("review pass short"), undefined);
});

test("only successful results of the review tool count; the latest decides and every review, pass or fail, is counted", () => {
  const history = reviewHistory([
    review("fail"),
    { toolName: "bash", isError: false, text: `review pass ${D1}` },
    { toolName: "review", isError: true, text: `review pass ${D1}` },
    review("pass"),
    review("fail"),
  ]);
  assert.deepEqual(history, { latest: { verdict: "fail", digest: D1 }, reviews: 3 });
});

test("only ready is gated: progress, blocked, failed and dropped never wait on a review", () => {
  const none = reviewHistory([]);
  for (const state of ["progress", "idle", "blocked", "failed", "dropped"]) assert.equal(refusalText(state, none, undefined, 3), undefined, state);
  assert.match(String(refusalText("ready", none, undefined, 3)), /no independent review/);
});

test("ready needs the latest review passed on exactly the files there are now, and says how many reviews are left", () => {
  const passed = reviewHistory([review("fail"), review("pass")]);
  assert.equal(refusalText("ready", passed, D1, 3), undefined);
  assert.match(String(refusalText("ready", passed, D2, 3)), /files changed after the review passed\. .* 1 review left for this Ticket\.$/);
  assert.match(String(refusalText("ready", reviewHistory([review("fail")]), undefined, 3)), /latest review failed\. .* 2 reviews left/);
});

test("a clean pass lets ready through even when it was the last review the budget allowed", () => {
  assert.equal(refusalText("ready", reviewHistory([review("fail"), review("fail"), review("pass")]), D1, 3), undefined);
});

test("with the budget spent, a failed or edited latest review turns ready into a blocked Report", () => {
  const failed = reviewHistory([review("pass"), review("fail"), review("fail")]);
  assert.match(String(refusalText("ready", failed, undefined, 3)), /used all 3 reviews, which is the limit, and the latest failed\. Report blocked instead/);
  const edited = reviewHistory([review("fail"), review("fail"), review("pass")]);
  assert.match(String(refusalText("ready", edited, D2, 3)), /used all 3 reviews, .* the latest passed, but files changed after it\. Report blocked instead/);
  assert.match(String(refusalText("ready", reviewHistory([review("fail"), review("fail")]), undefined, 2)), /used all 2 reviews/);
});

test("the review tool's own refusal starts at the budget and not before", () => {
  assert.equal(budgetRefusal(2, 3), undefined);
  assert.match(String(budgetRefusal(3, 3)), /^review refused: this Ticket has had 3 reviews, which is the limit \(3\)\. Report now: ready if .*otherwise blocked/);
});

test("a verdict reads back only from its own prefix and shape", () => {
  assert.deepEqual(parseVerdict(`${VERDICT_PREFIX}{"verdict":"pass","findings":[]}`), { verdict: "pass", findings: [] });
  assert.equal(parseVerdict(`${VERDICT_PREFIX}{"verdict":"maybe"}`), undefined);
  assert.equal(parseVerdict("pass"), undefined);
});

test("a rebuttal run between two failed reviews is not a review: two reviews count toward the budget", () => {
  const history = reviewHistory([review("fail", D1), { toolName: "bash", isError: false, text: "the rebuttal evidence, run by the builder" }, review("fail", D2)]);
  assert.equal(history.reviews, 2);
  assert.match(String(refusalText("ready", history, undefined, 2)), /Report blocked instead/);
  assert.match(String(refusalText("ready", history, undefined, 3)), /latest review failed/);
});

const none = { toolName: "review", isError: false, text: `review none ${D1}\nThe reviewer ended without a verdict.` };

test("bundle 1: a review that ends without a verdict is not a review: it spends no round and leaves the latest outcome alone", () => {
  assert.deepEqual(reviewHistory([review("fail"), none, none]), { latest: { verdict: "fail", digest: D1 }, reviews: 1, unjudged: 2 });
  assert.deepEqual(reviewHistory([none]), { latest: undefined, reviews: 0, unjudged: 1 });
  assert.equal(parseReviewHead(none.text), undefined);
  assert.equal(refusalText("ready", reviewHistory([none, none]), undefined, 3, true)?.startsWith("report ready refused: no independent review has judged"), true);
});

test("bundle 1: three non-verdicts end the review the way a spent budget does, with or without an earlier verdict", () => {
  const three = [none, none, none];
  assert.match(String(refusalText("ready", reviewHistory(three), undefined, 3, true)), /the reviewer ended without a verdict 3 times, which is the limit\. Report blocked instead/);
  assert.match(String(refusalText("ready", reviewHistory([review("fail"), ...three]), undefined, 3, true)), /ended without a verdict 3 times/);
  assert.equal(refusalText("ready", reviewHistory([review("pass"), ...three]), D1, 3, true), undefined, "a clean pass still stands");
  assert.match(String(budgetRefusalB1({ latest: undefined, reviews: 0, unjudged: 3 }, 3)), /^review refused: the reviewer ended without a verdict 3 times on this request, which is the limit \(3\)/);
  assert.equal(budgetRefusalB1({ latest: undefined, reviews: 0, unjudged: 2 }, 3), undefined);
});

test("bundle 1: only failing reviews after the given start count toward the budget, and the latest outcome still comes from all of them", () => {
  assert.deepEqual(reviewHistory([review("fail"), review("fail"), review("pass", D2), review("pass", D2)], 2, true), { latest: { verdict: "pass", digest: D2 }, reviews: 2, failures: 0 });
  assert.deepEqual(reviewHistory([review("pass"), review("fail"), review("pass"), review("fail")], 0, true), { latest: { verdict: "fail", digest: D1 }, reviews: 4, failures: 2 });
});

test("bundle 1: the gate and the review tool's refusal count failing reviews of the request, name unmet criteria, and read in the singular for one", () => {
  const passedAfterOne = reviewHistory([review("fail"), review("pass")], 0, true);
  assert.match(String(refusalText("ready", passedAfterOne, D2, 3, true)), /files changed after the review passed\. .* 2 failing reviews left for this request, the last one ends the review\.$/);
  assert.match(String(refusalText("ready", reviewHistory([review("fail")], 0, true), undefined, 3, true)), /latest review failed\. Fix the defects and unmet criteria it named, .* 2 failing reviews left for this request/);
  assert.match(String(refusalText("ready", reviewHistory([review("fail")], 0, true), undefined, 1, true)), /this request has had 1 failing review, which is the limit, and the latest failed\. Report blocked instead, naming the defects and unmet criteria that remain/);
  const spentOnPasses = reviewHistory([review("pass"), review("pass"), review("pass"), review("pass")], 0, true);
  assert.match(String(refusalText("ready", spentOnPasses, D2, 3, true)), /files changed after the review passed\. Call `review` again/, "passes spend no round");
  assert.equal(budgetRefusalB1(spentOnPasses, 3), undefined);
  assert.equal(budgetRefusalB1({ latest: undefined, reviews: 2, failures: 2 }, 3), undefined);
  assert.match(String(budgetRefusalB1({ latest: undefined, reviews: 3, failures: 3 }, 3)), /^review refused: this request has had 3 failing reviews, which is the limit \(3\)\. Report now: ready if .*otherwise blocked.*A new message from the person starts a new count\.$/);
  assert.match(String(budgetRefusalB1({ latest: undefined, reviews: 1, failures: 1 }, 1)), /has had 1 failing review, which/);
});
