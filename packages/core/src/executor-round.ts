import { defineTask, GenerationTask, hook, hookTask, type AfterToolsDecision } from "@earendil-works/pi-durable";
import { TicketStateDoc } from "./docs.ts";
import type { Runtime } from "./runtime-context.ts";
import { checkpointOf, findTicketIn } from "./ticket-lookup.ts";

export const EndExecutorRound = defineTask<null, { phase: "end" }, AfterToolsDecision>({
  name: "pivot.end-executor-round",
  version: 1,
  initial: () => ({ phase: "end" }),
  phases: {
    end: (_task, rt, context) => rt.commit(() => ({ status: "terminal", outcome: { status: "completed", result: { terminate: true } } }), context),
  },
  abort: (_task, rt, context) => rt.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), context),
});

export function endExecutorRound(runtimeOf: () => Runtime) {
  return hook(GenerationTask, {
    async afterTools(_assistant, _results, api, context) {
      const runtime = runtimeOf();
      const ticketId = await runtime.ticketOfConversation(api.conversationId);
      if (ticketId === undefined) return;
      // Read the committed decision: replaying the Report after a crash can return "ignored".
      const decided = await runtime.harness.commit(async (tx) => {
        const period = await findTicketIn(tx, ticketId);
        if (!period) return false;
        const checkpoint = checkpointOf(period);
        if (checkpoint?.phase !== "settle" || checkpoint.lane !== api.conversationId) return false;
        return (await tx.doc(TicketStateDoc, period.id)).result !== null;
      }, context);
      if (decided) return { tasks: [hookTask(EndExecutorRound, null)] };
    },
  });
}
