import type { ConversationId, TaskId } from "@earendil-works/pi-durable";
import type { RetryInput, RetryResult, TicketStatus } from "./api.ts";
import { applyDelivery, statusOf } from "./attention.ts";
import { startRetry } from "./assignment.ts";
import { CTX } from "./ctx.ts";
import { REPORT_SEQ_STRIDE } from "./deliver.ts";
import { AssignmentCountDoc, TicketStateDoc } from "./docs.ts";
import { CoreError } from "./errors.ts";
import { retryFaultText, retryText } from "./messages.ts";
import type { Runtime } from "./runtime-context.ts";
import { endedOf, inputOf, laneIn, periodsIn, resultOf } from "./ticket-lookup.ts";
import type { TicketInput } from "./ticket-types.ts";

type Outcome =
  | { readonly kind: "unknown" }
  | { readonly kind: "stopped" }
  | { readonly kind: "refused"; readonly status: TicketStatus }
  | { readonly kind: "repeat"; readonly number: number }
  | { readonly kind: "period"; readonly number: number }
  | {
      readonly kind: "open";
      readonly entry: { readonly number: number; readonly text: string };
      readonly input: TicketInput;
      readonly lane: number | null;
    };

export function retry(rt: Runtime, input: RetryInput): Promise<RetryResult> {
  const ticketId: unknown = input?.ticketId;
  if (typeof ticketId !== "string" || ticketId === "") throw new CoreError("invalid_input", "retry: a ticketId is required");
  return rt.telemetry.startSpan({ name: "pivot.retry", attributes: { ticketId } }, async (span) => {
    const result = await rt.lock(ticketId, async (): Promise<RetryResult> => {
      await rt.failpoint("retry.before-commit");

      const outcome = await rt.harness.commit(async (tx): Promise<Outcome> => {
        const periods = await periodsIn(tx, ticketId);
        const latest = periods.at(-1);
        if (!latest) return { kind: "unknown" };
        const ended = endedOf(latest);
        if (ended === "stopped") return { kind: "stopped" };
        const previous = inputOf(latest);

        if (ended === "faulted") {
          const lane = await laneIn(tx, latest);
          const counter = await tx.doc(AssignmentCountDoc, ticketId, null);
          const base = Math.max(previous.base + (resultOf(latest)?.assignments ?? 1), counter.latest);
          const taskId = await tx.createTask(
            rt.ticketTask,
            { ...previous, prev: latest.id as number, lane, base, resume: null, retry: { text: retryFaultText(), after: "faulted" } },
            { ownership: { kind: "conversation" }, conversationId: rt.root.id, background: true },
          );
          (await tx.doc(TicketStateDoc, taskId)).reportSeq = periods.length * REPORT_SEQ_STRIDE;
          counter.latest = base + 1;
          return { kind: "period", number: base + 1 };
        }
        if (ended !== undefined) return { kind: "refused", status: ended };

        const state = await tx.doc(TicketStateDoc, latest.id as TaskId);
        if (state.stopping === true) return { kind: "stopped" };
        if (state.result !== null) return { kind: "refused", status: statusOf(undefined, state) };

        if (state.latestReport?.state !== "failed") {
          const fresh = previous.retry && state.latestReport === null && (state.retries ?? []).length === 0;
          return fresh ? { kind: "repeat", number: previous.base + 1 } : { kind: "refused", status: statusOf(undefined, state) };
        }
        const last = state.retries?.at(-1);
        if (last && last.afterReportSeq === state.reportSeq) return { kind: "repeat", number: last.number };

        const entry = { number: previous.base + state.assignments + 1, text: retryText(state.latestReport) };
        state.assignments += 1;
        (state.retries ??= []).push({ ...entry, at: rt.now(), afterReportSeq: state.reportSeq });
        (await tx.doc(AssignmentCountDoc, ticketId, null)).latest = entry.number;
        applyDelivery(state);
        return { kind: "open", entry, input: previous, lane: await laneIn(tx, latest) };
      }, CTX);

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
          return { result: "retried", ticketId, assignment: outcome.number };
        case "open":
          await rt.failpoint("retry.after-commit");
          await startRetry(rt, outcome.input, outcome.entry, (outcome.lane ?? undefined) as ConversationId | undefined, (error) => rt.reportExtension(error));
          await rt.failpoint("retry.after-handoff");
          return { result: "retried", ticketId, assignment: outcome.entry.number };
      }
    });
    span.setAttributes({ result: result.result });
    return result;
  });
}
