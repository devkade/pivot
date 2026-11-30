import { join } from "node:path";
import type { TaskId } from "@earendil-works/pi-durable";
import { CTX } from "./ctx.ts";
import { TicketStateDoc } from "./docs.ts";
import type { Runtime } from "./runtime-context.ts";
import { workRootOf } from "./executor-context.ts";
import { inputOf, isEnded, scanTickets, type TicketRecord } from "./ticket-lookup.ts";

export function mayStart(live: number, limit: number): boolean {
  return live < limit;
}

// P7's count limit, counted where the count lives: the open Tickets of one Executor entry that hold a session. Counted by
// the core from the stored Tickets rather than by the extension, so a restart needs no counter to rebuild and a crashed
// generation leaves nothing behind. True when this Executor already runs its limit of other Tickets. The Ticket being
// started is not counted against itself, so a restart of the same Assignment (Recovery calls `start` again) is never
// refused. A Ticket refused before it ever started stays open but holds no session (issue #50), so the count skips it.
// The verdict is written to the starting Ticket in the commit that counts, and a Ticket not checked yet counts, so two
// starts never both take the last session.
export async function overLimit(rt: Runtime, executor: { readonly id: string; readonly maxSessions: number }, ticketId: string): Promise<boolean> {
  if (executor.maxSessions === Number.POSITIVE_INFINITY) return false;
  return rt.harness.commit(async (tx) => {
    let live = 0;
    let own: TicketRecord | undefined;
    for (const record of await scanTickets(tx)) {
      if (isEnded(record)) continue;
      const input = inputOf(record);
      if (input.ticketId === ticketId) own = record;
      else if (rt.executors.idOf(input) === executor.id && (await tx.doc(TicketStateDoc, record.id as TaskId)).holdsSession !== false) live++;
    }
    const over = !mayStart(live, executor.maxSessions);
    if (own !== undefined) {
      const state = await tx.doc(TicketStateDoc, own.id as TaskId);
      // A refused retry keeps the session an earlier Assignment of the period started.
      if (!over) state.holdsSession = true;
      else if (state.holdsSession !== true) state.holdsSession = false;
    }
    return over;
  }, CTX);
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
