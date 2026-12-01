import type { ConversationId, TaskId } from "@earendil-works/pi-durable";
import type { Assignment } from "@pivot/extension-api";
import { CTX } from "./ctx.ts";
import { TicketStateDoc } from "./docs.ts";
import { executorContextFor } from "./executor-context.ts";
import { finishReservation, reserveSession, type SessionAdmission, type SessionLimit } from "./executor-sessions.ts";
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

// A refusal is a failed Report, so the person hears why no Assignment started.
export async function reportSessionLimit(runtime: Runtime, ticketId: string, executor: SessionLimit): Promise<void> {
  await report(runtime, {
    ticketId,
    state: "failed",
    text: `The Executor "${executor.id}" already runs its limit of ${executor.maxSessions} Tickets; this one did not start.`,
  });
}

async function reportStartFailure(runtime: Runtime, ticketId: string, reserved: TaskId | undefined, error: unknown, onError: (error: unknown) => void): Promise<void> {
  await finishReservation(runtime, reserved, false);
  onError(error);
  await report(runtime, {
    ticketId,
    state: "failed",
    text: `The Executor could not start the Assignment: ${error instanceof Error ? error.message : String(error)}`,
  });
}

// Starts a recorded retry Assignment (retry and Recovery), with the failure handling of `startAssignment`. A Ticket whose
// Executor is not available starts nothing: it waits, and Recovery starts it after the Executor is back.
export async function startRetry(
  runtime: Runtime,
  input: TicketInput,
  entry: { readonly number: number; readonly text: string },
  lane: ConversationId | undefined,
  onError: (error: unknown) => void,
  admitted?: Extract<SessionAdmission, { kind: "admitted" }>,
): Promise<void> {
  const executor = runtime.executors.of(input);
  if (!executor) {
    await finishReservation(runtime, admitted?.reserved, false);
    return;
  }
  // Build the context only for a start that will happen (verify-ticket-periods).
  if (await isStopping(runtime, input.ticketId)) {
    await finishReservation(runtime, admitted?.reserved, false);
    return;
  }
  const session = admitted ?? await reserveSession(runtime, executor, input.ticketId);
  if (session.kind === "full") return reportSessionLimit(runtime, input.ticketId, executor);
  // The capacity check can await a scan commit, so re-check stop with no await between it and `executor.start`.
  if (await isStopping(runtime, input.ticketId)) {
    await finishReservation(runtime, session.reserved, false);
    return;
  }
  try {
    const context = executorContextFor(runtime, input, lane);
    await executor.extension.start(retryAssignmentOf(input.ticketId, entry), context);
  } catch (error) {
    return reportStartFailure(runtime, input.ticketId, session.reserved, error, onError);
  }
  await finishReservation(runtime, session.reserved, true);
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
  const session = await reserveSession(runtime, executor, input.ticketId);
  if (session.kind === "full") return reportSessionLimit(runtime, input.ticketId, executor);
  if (await isStopping(runtime, input.ticketId)) {
    await finishReservation(runtime, session.reserved, false);
    return;
  }
  try {
    const context = executorContextFor(runtime, input, lane);
    runtime.spans.open(input.ticketId, { ticketId: input.ticketId, startThread: input.startThread });
    await executor.extension.start(assignmentOf(input), context);
  } catch (error) {
    return reportStartFailure(runtime, input.ticketId, session.reserved, error, onError);
  }
  await finishReservation(runtime, session.reserved, true);
}
