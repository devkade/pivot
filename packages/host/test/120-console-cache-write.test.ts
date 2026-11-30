// The console status percentages use the full prompt, including newly cached tokens.

import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { cacheHitRate, contextUsePercent, formatContext } from "../src/server/static/model.js";

// #120: A short uncached suffix rounds to a false 100.0% hit if the cache write is left out.
const usage = { input: 3, cacheRead: 96_000, cacheWrite: 3_997, output: 200 };

describe("console status percentages", () => {
  test("counts cache writes as misses in the displayed cache hit rate", () => {
    assert.equal(cacheHitRate(usage).toFixed(1), "96.0");
  });

  test("counts cache writes in the displayed context use", () => {
    const contextWindow = 200_000;
    const percent = contextUsePercent(usage, contextWindow);
    assert.ok(percent !== undefined);
    assert.equal(formatContext(percent, contextWindow), "50.0%/200k");
  });

  test("keeps the same percentages when misses are reported entirely as input", () => {
    const noWrite = { ...usage, input: 4_000, cacheWrite: 0 };
    assert.equal(cacheHitRate(noWrite), 96);
    assert.equal(contextUsePercent(noWrite, 200_000), 50);
  });

  test("reports zero cache hits for an empty prompt and no context use for an unknown window", () => {
    assert.equal(cacheHitRate({ input: 0, cacheRead: 0, cacheWrite: 0, output: 0 }), 0);
    assert.equal(contextUsePercent(usage, undefined), undefined);
  });
});
