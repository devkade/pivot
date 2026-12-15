import type { ConversationId, TaskId } from "@earendil-works/pi-durable";
import type { Assignment } from "@pivot/extension-api";
import { inputText } from "@pivot/extension-api";
import { executorInput } from "./executor-images.ts";
import { withImageTrace } from "./messages.ts";
import { CTX } from "./ctx.ts";
import { TicketStateDoc } from "./docs.ts";
import { CoreError } from "./errors.ts";
import { executorContextFor } from "./executor-context.ts";
import { finishReservation, reserveSession, type SessionLimit } from "./executor-sessions.ts";
import { compactNow } from "./manual-compaction.ts";
import { report } from "./report.ts";
import type { Runtime } from "./runtime-context.ts";
import { findTicketIn, isEnded } from "./ticket-lookup.ts";
import { isMainResume, type TicketInput } from "./ticket-types.ts";

export function assignmentOf(input: TicketInput): Assignment {
  const resume = input.resume;
  const reason = input.retry ? "retry" : resume ? "resume" : "start";
  return {
    ticketId: input.ticketId,
    number: input.base + 1,
    reason,
    brief: input.retry?.text ?? resume?.text ?? input.brief,
    ...(reason === "start" ? {} : { firstBrief: withImageTrace(input.brief, input.images) }),
  };
}

// Neither a stop nor an ending Report needs to wait for the start continuation.
async function startBlocked(runtime: Runtime, ticketId: string): Promise<boolean> {
  return runtime.harness.commit(async (tx) => {
    const record = await findTicketIn(tx, ticketId);
    if (!record || isEnded(record)) return true;
    const state = await tx.doc(TicketStateDoc, record.id as TaskId);
    return state.stopping === true || state.result !== null;
  }, CTX);
}

// A refusal is a failed Report: it ends the period, and the person hears why no Assignment started.
async function reportSessionLimit(runtime: Runtime, ticketId: string, executor: SessionLimit): Promise<void> {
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

// The compaction an overflowing retry waits for before its Assignment starts. `go`: the context is smaller; `stop`: the
// Ticket is stopped, or the compaction did not produce a summary and a failed Report says why.
async function compactBeforeRetry(runtime: Runtime, input: TicketInput, onError: (error: unknown) => void): Promise<"go" | "stop"> {
  const outcome = await compactNow(runtime, { ticketId: input.ticketId }, `retry-compact:${input.ticketId}:${input.base + 1}`);
  switch (outcome.kind) {
    case "compacted":
      return "go";
    case "no_model":
      // A conversation sealed by an ended Ticket has no model to compact with, so a start the Ticket's own retry recorded
      // while it was open must be the one that compacts; there is nothing to try again.
      await reportStartFailure(runtime, input.ticketId, undefined, new CoreError("unavailable", "the Executor conversation has no model to compact with"), onError);
      return "stop";
    case "aborted":
      await reportStartFailure(runtime, input.ticketId, undefined, new CoreError("unavailable", "the compaction of the Executor conversation was aborted"), onError);
      return "stop";
    case "busy":
      await reportStartFailure(runtime, input.ticketId, undefined, new CoreError("unavailable", "another compaction is still running in the Executor conversation"), onError);
      return "stop";
    case "failed":
    case "nothing":
      await reportStartFailure(runtime, input.ticketId, undefined, new CoreError("unavailable", `the Executor conversation was not compacted: ${outcome.error ?? "nothing was summarised"}`), onError);
      return "stop";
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
  if (await startBlocked(runtime, input.ticketId)) return;
  // A retry after the provider refused the conversation for its size (#341): compact before the new Assignment is sent,
  // or the same oversized request goes out again. The request resumes a conversation, so only its lane can be compacted;
  // the request id is fixed by the generation, so a start that runs twice follows one compaction. Only a compaction that
  // produced a summary lets the Assignment start: any other end leaves the context the provider refused, so the failed
  // Report says why instead of sending it again (what #341 saw 25 times).
  if (input.retry?.compact === true && lane !== undefined) {
    if ((await compactBeforeRetry(runtime, input, onError)) === "stop") return;
    if (await startBlocked(runtime, input.ticketId)) return;
  }
  const session = await reserveSession(runtime, executor, input.ticketId);
  if (session.kind === "full") return reportSessionLimit(runtime, input.ticketId, executor);
  await runtime.failpoint("ticket.after-session-admission");
  // The capacity check can await a scan commit; re-check with no await before calling `executor.start`.
  if (await startBlocked(runtime, input.ticketId)) {
    await finishReservation(runtime, session.reserved, false);
    return;
  }
  try {
    const context = executorContextFor(runtime, input, lane);
    runtime.spans.open(input.ticketId, { ticketId: input.ticketId, startThread: input.startThread });
    let assignment = assignmentOf(input);
    const opening = input.images ?? [];
    const firstBrief = assignment.firstBrief;
    const restoreOpening = opening.length > 0 && firstBrief !== undefined && (lane === undefined || (context.conversation !== undefined && !(await context.conversation.reads(firstBrief))));
    // A retry carries the resuming message it followed (a Trigger's, or Main's own note) and replays it when the
    // conversation no longer reads it: the Assignment that was to carry it may never have reached the Executor (the
    // session was full, or `start` failed), and a compaction may have dropped it (#692 review).
    const kept = input.retry?.resume;
    const restoreResume = kept !== undefined && (lane === undefined || (context.conversation !== undefined && !(await context.conversation.reads(kept.text))));
    if (restoreResume) assignment = { ...assignment, brief: `${assignment.brief}\n\n${kept.text}` };
    // Only a Trigger's resume carries images: Main's own note is text.
    const images = kept !== undefined && !isMainResume(kept) ? kept.images : undefined;
    const current = assignment.reason === "start" ? input.images : assignment.reason === "resume" ? (input.resume !== null && !isMainResume(input.resume) ? input.resume.images : undefined) : restoreResume ? images : undefined;
    const refs = restoreOpening ? [...opening, ...(current ?? [])] : current;
    if (refs?.length) {
      const brief = assignment.reason === "start" ? withImageTrace(assignment.brief, refs) : assignment.brief;
      const content = await executorInput(runtime, input, brief, refs, lane);
      assignment = { ...assignment, brief: inputText(content), ...(typeof content === "string" ? {} : { images: content.filter((part) => part.type === "image") }) };
    }
    // Every await above (the conversation reads, materialization) can let a stop commit, whether or not images were
    // involved: a text-only restore awaits too. So the recheck is not conditional (#692 review).
    await runtime.failpoint("ticket.after-brief-restore");
    if (await startBlocked(runtime, input.ticketId)) {
      await finishReservation(runtime, session.reserved, false);
      return;
    }
    await executor.extension.start(assignment, context);
  } catch (error) {
    return reportStartFailure(runtime, input.ticketId, session.reserved, error, onError);
  }
  await finishReservation(runtime, session.reserved, true);
}
