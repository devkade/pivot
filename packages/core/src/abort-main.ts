// Stopping the Main Session's run without losing what is queued behind it (`.scratch/main-never-blocks/issues/04`).
//
// `Conversation.abort()` withdraws the queued inputs, which is exactly what must not happen here: the queue is the
// person's messages and the Executors' Reports. So the run's own tasks are aborted one by one instead, and the Ticket
// tasks, which are background, keep running.
import { InboxDoc } from "@earendil-works/pi-durable";
import type { TaskId } from "@earendil-works/pi-durable";
import { CTX } from "./ctx.ts";
import type { Runtime } from "./runtime-context.ts";

/** How many rounds of "abort what is live now" to make before giving up: a run that keeps spawning is a bug, not a wait. */
const ROUNDS = 10;

/**
 * Aborts the Main Session's current run and leaves every queued Trigger and Report in place, then starts a run on them.
 * A queued follow-up does not start a run by itself once the run that would have placed it is gone
 * (`.scratch/main-never-blocks/spike/detach.test.ts`, test 4), so the queue needs the `continue`.
 */
export async function abortMain(rt: Runtime): Promise<void> {
  for (let round = 0; round < ROUNDS; round += 1) {
    const inspection = await rt.harness.inspect(CTX);
    const own = inspection.tasks.filter(({ record }) => record.conversationId === rt.root.id && record.owner === undefined && record.background !== true);
    if (own.length === 0) break;
    for (const { record } of own) {
      await rt.harness.abortTask(record.id as TaskId, CTX);
      await rt.harness.waitForTask(record.id as TaskId, CTX);
    }
  }
  const inbox = await rt.harness.snapshot(InboxDoc, rt.root.id, CTX);
  if ((inbox?.items.length ?? 0) > 0) await rt.root.submit({ type: "continue" }, CTX);
}
