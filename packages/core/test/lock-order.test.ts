import assert from "node:assert/strict";
import { test } from "node:test";
import { deferred, withTimeout } from "./kit.ts";
import { createOnly, withStop, type Hold } from "./stop-kit.ts";

const OPTIONS = { timeout: 30_000 };

// Every arrival at the first point inside `rt.lock(ticketId)`, with the first one held until `release`.
function gateFirstStop(): Hold & { readonly hits: number[] } {
  const hits: number[] = [];
  const first = deferred();
  const gate = deferred();
  return {
    hits,
    reached: first.promise,
    release: () => gate.resolve(),
    async check(name, hit) {
      if (name !== "stop.before-commit") return;
      hits.push(hit);
      if (hit !== 1) return;
      first.resolve();
      await gate.promise;
    },
  };
}

const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 60));

test("the Runtime lock runs one key's calls in order and two keys at once", OPTIONS, async () => {
  const running = deferred();
  const stops = gateFirstStop();
  await withStop({ from: { index: 0, until: running.promise }, holds: [stops] }, async (world) => {
    const { pivot, executor } = world;
    const first = await createOnly(pivot, "the first job");
    const second = await createOnly(pivot, "the second job");
    await executor.whenAssignment((assignment) => assignment.ticketId === first.ticketId);
    await executor.whenAssignment((assignment) => assignment.ticketId === second.ticketId);

    const stopFirst = pivot.core.stop({ ticketId: first.ticketId });
    await withTimeout(stops.reached, "the first stop to take its key");
    const stopSecond = pivot.core.stop({ ticketId: second.ticketId });
    const stopFirstAgain = pivot.core.stop({ ticketId: first.ticketId });
    await settle();
    assert.deepEqual(stops.hits, [1, 2], "the other key ran while the first was held, the same key waited");

    stops.release();
    assert.equal((await stopFirst).result, "stopped");
    assert.equal((await stopSecond).result, "stopped");
    assert.equal((await stopFirstAgain).result, "already_stopped", "the queued call on the held key ran after the first finished");
    assert.deepEqual(stops.hits, [1, 2, 3]);
    running.resolve();
  });
});
