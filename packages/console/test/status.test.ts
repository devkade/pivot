// The status line's arithmetic: the cache hit rate and the context use of the newest response. Both read every prompt
// token, `input + cacheRead + cacheWrite`, because the Anthropic API reports the tokens written to the cache this turn
// as `cacheWrite` and only the few after the last breakpoint as `input` (#120).

import assert from "node:assert/strict";
import { test } from "node:test";
import { cacheHitRate, contextUsePercent, type Usage } from "./kit.ts";

const usage = (over: Partial<Usage>): Usage => ({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, ...over });

test("a cache write counts as a miss: an Anthropic response with 2 input tokens is not a 100% hit", () => {
  // One response as the Anthropic API reported it on a live host.
  const hit = cacheHitRate(usage({ input: 2, output: 294, cacheRead: 7_549, cacheWrite: 1_387 }));
  assert.equal(hit.toFixed(1), "84.5");
});

test("with no cache write the rate is cacheRead over input plus cacheRead, as a proxy reports it", () => {
  assert.equal(cacheHitRate(usage({ input: 250, cacheRead: 750 })), 75);
});

test("a cold cache reads 0%, and no prompt tokens at all read 0% rather than NaN", () => {
  assert.equal(cacheHitRate(usage({ input: 3, cacheWrite: 40_000 })), 0);
  assert.equal(cacheHitRate(usage({})), 0);
});

test("context use counts the tokens written to the cache, and is undefined with no known window", () => {
  const response = usage({ input: 2, cacheRead: 99_998, cacheWrite: 40_000 });
  assert.equal(contextUsePercent(response, 200_000), 70);
  assert.equal(contextUsePercent(response, undefined), undefined);
});
