import assert from "node:assert/strict";
import { test } from "node:test";
import { COMPACTING, NOT_COMPACTING, rawRelayCount, withCompaction } from "./compaction-kit.ts";
import { TEST_OPTIONS } from "./recovery-kit.ts";

test("CP1: filler Triggers cross the threshold and a summary is placed; nothing is deleted; with compaction off none is", TEST_OPTIONS, async () => {
  await withCompaction({ ...COMPACTING, restartLimit: 5 }, async (world) => {
    const posts = await world.driveUntilCompactions(1);
    assert.ok(posts > 0);
    assert.ok((await world.pivot.probe.mainContext()).summary !== undefined, "the context starts with the summary");
    assert.equal(await rawRelayCount(world.parts.storage), posts, "every relay is still in the raw history");
  });

  await withCompaction(NOT_COMPACTING, async (world) => {
    await world.fill(60);
    assert.equal(await world.pivot.probe.mainCompactions(), 0);
    assert.equal((await world.pivot.probe.mainContext()).summary, undefined);
  });
});

test("CP1b: restartLimit and compaction reach the Harness together", TEST_OPTIONS, async () => {
  await withCompaction({ ...COMPACTING, restartLimit: 1 }, async (world) => {
    await world.driveUntilCompactions(1);
    assert.equal(await world.pivot.probe.mainCompactions(), 1);
  });
});
