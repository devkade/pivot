import type { ConversationId, TaskId } from "@earendil-works/pi-durable";
import type { Assignment } from "@pivot/extension-api";
import { CTX } from "./ctx.ts";
import { TicketStateDoc } from "./docs.ts";
import { executorContextFor } from "./executor-context.ts";
import { report } from "./report.ts";
import type { Runtime } from "./runtime-context.ts";
import { findTicketIn } from "./ticket-lookup.ts";
import type { TicketInput } from "./ticket-types.ts";

// `suppressResume` reads the resume as absent: a release already cancelled the Trigger it carried, and the input itself
// cannot be rewritten (TicketInput has no rewrite API in use), so the caller passes what a record on TicketStateDoc says.
export function assignmentOf(input: TicketInput, suppressResume = false): Assignment {
  const resume = suppressResume ? null : input.resume;
  return {
    ticketId: input.ticketId,
    number: input.base + 1,
    reason: input.retry ? "retry" : resume ? "resume" : "start",
    brief: input.retry?.text ?? resume?.text ?? input.brief,
  };
}

// A retry recorded inside an open period (TicketStateValue.retries).
function retryAssignmentOf(ticketId: string, entry: { readonly number: number; readonly text: string }): Assignment {
  return { ticketId, number: entry.number, reason: "retry", brief: entry.text };
}

// True once a stop was decided for the Ticket's open period: nothing may be started for it any more.
async function isStopping(runtime: Runtime, ticketId: string): Promise<boolean> {
  return runtime.harness.commit(async (tx) => {
    const record = await findTicketIn(tx, ticketId);
    if (!record) return false;
    return (await tx.doc(TicketStateDoc, record.id as TaskId)).stopping === true;
  }, CTX);
}

// Starts a recorded retry Assignment (retry and Recovery), with the failure handling of `startAssignment`. A Ticket whose
// Executor is not available starts nothing: it waits, and Recovery starts it after the Executor is back.
export async function startRetry(
  runtime: Runtime,
  input: TicketInput,
  entry: { readonly number: number; readonly text: string },
  lane: ConversationId | undefined,
  onError: (error: unknown) => void,
): Promise<void> {
  if (await isStopping(runtime, input.ticketId)) return;
  const executor = runtime.executors.of(input);
  if (!executor) return;
  try {
    await executor.extension.start(retryAssignmentOf(input.ticketId, entry), executorContextFor(runtime, input, lane));
  } catch (error) {
    onError(error);
    await report(runtime, {
      ticketId: input.ticketId,
      state: "failed",
      text: `The Executor could not start the Assignment: ${error instanceof Error ? error.message : String(error)}`,
    });
  }
}

// Used by the start phase and by Recovery. The extension must treat a repeated start of the same Assignment as one.
// `suppressResume` is the caller's own read of TicketStateDoc, from a commit or snapshot it already makes: reading it
// here instead, right before `executor.extension.start`, delays that call by a tick the Executor's conversation setup
// does not tolerate on a period's first start.
export async function startAssignment(
  runtime: Runtime,
  input: TicketInput,
  lane: ConversationId | undefined,
  onError: (error: unknown) => void,
  suppressResume: boolean,
): Promise<void> {
  if (await isStopping(runtime, input.ticketId)) return;
  const executor = runtime.executors.of(input);
  if (!executor) return;
  runtime.spans.open(input.ticketId, { ticketId: input.ticketId, startThread: input.startThread });
  try {
    await executor.extension.start(assignmentOf(input, suppressResume), executorContextFor(runtime, input, lane));
  } catch (error) {
    onError(error);
    await report(runtime, {
      ticketId: input.ticketId,
      state: "failed",
      text: `The Executor could not start the Assignment: ${error instanceof Error ? error.message : String(error)}`,
    });
  }
}
