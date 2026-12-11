// The status line's arithmetic: the cache hit rate and the context use of the newest response. Both read every prompt
// token, `input + cacheRead + cacheWrite`, because the Anthropic API reports the tokens written to the cache this turn
// as `cacheWrite` and only the few after the last breakpoint as `input` (#120).

import assert from "node:assert/strict";
import fc from "fast-check";
import { test } from "node:test";
import { cacheHitRate, contextUsePercent, formatHitRate, type Usage } from "./kit.ts";

const usage = (over: Partial<Usage>): Usage => ({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, ...over });

test("a cache write counts as a miss: an Anthropic response with 2 input tokens is not a 100% hit", () => {
  // One response as the Anthropic API reported it on a live host.
  const hit = cacheHitRate(usage({ input: 2, output: 294, cacheRead: 7_549, cacheWrite: 1_387 }));
  assert.equal(hit.toFixed(2), "84.46");
});

test("with no cache write the rate is cacheRead over input plus cacheRead, as a proxy reports it", () => {
  assert.equal(cacheHitRate(usage({ input: 250, cacheRead: 750 })), 75);
});

test("a cold cache reads 0%, and no prompt tokens at all read 0% rather than NaN", () => {
  assert.equal(cacheHitRate(usage({ input: 3, cacheWrite: 40_000 })), 0);
  assert.equal(cacheHitRate(usage({})), 0);
});

test("the status line shows the rate with two decimals, so a near-full cache does not round to 99.9%", () => {
  // Main's context near 800k tokens: one decimal read this as 99.9%.
  assert.equal(formatHitRate(usage({ input: 2, cacheRead: 823_000, cacheWrite: 1_200 })), "99.85%");
  assert.equal(formatHitRate(usage({ input: 2, output: 294, cacheRead: 7_549, cacheWrite: 1_387 })), "84.46%");
  assert.equal(formatHitRate(usage({ input: 250, cacheRead: 750 })), "75.00%");
  assert.equal(formatHitRate(usage({ input: 3, cacheWrite: 40_000 })), "0.00%");
  assert.equal(formatHitRate(usage({})), "0.00%");
});

test("context use counts the tokens written to the cache, and is undefined with no known window", () => {
  const response = usage({ input: 2, cacheRead: 99_998, cacheWrite: 40_000 });
  assert.equal(contextUsePercent(response, 200_000), 70);
  assert.equal(contextUsePercent(response, undefined), undefined);
});

test("fa610740: prompt usage includes cache writes and excludes output", () => {
  const tokens = fc.nat({ max: 1_000_000 });
  fc.assert(fc.property(tokens, tokens, tokens, tokens, fc.nat({ max: 1_000_000 }), (input, cacheRead, cacheWrite, output, spare) => {
    const response = usage({ input, cacheRead, cacheWrite, output });
    const prompt = input + cacheRead + cacheWrite;
    const window = Math.max(1, prompt + spare);
    assert.equal(cacheHitRate(response), prompt === 0 ? 0 : (cacheRead / prompt) * 100);
    assert.equal(contextUsePercent(response, window), (prompt / window) * 100);
  }), { seed: 121, examples: [[0, 0, 0, 1, 0], [0, 1, 1, 0, 0]] });
});
