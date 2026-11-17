// Finding F2 (verify-ticket-periods): startAssignment's stop check and its executor.start call were two steps, because
// refuseOverLimit awaits between them (a scan commit, for an Executor with a session limit). A stop that commits in that
// window still saw `executor.start` for the Ticket it stopped. The model could not see it while it assumed one step; it
// is fixed by re-reading the flag immediately before the call, and this holds that fix down.
import assert from "node:assert/strict";
import { test } from "node:test";
import { mainForFollowUps } from "./follow-kit.ts";
import { observedTelemetry } from "./kit.ts";
import { createOnly, gatedExec, holdAt, startStopPivot, stopExecutor } from "./stop-kit.ts";

const OPTIONS = { timeout: 120_000 };

type Step = "intent" | "start" | "stop";
const micro = (): Promise<void> => Promise.resolve();

// Runs one order: the Ticket's start phase is held after its commit, a stop is held before its intent commit, the start
// is released, then the stop after `delay` microtask turns. Returns what the code did, in order.
async function trial(maxSessions: number, delay: number): Promise<{ steps: Step[]; stopResult: string }> {
  const steps: Step[] = [];
  const executor = stopExecutor();
  const base = executor.extension;
  const extension: typeof base = {
    ...base,
    ...(Number.isFinite(maxSessions) ? { maxSessions } : {}),
    async start(assignment, context) {
      steps.push("start");
      return base.start(assignment, context);
    },
    async stop(ticketId, context) {
      steps.push("stop");
      return base.stop(ticketId, context);
    },
  };
  const beforeStartAssign = holdAt("ticket.after-start-commit");
  const beforeIntent = holdAt("stop.before-commit");
  const pivot = await startStopPivot({
    main: mainForFollowUps(),
    exec: gatedExec({}),
    executor: extension,
    telemetry: observedTelemetry(),
    testHooks: {
      async failpoint(name, count) {
        if (name === "stop.after-intent-commit") steps.push("intent");
        await beforeStartAssign.check(name, count);
        await beforeIntent.check(name, count);
      },
    },
  });
  try {
    const { ticketId } = await createOnly(pivot);
    await beforeStartAssign.reached;
    const stopping = pivot.core.stop({ ticketId });
    await beforeIntent.reached;
    beforeStartAssign.release();
    for (let turn = 0; turn < delay; turn++) await micro();
    beforeIntent.release();
    const settled = await stopping.catch((error: Error) => ({ result: `error: ${error.message}` }));
    for (let turn = 0; turn < 40; turn++) await micro();
    return { steps, stopResult: String((settled as { result?: string }).result) };
  } finally {
    await pivot.stop();
  }
}

// A session limit makes refuseOverLimit read every Ticket (one commit) between the check and the call: the wide window.
// Without one (`Infinity`, the built-in Executor's default) it is two awaits, so a sweep over both is what proves it.
for (const maxSessions of [5, Number.POSITIVE_INFINITY]) {
  test(`F2: a stop intent that lands before executor.start keeps the Executor from starting (limit ${maxSessions})`, OPTIONS, async () => {
    const seen: string[] = [];
    for (let delay = 0; delay <= 40; delay++) {
      const { steps, stopResult } = await trial(maxSessions, delay);
      const intent = steps.indexOf("intent");
      const start = steps.indexOf("start");
      const after = intent >= 0 && start > intent;
      if (after) seen.push(`delay ${delay}: ${steps.join(" -> ")} (stop said ${stopResult})`);
      // Every order is allowed except a start after the stop's intent commit; and a stop that reported `stopped`
      // never leaves the Executor running (StopLeavesQuiet).
      if (!after) assert.ok(stopResult === "stopped" || stopResult === "already_ended", `delay ${delay}: stop said ${stopResult}`);
      if (stopResult === "stopped") assert.ok(!steps.slice(steps.indexOf("stop") + 1).includes("start"), `delay ${delay}: a start follows the extension's stop`);
    }
    assert.deepEqual(seen, [], `no order may call executor.start after the stop intent commit:\n${seen.join("\n")}`);
  });
}
