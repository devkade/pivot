import assert from "node:assert/strict";
import { test } from "node:test";
import { withReads, type ReadWorld } from "./read-kit.ts";
import { TEST_OPTIONS } from "./recovery-kit.ts";

async function singleSummary(world: ReadWorld, ticketId: string) {
  const page = await world.pivot.core.read({ kind: "tickets", where: {} });
  const summary = page.items.find((item) => item.ticketId === ticketId);
  assert.ok(summary, `${ticketId} is in the tickets page`);
  return summary;
}

test("RV1: read's ticket view and find_tickets' summary of the same Ticket agree, across the read.ts/ticket-view.ts/search.ts split", TEST_OPTIONS, async () => {
  await withReads({}, async (world) => {
    const { ticketId } = await world.ticket("one ticket", "attention");
    const view = await world.pivot.core.read({ kind: "ticket", ticketId });
    assert.ok(view);
    const summary = await singleSummary(world, ticketId);
    assert.equal(summary.displayId, view.displayId);
    assert.equal(summary.title, view.title);
    assert.equal(summary.status, view.status);
    assert.equal(summary.stage, view.stage);
    assert.equal(summary.startedAt, view.startedAt);
    assert.equal(summary.updatedAt, view.updatedAt);
    assert.equal(summary.assignments, view.assignments);
    assert.deepEqual(summary.threads, view.threads);
  });
});
