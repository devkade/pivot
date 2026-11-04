import { AgentDoc } from "@earendil-works/pi-durable";
import type { PivotProbe } from "./failpoints.ts";
import { CTX } from "./ctx.ts";
import { OutboxDoc } from "./docs.ts";
import { submitToExecutor } from "./executor-context.ts";
import { sweepOutbox } from "./recovery.ts";
import type { Runtime } from "./runtime-context.ts";
import { endedOf, findTicketIn, inputOf, periodsIn } from "./ticket-lookup.ts";

export function createProbe(rt: Runtime): PivotProbe {
  let late = 0;
  const taskOf = async (ticketId: string) => {
    const record = await rt.harness.commit((tx) => findTicketIn(tx, ticketId), CTX);
    if (!record) throw new Error(`probe: no Ticket ${ticketId}`);
    return record;
  };
  // The Executor conversation belongs to the Ticket's first period.
  const laneOf = async (ticketId: string) => {
    const lane = await rt.harness.commit(async (tx) => {
      const first = (await periodsIn(tx, ticketId))[0];
      if (!first) return undefined;
      return (await tx.scanConversations({ ownerTaskId: first.id }, 1)).items[0]?.id;
    }, CTX);
    if (lane === undefined) throw new Error(`probe: Ticket ${ticketId} has no Executor conversation`);
    return lane;
  };
  return {
    async abortTicket(ticketId) {
      await rt.harness.abortTask((await taskOf(ticketId)).id, CTX);
    },
    async abortMain() {
      await rt.root.abort(CTX);
    },
    async submitLate(ticketId, input) {
      return (await submitToExecutor(rt, ticketId, await laneOf(ticketId), input, `probe:${++late}`)).outcome;
    },
    async pendingReceipts() {
      return [...((await rt.harness.snapshot(OutboxDoc, CTX))?.pending ?? [])];
    },
    async sweepOutbox() {
      await sweepOutbox(rt);
    },
    async sealed(ticketId) {
      const agent = await rt.harness.snapshot(AgentDoc, await laneOf(ticketId), CTX);
      return agent?.model === undefined;
    },
    async periods(ticketId) {
      const records = await rt.harness.commit((tx) => periodsIn(tx, ticketId), CTX);
      return records.map((record) => ({
        reason: inputOf(record).retry ? ("retry" as const) : inputOf(record).resume ? ("resume" as const) : ("start" as const),
        hasPrev: inputOf(record).prev !== null,
        status: endedOf(record) ?? ("open" as const),
      }));
    },
    async mainIdle() {
      await rt.root.waitForIdle(CTX);
    },
  };
}
