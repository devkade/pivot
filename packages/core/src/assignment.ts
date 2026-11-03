import type { ConversationId } from "@earendil-works/pi-durable";
import type { Assignment } from "@pivot/plugin-sdk";
import { executorContextFor } from "./executor-context.ts";
import { report } from "./report.ts";
import type { Runtime } from "./runtime-context.ts";
import type { TicketInput } from "./ticket-types.ts";

export function assignmentOf(input: TicketInput): Assignment {
  return {
    ticketId: input.ticketId,
    number: input.base + 1,
    reason: input.resume ? "resume" : "start",
    brief: input.resume?.text ?? input.brief,
  };
}

// Used by the start phase and by Recovery. The plugin must treat a repeated start of the same Assignment as one.
export async function startAssignment(
  runtime: Runtime,
  input: TicketInput,
  lane: ConversationId | undefined,
  onError: (error: unknown) => void,
): Promise<void> {
  runtime.spans.open(input.ticketId, { ticketId: input.ticketId, startThread: input.startThread });
  try {
    await runtime.executor().start(assignmentOf(input), executorContextFor(runtime, input, lane));
  } catch (error) {
    onError(error);
    await report(runtime, {
      ticketId: input.ticketId,
      state: "failed",
      text: `The Executor could not start the Assignment: ${error instanceof Error ? error.message : String(error)}`,
    });
  }
}
