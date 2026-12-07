import assert from "node:assert/strict";
import { test } from "node:test";
import type { PivotEvent } from "../src/index.ts";
import { COMPACTING, ON_REQUEST, settledRequest, withCompaction } from "./compaction-kit.ts";
import { TEST_OPTIONS } from "./recovery-kit.ts";

const started = (events: readonly PivotEvent[]) => events.filter((event) => event.kind === "compaction-started");

// Only a compaction a person asked for reached the host before; one Durable started on its own at the threshold was
// invisible outside the conversation. Every compaction now tells the host as it starts, with what asked for it.
test("a compaction Durable starts at the threshold tells the host, as Main's, with reason threshold", TEST_OPTIONS, async () => {
  const events: PivotEvent[] = [];
  await withCompaction({ ...COMPACTING, onEvent: (event) => events.push(event) }, async (world) => {
    await world.driveUntilCompactions(1);
    const [first] = started(events);
    assert.ok(first?.kind === "compaction-started");
    assert.equal(first.conversation, "main");
    assert.equal(first.reason, "threshold");
    assert.ok(first.entries > 0, "it names how many entries the summary replaces");
  });
});

test("a compaction a person asked for is reported as started with reason manual, besides its request events", TEST_OPTIONS, async () => {
  const events: PivotEvent[] = [];
  await withCompaction({ ...ON_REQUEST, onEvent: (event) => events.push(event) }, async (world) => {
    await world.fill(6);
    await world.pivot.core.compact({ requestId: "r1" });
    await settledRequest(world.pivot);
    assert.deepEqual(started(events).map((event) => event.kind === "compaction-started" && [event.conversation, event.reason]), [["main", "manual"]]);
  });
});
