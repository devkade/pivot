import type { ConversationId, TaskId, Tx } from "@earendil-works/pi-durable";
import type { RetryInput, RetryResult, TicketStatus } from "./api.ts";
import { applyDelivery, statusOf } from "./attention.ts";
import { reportSessionLimit, startRetry } from "./assignment.ts";
import { CTX } from "./ctx.ts";
import { REPORT_SEQ_STRIDE } from "./deliver.ts";
import { AssignmentCountDoc, TicketStateDoc, type TicketStateValue } from "./docs.ts";
import { CoreError } from "./errors.ts";
import { reserveSessionIn, type SessionAdmission, type SessionLimit } from "./executor-sessions.ts";
import { retryFaultText, retrySwitchText, retryText, startBriefText, SWITCHED_RESULT_TEXT } from "./messages.ts";
import type { Runtime } from "./runtime-context.ts";
import { extensionStop } from "./stop.ts";
import { checkpointOf, endedOf, inputOf, laneIn, periodsIn, resultOf, type TicketRecord } from "./ticket-lookup.ts";
import type { TicketInput } from "./ticket-types.ts";

type Outcome =
  | { readonly kind: "unknown" }
  | { readonly kind: "stopped" }
  | { readonly kind: "refused"; readonly status: TicketStatus }
  | { readonly kind: "repeat"; readonly number: number }
  | { readonly kind: "capacity"; readonly executor: SessionLimit }
  | { readonly kind: "missing_executor" }
  | {
      readonly kind: "period";
      readonly number: number;
      // The open period a switch ended: its latch is aborted so it settles, and its Executor is told to stop.
      readonly ended?: { readonly taskId: number; readonly latch: number; readonly input: TicketInput; readonly lane: number | null };
    }
  | {
      readonly kind: "open";
      readonly entry: { readonly number: number; readonly text: string };
      readonly input: TicketInput;
      readonly lane: number | null;
      readonly session: Extract<SessionAdmission, { kind: "admitted" }>;
    };

async function recordRetry(
  rt: Runtime,
  tx: Tx,
  period: TicketRecord,
  input: TicketInput,
  state: TicketStateValue,
  report: NonNullable<TicketStateValue["latestReport"]>,
): Promise<Outcome> {
  const last = state.retries?.at(-1);
  if (last && last.afterReportSeq === state.reportSeq) return { kind: "repeat", number: last.number };

  // A repeated capacity refusal can leave reportSeq unchanged, so record only retries admitted to start.
  const executor = rt.executors.of(input);
  if (!executor) return { kind: "missing_executor" };
  const session = await reserveSessionIn(rt, tx, executor, input.ticketId);
  if (session.kind === "full") return { kind: "capacity", executor };

  const entry = { number: input.base + state.assignments + 1, text: retryText(report) };
  state.assignments += 1;
  // A retry is a new Assignment, so the heartbeat clock (S10) starts again.
  state.assignmentStartedAt = rt.now();
  state.retries ??= [];
  state.retries.push({ ...entry, at: rt.now(), afterReportSeq: state.reportSeq });
  (await tx.doc(AssignmentCountDoc, input.ticketId, null)).latest = entry.number;
  applyDelivery(state);
  return { kind: "open", entry, input, lane: await laneIn(tx, period), session };
}

export function retry(rt: Runtime, input: RetryInput): Promise<RetryResult> {
  const ticketId: unknown = input?.ticketId;
  if (typeof ticketId !== "string" || ticketId === "") throw new CoreError("invalid_input", "retry: a ticketId is required");
  const requested = input.executor === undefined ? undefined : rt.executors.choose(input.executor, "retry");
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
        const switching = requested !== undefined && requested !== rt.executors.idOf(previous);
        const executorField = requested === undefined ? {} : { executor: requested };

        if (ended === "faulted") {
          // A switch starts a fresh Executor conversation: the old one was set up for the other Executor's profile.
          const lane = switching ? null : await laneIn(tx, latest);
          const counter = await tx.doc(AssignmentCountDoc, ticketId, null);
          const base = Math.max(previous.base + (resultOf(latest)?.assignments ?? 1), counter.latest);
          const taskId = await tx.createTask(
            rt.ticketTask,
            {
              ...previous,
              ...executorField,
              prev: latest.id as number,
              lane,
              base,
              resume: null,
              retry: { text: switching ? retrySwitchText(startBriefText(previous), undefined) : retryFaultText(), after: "faulted" },
            },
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
        if (switching) {
          // The open period cannot change Executor, so it ends as dropped and a new period starts on the requested one.
          const checkpoint = checkpointOf(latest);
          if (checkpoint?.phase !== "settle") return { kind: "refused", status: statusOf(undefined, state) };
          const lane = await laneIn(tx, latest);
          const counter = await tx.doc(AssignmentCountDoc, ticketId, null);
          const base = Math.max(previous.base + state.assignments, counter.latest);
          state.result = { state: "dropped", text: SWITCHED_RESULT_TEXT, evidence: null, at: rt.now() };
          const taskId = await tx.createTask(
            rt.ticketTask,
            {
              ...previous,
              ...executorField,
              prev: latest.id as number,
              lane: null,
              base,
              resume: null,
              retry: { text: retrySwitchText(startBriefText(previous), state.latestReport.text), after: "failed" },
            },
            { ownership: { kind: "conversation" }, conversationId: rt.root.id, background: true },
          );
          (await tx.doc(TicketStateDoc, taskId)).reportSeq = periods.length * REPORT_SEQ_STRIDE;
          counter.latest = base + 1;
          return { kind: "period", number: base + 1, ended: { taskId: latest.id as number, latch: checkpoint.latch, input: previous, lane } };
        }
        return recordRetry(rt, tx, latest, previous, state, state.latestReport);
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
        case "capacity":
          await reportSessionLimit(rt, ticketId, outcome.executor);
          throw new CoreError("unavailable", `retry: the Executor "${outcome.executor.id}" is at capacity`);
        case "missing_executor":
          throw new CoreError("unavailable", "retry: the Ticket's Executor is not available");
        case "period":
          await rt.failpoint("retry.after-commit");
          if (outcome.ended) {
            await rt.harness.abortTask(outcome.ended.latch as TaskId, CTX);
            const stays = rt.executors.of(outcome.ended.input)?.extension === rt.executors.of({ executor: requested })?.extension;
            if (!stays) await extensionStop(rt, { ticketId, taskId: outcome.ended.taskId, input: outcome.ended.input }, (outcome.ended.lane ?? null) as ConversationId | null);
          }
          return { result: "retried", ticketId, assignment: outcome.number };
        case "open":
          await rt.failpoint("retry.after-commit");
          await startRetry(rt, outcome.input, outcome.entry, (outcome.lane ?? undefined) as ConversationId | undefined, (error) => rt.reportExtension(error), outcome.session);
          await rt.failpoint("retry.after-handoff");
          return { result: "retried", ticketId, assignment: outcome.entry.number };
      }
    });
    span.setAttributes({ result: result.result });
    return result;
  });
}
