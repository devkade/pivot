import type { ConversationId, TaskId } from "@earendil-works/pi-durable";
import { LiveDoc } from "@earendil-works/pi-durable";
import type { RetryInput, RetryResult, TicketStatus } from "./api.ts";
import { statusOf } from "./attention.ts";
import { CTX } from "./ctx.ts";
import { settled } from "./deliver.ts";
import { TicketRecordDoc, TicketStateDoc } from "./docs.ts";
import { createNextPeriod } from "./period.ts";
import { CoreError } from "./errors.ts";
import { retryFaultText, retrySwitchText, retryText, withImageTrace } from "./messages.ts";
import { modelFailure } from "./overflow.ts";
import type { Runtime } from "./runtime-context.ts";
import { extensionStop } from "./stop.ts";
import { endedOf, findTicketIn, inputOf, laneIn, resultOf } from "./ticket-lookup.ts";
import { isMainResume, type TicketInput } from "./ticket-types.ts";

type Outcome =
  | { readonly kind: "unknown" }
  | { readonly kind: "stopped" }
  | { readonly kind: "refused"; readonly status: TicketStatus }
  | { readonly kind: "repeat"; readonly number: number }
  | { readonly kind: "wait"; readonly taskId: number }
  | {
      readonly kind: "period";
      readonly number: number;
      // The period a switch leaves: its Executor is told to stop when it is another extension than the new one.
      readonly left?: { readonly taskId: number; readonly input: TicketInput; readonly lane: number | null };
    };

// A retry is a new period on a Ticket whose newest period ended `failed` or `faulted`, as a Resume is on one that
// completed: the Executor's session carries on in the same conversation unless the retry names another Executor.
export function retry(rt: Runtime, input: RetryInput): Promise<RetryResult> {
  const ticketId: unknown = input?.ticketId;
  if (typeof ticketId !== "string" || ticketId === "") throw new CoreError("invalid_input", "retry: a ticketId is required");
  const requested = input.executor === undefined ? undefined : rt.executors.choose(input.executor, "retry");
  return rt.telemetry.startSpan({ name: "pivot.retry", attributes: { ticketId } }, async (span) => {
    const result = await rt.lock(ticketId, async (): Promise<RetryResult> => {
      await rt.failpoint("retry.before-commit");

      for (;;) {
        const outcome = await rt.harness.commit(async (tx): Promise<Outcome> => {
          const latest = await findTicketIn(tx, ticketId);
          if (!latest) return { kind: "unknown" };
          const ended = endedOf(latest);
          if (ended === "stopped") return { kind: "stopped" };
          const previous = inputOf(latest);

          if (ended === "faulted" || ended === "failed") {
            const switching = requested !== undefined && requested !== rt.executors.idOf(previous);
            if (switching && previous.model !== undefined) rt.executors.checkModel(requested, "retry");
            if (switching && previous.thinkingLevel !== undefined) rt.executors.checkThinking(requested, "retry");
            const previousLane = await laneIn(tx, latest);
            // A switch starts a fresh Executor conversation: the old one was set up for the other Executor's profile.
            const lane = switching ? null : previousLane;
            // A conversation the provider refused for size cannot be sent again as it stands; the new period compacts it
            // first (ticket-task.ts), which is why an overflowing retry keeps its lane instead of starting a fresh one.
            const overflowed = lane !== null && modelFailure((await tx.doc(LiveDoc, lane as ConversationId)).runFailure?.detail) === "overflow";
            const result = resultOf(latest);
            // Only a Trigger's resume carries images, and only an image keeps a resume across a retry: Main's own note
            // is text, and a retried Assignment reads the Ticket's brief again anyway.
            const kept = previous.resume ?? previous.retry?.resume;
            const resume = kept !== undefined && !isMainResume(kept) ? kept : undefined;
            const text = switching ? retrySwitchText(withImageTrace(previous.brief, previous.images), result?.text) : ended === "failed" ? retryText(result) : retryFaultText();
            const { number } = await createNextPeriod(rt, tx, {
              latestTaskId: latest.id,
              previous,
              lane,
              ...(requested === undefined ? {} : { executor: requested }),
              retry: { text, after: ended, ...(overflowed ? { compact: true as const } : {}), ...(resume?.images?.length ? { resume } : {}) },
            });
            const left = switching ? { taskId: latest.id as number, input: previous, lane: previousLane as number | null } : undefined;
            return { kind: "period", number, ...(left ? { left } : {}) };
          }
          if (ended !== undefined) return { kind: "refused", status: ended };

          const state = await tx.doc(TicketStateDoc, latest.id as TaskId);
          if (state.stopping === true) return { kind: "stopped" };
          // The failed Report is recorded and the period is on its way to the seal: a retry waits for it, as a deliver does.
          if (state.result?.state === "failed") return { kind: "wait", taskId: latest.id };
          // A retry period that has not reported yet: the same call again starts nothing. Its number is the Ticket's newest
          // generation, which is the count the record holds. A call naming another Executor is not the same call: the
          // Assignment it would be answered with belongs to the one already running, so it is refused as an open period.
          if (previous.retry && state.result === null && state.latestReport === null && (requested === undefined || requested === rt.executors.idOf(previous))) {
            const recordValue = await tx.doc(TicketRecordDoc, ticketId, null);
            return { kind: "repeat", number: recordValue.generations };
          }
          return { kind: "refused", status: statusOf(undefined, state) };
        }, CTX);
        if (outcome.kind === "wait") {
          await settled(rt, outcome.taskId, "retry");
          continue;
        }

        switch (outcome.kind) {
          case "unknown":
            throw new CoreError("unknown_ticket", `retry: no Ticket ${ticketId}`);
          case "stopped":
            throw new CoreError("ticket_stopped", `retry: Ticket ${ticketId} was stopped and never resumes`);
          case "refused":
            return { result: "not_retryable", ticketId, status: outcome.status };
          case "repeat":
            return { result: "retried", ticketId, assignment: outcome.number };
          case "period":
            await rt.failpoint("retry.after-commit");
            if (outcome.left && rt.executors.of(outcome.left.input)?.extension !== rt.executors.of({ executor: requested })?.extension) {
              await extensionStop(rt, { ticketId, taskId: outcome.left.taskId, input: outcome.left.input }, outcome.left.lane as ConversationId | null);
            }
            return { result: "retried", ticketId, assignment: outcome.number };
        }
      }
    });
    span.setAttributes({ result: result.result });
    return result;
  });
}
