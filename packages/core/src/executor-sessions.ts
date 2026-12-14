import { join } from "node:path";
import type { TaskId, Tx } from "@earendil-works/pi-durable";
import { CTX } from "./ctx.ts";
import { TicketStateDoc } from "./docs.ts";
import type { Runtime } from "./runtime-context.ts";
import { workRootOf } from "./executor-context.ts";
import { allTicketsIn, inputOf, isEnded, type TicketRecord } from "./ticket-lookup.ts";

export function mayStart(live: number, limit: number): boolean {
  return live < limit;
}

export type SessionLimit = { readonly id: string; readonly maxSessions: number };
type SessionAdmission = { readonly kind: "full" } | { readonly kind: "admitted"; readonly reserved?: TaskId };

// Count and reserve in the same commit. Unchecked periods count until their start decides, so parallel starts cannot
// both take the last slot. A capacity-refused period holds no session unless an earlier Assignment already took one.
async function reserveSessionIn(rt: Runtime, tx: Tx, executor: SessionLimit, ticketId: string): Promise<SessionAdmission> {
  if (executor.maxSessions === Number.POSITIVE_INFINITY) return { kind: "admitted" };
  let live = 0;
  let own: TicketRecord | undefined;
  for (const { record } of await allTicketsIn(tx)) {
    if (isEnded(record)) continue;
    const input = inputOf(record);
    if (input.ticketId === ticketId) own = record;
    else if (rt.executors.idOf(input) === executor.id && (await tx.doc(TicketStateDoc, record.id as TaskId)).holdsSession !== false) live++;
  }
  const admission = mayStart(live, executor.maxSessions) ? "admitted" : "full";
  if (own === undefined) return { kind: admission };
  const taskId = own.id as TaskId;
  const state = await tx.doc(TicketStateDoc, taskId);
  // Recovery cannot tell whether the previous process called start before dying. A replay must not give up its slot,
  // and must not be refused for it: a refusal ends the period while the session it already started stays alive.
  if (state.holdsSession === true || state.holdsSession === "reserved") return { kind: "admitted" };
  if (admission === "full") {
    state.holdsSession = false;
    return { kind: "full" };
  }
  state.holdsSession = "reserved";
  return { kind: "admitted", reserved: taskId };
}

export async function reserveSession(rt: Runtime, executor: SessionLimit, ticketId: string): Promise<SessionAdmission> {
  if (executor.maxSessions === Number.POSITIVE_INFINITY) return { kind: "admitted" };
  return rt.harness.commit((tx) => reserveSessionIn(rt, tx, executor, ticketId), CTX);
}

// Finalize only a slot that was reserved, never one an earlier Assignment already held.
export async function finishReservation(rt: Runtime, taskId: TaskId | undefined, started: boolean): Promise<void> {
  if (taskId === undefined) return;
  await rt.harness.commit(async (tx) => {
    const record = await tx.task(taskId);
    if (!record || isEnded(record)) return;
    const state = await tx.doc(TicketStateDoc, taskId);
    if (state.holdsSession === "reserved") state.holdsSession = started;
  }, CTX);
}

// P6's reconcile, run once per open after Recovery: an external Executor names its panes from the Ticket id, so a
// generation killed before `stop` still leaves a pane alive. Each Executor that can outlive the process kills what
// matches its own naming for Tickets that are no longer open, and leaves the open ones to Recovery. An Executor with no
// reconcile runs nothing, and a failure reaches the host's error reporter instead of stopping the open.
export async function reconcileExecutors(rt: Runtime, onError: (error: unknown) => void): Promise<void> {
  const executors = rt.executors.available();
  if (!executors.some(({ extension }) => extension.reconcile)) return;
  const records = await rt.harness.commit((tx) => allTicketsIn(tx), CTX);
  const openTickets: string[] = [];
  for (const { record } of records) if (!isEnded(record)) openTickets.push(inputOf(record).ticketId);
  const workRoot = workRootOf(rt);
  for (const executor of executors) {
    const reconcile = executor.extension.reconcile;
    if (reconcile === undefined) continue;
    try {
      await reconcile.call(executor.extension, { openTickets, workDirOf: (ticketId: string) => join(workRoot, ticketId) });
    } catch (error) {
      onError(error);
    }
  }
}
