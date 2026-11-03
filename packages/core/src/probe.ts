import type { PivotProbe } from "./failpoints.ts";
import { CTX } from "./ctx.ts";
import { OutboxDoc } from "./docs.ts";
import { submitToExecutor } from "./executor-context.ts";
import { sweepOutbox } from "./recovery.ts";
import type { Runtime } from "./runtime-context.ts";
import { findTicketIn } from "./ticket-lookup.ts";

export function createProbe(rt: Runtime): PivotProbe {
  let late = 0;
  const taskOf = async (ticketId: string) => {
    const record = await rt.harness.commit((tx) => findTicketIn(tx, ticketId), CTX);
    if (!record) throw new Error(`probe: no Ticket ${ticketId}`);
    return record;
  };
  return {
    async abortTicket(ticketId) {
      await rt.harness.abortTask((await taskOf(ticketId)).id, CTX);
    },
    async abortMain() {
      await rt.root.abort(CTX);
    },
    async submitLate(ticketId, input) {
      const record = await taskOf(ticketId);
      const lane = await rt.harness.commit(async (tx) => (await tx.scanConversations({ ownerTaskId: record.id }, 1)).items[0]?.id, CTX);
      if (lane === undefined) throw new Error(`probe: Ticket ${ticketId} has no Executor conversation`);
      return (await submitToExecutor(rt, ticketId, lane, input, `probe:${++late}`)).outcome;
    },
    async pendingReceipts() {
      return [...((await rt.harness.snapshot(OutboxDoc, CTX))?.pending ?? [])];
    },
    async sweepOutbox() {
      await sweepOutbox(rt);
    },
  };
}
