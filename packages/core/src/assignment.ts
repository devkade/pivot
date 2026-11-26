import type { ConversationId, TaskId } from "@earendil-works/pi-durable";
import type { Assignment } from "@pivot/extension-api";
import { CTX } from "./ctx.ts";
import { TicketStateDoc } from "./docs.ts";
import { executorContextFor } from "./executor-context.ts";
import { overLimit } from "./executor-sessions.ts";
import { report } from "./report.ts";
import type { Runtime } from "./runtime-context.ts";
import { findTicketIn } from "./ticket-lookup.ts";
import type { TicketInput } from "./ticket-types.ts";

export function assignmentOf(input: TicketInput): Assignment {
  const resume = input.resume;
  const start = !input.retry && !resume;
  return {
    ticketId: input.ticketId,
    number: input.base + 1,
    reason: input.retry ? "retry" : resume ? "resume" : "start",
    brief: input.retry?.text ?? resume?.text ?? input.brief,
    ...(start && input.request !== undefined ? { request: input.request } : {}),
    ...(start && input.requestFrom !== undefined ? { requestFrom: input.requestFrom } : {}),
    ...(start && input.assumptions !== undefined ? { assumptions: input.assumptions } : {}),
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

// P7's count limit as a refusal a person hears: the Ticket gets a `failed` Report instead of a silent wait. Called after
// the stop guard and before the context, so `isStopping` and `executor.start` stay one step apart (verify-ticket-periods).
async function refuseOverLimit(runtime: Runtime, input: TicketInput, executor: { readonly id: string; readonly maxSessions: number }): Promise<boolean> {
  if (!(await overLimit(runtime, executor, input.ticketId))) return false;
  await report(runtime, {
    ticketId: input.ticketId,
    state: "failed",
    text: `The Executor "${executor.id}" already runs its limit of ${executor.maxSessions} Tickets; this one did not start.`,
  });
  return true;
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
  const executor = runtime.executors.of(input);
  if (!executor) return;
  // The stop guard comes first, then the limit; the context (a work directory, a claim store) is built only for a start
  // that will happen, so a stopped Ticket never pays for it or touches a task that ended (verify-ticket-periods).
  if (await isStopping(runtime, input.ticketId)) return;
  if (await refuseOverLimit(runtime, input, executor)) return;
  // Both guards await (a commit, and the limit's scan is one), so a stop intent can commit after them: only a check with
  // no await between it and `executor.start` proves anything. The start path takes no rt.lock (verify-ticket-periods F2).
  if (await isStopping(runtime, input.ticketId)) return;
  const context = executorContextFor(runtime, input, lane);
  try {
    await executor.extension.start(retryAssignmentOf(input.ticketId, entry), context);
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
export async function startAssignment(
  runtime: Runtime,
  input: TicketInput,
  lane: ConversationId | undefined,
  onError: (error: unknown) => void,
): Promise<void> {
  const executor = runtime.executors.of(input);
  if (!executor) return;
  if (await isStopping(runtime, input.ticketId)) return;
  if (await refuseOverLimit(runtime, input, executor)) return;
  if (await isStopping(runtime, input.ticketId)) return;
  const context = executorContextFor(runtime, input, lane);
  runtime.spans.open(input.ticketId, { ticketId: input.ticketId, startThread: input.startThread });
  try {
    await executor.extension.start(assignmentOf(input), context);
  } catch (error) {
    onError(error);
    await report(runtime, {
      ticketId: input.ticketId,
      state: "failed",
      text: `The Executor could not start the Assignment: ${error instanceof Error ? error.message : String(error)}`,
    });
  }
}
