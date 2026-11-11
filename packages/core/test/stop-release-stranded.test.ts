// F3c: the bug the F5 A/B found in accepted code (fanout-ab.test.ts's concurrent scenario, filed as F3c in
// .re0/iteration/v3-superagent-fanout/queue.md). A stop must release every Trigger its Ticket still holds, not just
// one: with `routing.fanout` on, `releaseStranded` (stop.ts) called `rt.root.submit` once per stranded Trigger inside
// the stop's one commit. pi-durable allows exactly one admission per commit (handback.ts's `admit` doc comment); the
// second Trigger's own `candidatesIn` read inside `releaseRecord` threw `ReadAfterWrite` because the first Trigger's
// admission had already written the submissions table. One stranded Trigger releases cleanly today; two or more
// crashed `stop` itself, every time, leaving the Ticket open and unstoppable.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { PivotEvent } from "../src/index.ts";
import { newTicket, post } from "./follow-kit.ts";
import { say, scripted, SOURCE, startPivot, withTimeout, type Last } from "./kit.ts";
import { profileExecutor } from "./recovery-kit.ts";

const OPTIONS = { timeout: 60_000 };

test("F3c: stop releases two stranded Triggers held by one Ticket, in the same commit", OPTIONS, async () => {
  // Neither script ever reports or hands back, so both follow-ups stay in the delivery ledger (stranded) until stop.
  const main = scripted(() => say("ok"));
  const exec = scripted((last: Last) => say(last.role === "toolResult" ? "ok" : "noted, continuing"));
  const executor = profileExecutor({ submit: true });
  const events: PivotEvent[] = [];
  const pivot = await startPivot({ main, exec, executor: executor.extension, onEvent: (event) => void events.push(event), routing: { fanout: true } });
  try {
    const { ticketId, startThread } = await newTicket(pivot, () => executor.whenStarted(1));
    await withTimeout(exec.whenCalls(1), "the ticket's own first Executor turn");

    const triggerA = await post(pivot, startThread, "also check the typo");
    await withTimeout(executor.whenDelivered(1), "the first follow-up to reach the Executor");
    const triggerB = await post(pivot, startThread, "also check the formatting");
    await withTimeout(executor.whenDelivered(2), "the second follow-up to reach the Executor");
    await withTimeout(exec.whenCalls(3), "both follow-up turns to settle without a report or a handback");

    const stop = await pivot.core.stop({ ticketId });
    assert.equal(stop.result, "stopped", "two stranded Triggers release in the same commit instead of crashing stop");

    for (const trigger of [triggerA, triggerB]) {
      const disposition = await pivot.core.read({ kind: "disposition", source: SOURCE, triggerId: trigger.triggerId });
      assert.equal(disposition?.kind, "main-session", `trigger ${trigger.triggerId} went back to Main, not left stranded on the dead Ticket`);
    }

    const releases = events.filter((event): event is Extract<PivotEvent, { kind: "disposition" }> => event.kind === "disposition" && event.outcome === "handback");
    assert.deepEqual(
      releases.map((event) => event.triggerId).sort(),
      [triggerA.triggerId, triggerB.triggerId].sort(),
      "both stranded Triggers were released exactly once each, no duplicate and no third",
    );

    assert.equal((await pivot.probe.periods(ticketId)).at(-1)?.status, "stopped", "the Ticket converges to stopped");
  } finally {
    await pivot.stop();
  }
});
