import assert from "node:assert/strict";
import { test } from "node:test";
import { refusalText, reviewHistory } from "../src/gate.ts";
import { parseReviewHead, reviewText } from "../src/review.ts";
import { parseVerdict, VERDICT_PREFIX } from "../src/verdict.ts";

const D1 = "a".repeat(64);
const D2 = "b".repeat(64);
const review = (verdict: "pass" | "fail", digest = D1) => ({ toolName: "review", isError: false, text: reviewText({ verdict, findings: [] }, digest) });

test("a review result round-trips through its first line, and nothing else parses as one", () => {
  assert.deepEqual(parseReviewHead(reviewText({ verdict: "pass", findings: [] }, D1)), { verdict: "pass", digest: D1 });
  assert.equal(parseReviewHead(`review pass ${D1} trailing`), undefined);
  assert.equal(parseReviewHead("review pass short"), undefined);
});

test("only successful results of the review tool count; the latest decides and every failure is counted", () => {
  const history = reviewHistory([
    review("fail"),
    { toolName: "bash", isError: false, text: `review pass ${D1}` },
    { toolName: "review", isError: true, text: `review pass ${D1}` },
    review("fail"),
  ]);
  assert.deepEqual(history, { latest: { verdict: "fail", digest: D1 }, failures: 2 });
});

test("only ready is gated: progress, blocked, failed and dropped never wait on a review", () => {
  const none = reviewHistory([]);
  for (const state of ["progress", "idle", "blocked", "failed", "dropped"]) assert.equal(refusalText(state, none, undefined, 3), undefined, state);
  assert.match(String(refusalText("ready", none, undefined, 3)), /no independent review/);
});

test("ready needs the latest review passed on exactly the files there are now", () => {
  const passed = reviewHistory([review("fail"), review("pass")]);
  assert.equal(refusalText("ready", passed, D1, 3), undefined);
  assert.match(String(refusalText("ready", passed, D2, 3)), /files changed after the review passed/);
  assert.match(String(refusalText("ready", reviewHistory([review("pass"), review("fail")]), D1, 3)), /latest review failed/);
  assert.match(String(refusalText("ready", reviewHistory([review("fail"), review("fail")]), undefined, 2)), /which is the limit/);
});

test("a verdict reads back only from its own prefix and shape", () => {
  assert.deepEqual(parseVerdict(`${VERDICT_PREFIX}{"verdict":"pass","findings":[]}`), { verdict: "pass", findings: [] });
  assert.equal(parseVerdict(`${VERDICT_PREFIX}{"verdict":"maybe"}`), undefined);
  assert.equal(parseVerdict("pass"), undefined);
});

test("a failed review, a rebuttal run and a second failed review count two failures toward rounds", () => {
  const history = reviewHistory([review("fail", D1), { toolName: "bash", isError: false, text: "the rebuttal evidence, run by the builder" }, review("fail", D2)]);
  assert.equal(history.failures, 2);
  assert.match(String(refusalText("ready", history, undefined, 2)), /Report blocked instead/);
  assert.match(String(refusalText("ready", history, undefined, 3)), /latest review failed/);
});
