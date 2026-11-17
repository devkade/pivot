import { join } from "node:path";
import { CTX } from "./ctx.ts";
import type { Runtime } from "./runtime-context.ts";
import { workRootOf } from "./executor-context.ts";
import { inputOf, isEnded, scanTickets } from "./ticket-lookup.ts";

// P7's count limit, counted where the count lives: the open Tickets of one Executor entry. Counted by the core from the
// stored Tickets rather than by the extension, so a restart needs no counter to rebuild and a crashed generation
// leaves nothing behind.
export async function liveElsewhere(rt: Runtime, executorId: string, ticketId: string): Promise<number> {
  const records = await rt.harness.commit((tx) => scanTickets(tx), CTX);
  let live = 0;
  for (const record of records) {
    if (isEnded(record)) continue;
    const input = inputOf(record);
    if (input.ticketId === ticketId) continue;
    if (rt.executors.idOf(input) === executorId) live++;
  }
  return live;
}

export function mayStart(live: number, limit: number): boolean {
  return live < limit;
}

// True when this Executor already runs its limit of other Tickets. The Ticket being started is not counted against
// itself, so a restart of the same Assignment (Recovery calls `start` again) is never refused.
export async function overLimit(rt: Runtime, executor: { readonly id: string; readonly maxSessions: number }, ticketId: string): Promise<boolean> {
  if (executor.maxSessions === Number.POSITIVE_INFINITY) return false;
  return !mayStart(await liveElsewhere(rt, executor.id, ticketId), executor.maxSessions);
}

// P6's reconcile, run once per open after Recovery: an external Executor names its panes from the Ticket id, so a
// generation killed before `stop` still leaves a pane alive. Each Executor that can outlive the process kills what
// matches its own naming for Tickets that are no longer open, and leaves the open ones to Recovery. An Executor with no
// reconcile runs nothing, and a failure reaches the host's error reporter instead of stopping the open.
export async function reconcileExecutors(rt: Runtime, onError: (error: unknown) => void): Promise<void> {
  const records = await rt.harness.commit((tx) => scanTickets(tx), CTX);
  const openTickets: string[] = [];
  for (const record of records) if (!isEnded(record)) openTickets.push(inputOf(record).ticketId);
  const workRoot = workRootOf(rt);
  for (const executor of rt.executors.available()) {
    const reconcile = executor.extension.reconcile;
    if (reconcile === undefined) continue;
    try {
      await reconcile.call(executor.extension, { openTickets, workDirOf: (ticketId: string) => join(workRoot, ticketId) });
    } catch (error) {
      onError(error);
    }
  }
}
