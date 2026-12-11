import assert from "node:assert/strict";
import { test } from "node:test";
import { changeSignal, waitForValue, waitUntil, within } from "../src/testing/index.ts";

test("within settles with the promise, or fails naming what it waited for", async () => {
  assert.equal(await within(Promise.resolve(7), "seven", 50), 7);
  await assert.rejects(within(new Promise(() => {}), "nothing", 20), /timed out waiting for nothing \(20 ms\)/);
  await assert.rejects(within(Promise.reject(new Error("boom")), "a failure", 50), /boom/);
});

test("waitForValue returns the first defined reading, sync or async, and fails at its deadline", async () => {
  let reads = 0;
  assert.equal(await waitForValue(() => (++reads >= 3 ? "third" : undefined), "the third read", { pollMs: 1 }), "third");
  assert.equal(reads, 3);
  assert.equal(await waitForValue(async () => 0, "a falsy but defined value"), 0);
  await assert.rejects(waitForValue(() => undefined, "never", { ms: 20, pollMs: 5 }), /timed out waiting for never \(20 ms\)/);
});

test("a read that never settles still fails at the deadline, and no read starts after it", async () => {
  // The second read starts from a poke inside the first, not from the poll timer, so the count below never depends on
  // the poll landing before the deadline: one timer, the deadline alone, decides when this wait fails.
  const signal = changeSignal();
  let reads = 0;
  const hangsOnTheSecondRead = (): undefined | Promise<undefined> => {
    reads += 1;
    if (reads === 1) {
      signal.poke();
      return undefined;
    }
    return new Promise<undefined>(() => {});
  };
  await assert.rejects(waitForValue(hangsOnTheSecondRead, "a hung read", { ms: 50, pollMs: Number.POSITIVE_INFINITY, wake: signal.wake }), /timed out waiting for a hung read \(50 ms\)/);
  assert.equal(reads, 2);
  let after = 0;
  const counted = (): boolean => {
    after += 1;
    return false;
  };
  await assert.rejects(waitUntil(counted, "never", { ms: 20, pollMs: 5 }));
  const settledAt = after;
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.ok(after <= settledAt + 1, `at most the read already under way finishes (${after - settledAt} more)`);
});

test("waitUntil re-checks at once when woken, so it needs no poll at all", async () => {
  const signal = changeSignal();
  let ready = false;
  const waiting = waitUntil(() => ready, "the flag", { pollMs: Number.POSITIVE_INFINITY, wake: signal.wake, ms: 1_000 });
  await new Promise((resolve) => setImmediate(resolve));
  ready = true;
  signal.poke();
  await waiting;
});

test("a wake during a read is kept, so the next check runs without waiting for the poll", async () => {
  const signal = changeSignal();
  let reads = 0;
  const started = Date.now();
  await waitUntil(
    async () => {
      reads += 1;
      if (reads === 1) signal.poke();
      return reads >= 2;
    },
    "the second read",
    { pollMs: 10_000, wake: signal.wake, ms: 5_000 },
  );
  assert.equal(reads, 2);
  assert.ok(Date.now() - started < 5_000, "the poke during the first read was not lost");
});
