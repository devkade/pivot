import assert from "node:assert/strict";
import { test } from "node:test";
import { periodsSettled } from "./follow-kit.ts";
import { withTimeout } from "./kit.ts";
import { TEST_OPTIONS } from "./recovery-kit.ts";
import { holdAt, lastPeriod, openTicket, resume, withStop } from "./stop-kit.ts";

// Finding F1 of verification/ticket-periods: a Report that reaches a Resume period before its start phase committed must
// not record a result. The start phase commits the settle sleep afterwards, and nothing would signal it.
test("RB1: a Report that reaches a Resume period before its start phase committed is ignored; the period runs and ends", TEST_OPTIONS, async () => {
  const start = holdAt("ticket.before-start-commit", 2);
  await withStop({ holds: [start] }, async (world) => {
    const { pivot, telemetry } = world;
    const { ticketId, startThread } = await openTicket(world);
    await telemetry.waitFor(periodsSettled(pivot, ticketId, 1), "period 1 to seal");
    await resume(pivot, ticketId, startThread, "follow-up");
    await withTimeout(start.reached, "the Resume start phase");

    assert.deepEqual(await pivot.core.report({ ticketId, state: "ready", text: "late result", evidence: "from the previous run" }), {
      result: "ignored",
      stage: "open",
    });
    start.release();
    await telemetry.waitFor(periodsSettled(pivot, ticketId, 2), "period 2 to seal");
    assert.equal((await lastPeriod(pivot, ticketId))?.status, "completed");
  });
});
