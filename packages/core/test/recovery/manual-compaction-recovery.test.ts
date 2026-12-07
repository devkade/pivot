// A compaction a person asked for survives a crash at each step: the request recorded but not admitted (Recovery admits
// it), admitted but not linked to its task (Recovery adopts the task instead of starting a second), and Main's summary
// half made (Durable runs the task again). Each ends with one compaction, the snapshot, and the request's own record.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { FailpointName } from "../../src/index.ts";
import { KEPT_ON_REQUEST } from "../../src/compaction.ts";
import { compactionParts, ON_REQUEST, parseSummary, rawCompactionCount, reopened, settledRequest, startCompaction, type CompactionWorld } from "../compaction-kit.ts";
import { crashAt, fell, TEST_OPTIONS } from "../recovery-kit.ts";

const ALPHA = "alpha blocked job";
const KEEP = "keep the invoice range";

async function crashedRequest(point: FailpointName): Promise<{ world: CompactionWorld; ticketId: string }> {
  const parts = compactionParts();
  const crash = crashAt(point);
  const first = await startCompaction({ ...ON_REQUEST, parts, testHooks: crash.hooks, wrap: crash.wrap });
  const { ticketId } = await first.ticket(ALPHA, "blocked");
  await first.fill(6);
  void first.pivot.core.compact({ requestId: "r1", instructions: KEEP }).catch(() => undefined);
  await fell(first.pivot, crash);
  return { world: await startCompaction({ ...ON_REQUEST, parts: reopened(parts) }), ticketId };
}

for (const point of ["compact.after-record", "compact.after-admit", "compaction.before-summary"] as const) {
  test(`MR: a crash at ${point} ends, after the reopen, in one compaction holding the snapshot and the request's words`, TEST_OPTIONS, async () => {
    const { world, ticketId } = await crashedRequest(point);
    try {
      const done = await settledRequest(world.pivot);
      assert.equal(done.requestId, "r1");
      assert.equal(done.state, "compacted");
      assert.equal(done.instructions, KEEP);
      assert.equal(await world.pivot.probe.mainCompactions(), 1, "one compaction in Main's raw history");
      assert.equal(await rawCompactionCount(world.parts.storage), 1, "none anywhere else either");
      const { summary } = await world.pivot.probe.mainContext();
      const lines = summary?.split("\n") ?? [];
      assert.equal(lines.at(-1), `${KEPT_ON_REQUEST}${KEEP}`);
      assert.deepEqual(
        parseSummary(lines.slice(0, -1).join("\n")).open.map((item) => item.ticketId),
        [ticketId],
      );
      assert.equal(world.main.summaryRequests.length, 0, "the snapshot, not the model, made the summary");

      const repeat = await world.pivot.core.compact({ requestId: "r1", instructions: KEEP });
      assert.deepEqual(repeat, { result: "repeat", compaction: done }, "the repeat after the crash starts nothing");
      const health = (await world.pivot.core.read({ kind: "health" })).find((entry) => entry.key === "core/main-compaction");
      assert.equal(health?.status, "ok");
    } finally {
      await world.stop();
    }
  });
}

test("MR4: a reopen with the request already ended does nothing more: same record, same compaction count", TEST_OPTIONS, async () => {
  const parts = compactionParts();
  const first = await startCompaction({ ...ON_REQUEST, parts });
  await first.fill(6);
  await first.pivot.core.compact({ requestId: "r1" });
  const done = await settledRequest(first.pivot);
  await first.stop();
  const second = await startCompaction({ ...ON_REQUEST, parts: reopened(parts) });
  try {
    assert.deepEqual((await second.pivot.core.read({ kind: "compaction", conversation: "main" }))?.last, done);
    assert.equal(await second.pivot.probe.mainCompactions(), 1);
  } finally {
    await second.stop();
  }
});
