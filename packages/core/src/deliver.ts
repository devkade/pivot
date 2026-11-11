import type { ConversationId, TaskId } from "@earendil-works/pi-durable";
import type { DeliverInput, DeliverResult } from "./api.ts";
import { MAX_IDS, applyAnswers, applyDelivery, openQuestions } from "./attention.ts";
import { attachableOf } from "./candidates.ts";
import { triggerFromState } from "./create-ticket.ts";
import { CTX } from "./ctx.ts";
import { AssignmentCountDoc, ThreadDoc, TicketStateDoc, TicketThreadsDoc, TriggerDoc } from "./docs.ts";
import { CoreError } from "./errors.ts";
import { executorContextFor } from "./executor-context.ts";
import { threadDocKeyOf, triggerKeyOf } from "./ids.ts";
import { answerText, deliveryText, openQuestionsLine, resumeText } from "./messages.ts";
import type { Runtime } from "./runtime-context.ts";
import { checkpointOf, endedOf, findTicketIn, inputOf, isEnded, laneIn, periodsIn, resultOf } from "./ticket-lookup.ts";
import type { TicketInput } from "./ticket-types.ts";

const RESUME_WAIT_MS = 30_000;

// A Report is relayed under `report:<ticketId>:<reportSeq>` and every period counts from its own document, so a resumed
// period starts its count in a range of its own: its first Report must not dedupe onto an earlier period's relay.
export const REPORT_SEQ_STRIDE = 1_000_000;

const nonEmpty = (value: unknown): value is string => typeof value === "string" && value !== "";

type Step =
  | { readonly kind: "wait"; readonly taskId: number }
  | { readonly kind: "recorded" | "live" | "resumed"; readonly result: DeliverResult };

function validate(input: DeliverInput): void {
  const ok =
    typeof input === "object" &&
    input !== null &&
    nonEmpty(input.ticketId) &&
    nonEmpty(input.source?.extension) &&
    nonEmpty(input.source?.instance) &&
    nonEmpty(input.triggerId) &&
    (input.attachThread === undefined || typeof input.attachThread === "boolean");
  if (!ok) throw new CoreError("invalid_input", "deliver: ticketId, source, triggerId and a boolean attachThread are required");
  const answers: unknown = input.answers;
  if (answers === undefined) return;
  if (!Array.isArray(answers) || answers.length === 0 || answers.length > MAX_IDS || answers.some((id) => !nonEmpty(id)) || new Set(answers).size !== answers.length) {
    throw new CoreError("invalid_input", `deliver: answers must be 1 to ${MAX_IDS} distinct question ids`);
  }
}

// `deliver` commits the Trigger's ledger entry (TriggerDoc.delivered, TicketStateDoc.deliveries) before it ever hands
// the text to the Executor (driveDeliveries below), so a CoreError out of `deliver` can land on either side of that
// commit: a genuine refusal before it (the Ticket never took the hand-over), or an Executor hand-off failure after it
// (the ledger already names the Ticket; only the extension call failed). A caller that reads every CoreError as a refusal
// double-routes an already-committed hand-over back to Main on top of the ledger entry that already owns it (F4c/F4d).
// Re-reading `delivered` tells the two apart: a recorded entry means the commit landed (and says `delivered` or
// `resumed`), so the caller must leave it where it is for the open period's own ledger replay instead of also
// releasing it.
export async function deliverLanded(rt: Runtime, triggerKey: string, ticketId: string): Promise<DeliverResult["result"] | undefined> {
  const after = await rt.harness.snapshot(TriggerDoc, triggerKey, CTX);
  return (after?.delivered ?? []).find((entry) => entry.ticketId === ticketId)?.result;
}

// Hands every ledger entry of the Ticket's open period to the Executor extension, in order, once per open. The caller holds
// `rt.lock(ticketId)`. A period whose Assignment has not reached `extension.start` yet is left alone: the start phase (or
// Recovery) drives the ledger right after `start` returned, so `start` always comes first.
export async function driveDeliveries(rt: Runtime, ticketId: string): Promise<void> {
  const open = await rt.harness.commit(async (tx) => {
    const record = await findTicketIn(tx, ticketId);
    if (!record || isEnded(record)) return undefined;
    const checkpoint = checkpointOf(record);
    return { taskId: record.id as number, input: inputOf(record), lane: checkpoint?.phase === "settle" ? checkpoint.lane : null };
  }, CTX);
  if (!open || !rt.started.has(open.taskId)) return;

  const state = await rt.harness.snapshot(TicketStateDoc, open.taskId as TaskId, CTX);
  if (state?.stopping === true) return;
  for (const entry of state?.deliveries ?? []) {
    const marker = `${open.taskId}:${entry.key}`;
    if (rt.driven.has(marker)) continue;
    const executor = rt.executors.of(open.input);
    if (!executor) {
      throw new CoreError("unavailable", `deliver: the Executor "${rt.executors.idOf(open.input)}" of this Ticket is not available; the delivery waits until it is back`);
    }
    try {
      const lane = (open.lane ?? undefined) as ConversationId | undefined;
      await executor.extension.deliver(ticketId, entry.text, executorContextFor(rt, open.input, lane), { key: entry.key });
    } catch (error) {
      rt.reportExtension(error);
      if (error instanceof CoreError) throw error;
      throw new CoreError("unavailable", `deliver: the Executor extension failed: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
    }
    rt.driven.add(marker);
  }
}

async function settled(rt: Runtime, taskId: number): Promise<void> {
  const waiting = rt.harness.waitForTask(taskId as TaskId, CTX);
  waiting.catch(() => undefined);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new CoreError("unavailable", "deliver: the previous period is still settling; repeat the call")),
      rt.options.resumeWaitMs ?? RESUME_WAIT_MS,
    );
  });
  try {
    await Promise.race([waiting, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

export function deliver(rt: Runtime, input: DeliverInput): Promise<DeliverResult> {
  validate(input);
  const { ticketId } = input;
  const triggerKey = triggerKeyOf(input.source, input.triggerId);
  return rt.telemetry.startSpan({ name: "pivot.deliver", attributes: { ticketId } }, async (span) => {
    const stored = await rt.harness.snapshot(TriggerDoc, triggerKey, CTX);
    if (!stored || !stored.received) throw new CoreError("unknown_trigger", "deliver: the Trigger was never received");
    // A Disposition of kind "ticket" names the one Ticket fan-out handed this Trigger to; a call for that same ticketId is
    // the hand-over itself (`receive.ts` drives it through this function), not Main taking owned work, so it still runs.
    const owner = stored.disposition !== null && stored.disposition.kind === "ticket" ? stored.disposition.ticketId : undefined;
    if (owner !== undefined && owner !== ticketId) {
      throw new CoreError("trigger_owned", `deliver: ticket ${owner} already holds this Trigger (fan-out); only stop_ticket can act on it`);
    }
    const primary = stored.threadKeys[0]!;

    // Read before the commit (subscriptions only ever grow), used only when an attach is asked for.
    let pointsAtTicket = false;
    let attachable = false;
    if (input.attachThread === true) {
      for (const referenceKey of stored.references ?? []) {
        const thread = await rt.harness.snapshot(ThreadDoc, threadDocKeyOf(referenceKey), CTX);
        if (thread?.subscriptions.some((subscription) => subscription.ticketId === ticketId)) {
          pointsAtTicket = true;
          break;
        }
      }
      attachable = attachableOf(rt.messenger(stored.source.extension), primary);
    }

    const result = await rt.lock(ticketId, async () => {
      await rt.failpoint("deliver.before-commit");

      let step: Step;
      for (;;) {
        step = await rt.harness.commit(async (tx): Promise<Step> => {
          // Read phase: every table read comes before the first write.
          const periods = await periodsIn(tx, ticketId);
          const latest = periods.at(-1);
          if (!latest) throw new CoreError("unknown_ticket", `deliver: no Ticket ${ticketId}`);
          const ended = endedOf(latest);
          const lane = ended !== undefined && ended !== "stopped" ? await laneIn(tx, latest) : null;

          const trigger = await tx.doc(TriggerDoc, triggerKey, null);
          if (!trigger.received) throw new CoreError("unknown_trigger", "deliver: the Trigger was never received");
          trigger.delivered ??= [];
          const recorded = trigger.delivered.find((entry) => entry.ticketId === ticketId);
          if (recorded) {
            return {
              kind: "recorded",
              result: { result: recorded.result, ticketId, attached: recorded.attached, ...(recorded.answers === undefined ? {} : { answered: [...recorded.answers] }) },
            };
          }
          if (ended === "stopped") throw new CoreError("ticket_stopped", `deliver: Ticket ${ticketId} was stopped and never resumes`);

          const state = ended === undefined ? await tx.doc(TicketStateDoc, latest.id as TaskId) : undefined;
          if (state?.stopping === true) throw new CoreError("ticket_stopped", `deliver: Ticket ${ticketId} was stopped and never resumes`);
          if (input.answers !== undefined) {
            const open = state && state.result === null ? openQuestions(state) : [];
            const missing = input.answers.find((id) => !open.some((item) => item.id === id));
            if (missing !== undefined) {
              throw new CoreError(
                "invalid_input",
                `deliver: ticket ${ticketId} has no open question ${missing}; deliver without answers if the message is an ordinary follow-up`,
              );
            }
          }
          if (state && state.result !== null) return { kind: "wait", taskId: latest.id };

          const thread = input.attachThread === true ? await tx.doc(ThreadDoc, threadDocKeyOf(primary), null) : undefined;
          let attach = false;
          if (thread && !thread.subscriptions.some((subscription) => subscription.ticketId === ticketId)) {
            if (!pointsAtTicket) throw new CoreError("invalid_input", "deliver: the message does not point at this ticket, so its thread cannot be attached");
            if (!attachable) throw new CoreError("invalid_input", "deliver: this thread is a channel stream, not a conversation, and cannot be attached");
            attach = true;
          }

          const now = rt.now();
          const text = triggerFromState(trigger);
          let kind: "live" | "resumed";
          let answered: string[] | undefined;
          if (state) {
            let entryText: string;
            if (input.answers !== undefined) {
              const closed = applyAnswers(state, input.answers, now);
              answered = closed.map((item) => item.id);
              entryText = answerText(text, closed);
            } else {
              applyDelivery(state);
              const waiting = openQuestions(state);
              entryText = waiting.length === 0 ? deliveryText(text) : `${deliveryText(text)}\n${openQuestionsLine(waiting)}`;
            }
            state.deliveries ??= [];
            state.deliveries.push({
              key: `trigger:${triggerKey}`,
              threadKey: primary,
              text: entryText,
              at: now,
              ...(answered === undefined ? {} : { answers: [...answered] }),
            });
            kind = "live";
            // F3b's reverse index (fanout only): a Trigger Main itself delivered keeps its own agency (create_ticket and
            // deliver never refuse it, fault or not), so only a fan-out hand-over needs a way back once its period's
            // own ledger above is gone; Recovery reads this session-scoped copy for exactly that case.
            if (rt.options.routing?.fanout === true && trigger.disposition !== null && trigger.disposition.kind === "ticket") {
              const pending = (await tx.doc(TicketThreadsDoc, ticketId, null)).pending;
              if (!pending.includes(triggerKey)) pending.push(triggerKey);
            }
          } else {
            const previous = inputOf(latest);
            const after = ended as "completed" | "dropped" | "faulted";
            const earlier = resultOf(latest)?.assignments ?? 1;
            const next: TicketInput = {
              ...previous,
              prev: latest.id as number,
              lane: lane as number | null,
              base: Math.max(previous.base + earlier, (await tx.doc(AssignmentCountDoc, ticketId, null)).latest),
              retry: null,
              resume: {
                source: { extension: trigger.source.extension, instance: trigger.source.instance },
                triggerId: trigger.triggerId,
                threadKey: primary,
                text: resumeText(text, after),
                after,
              },
            };
            const taskId = await tx.createTask(rt.ticketTask, next, {
              ownership: { kind: "conversation" },
              conversationId: rt.root.id,
              background: true,
            });
            (await tx.doc(TicketStateDoc, taskId)).reportSeq = periods.length * REPORT_SEQ_STRIDE;
            kind = "resumed";
          }

          trigger.delivered.push({
            ticketId,
            result: kind === "live" ? "delivered" : "resumed",
            attached: attach,
            ...(answered === undefined ? {} : { answers: [...answered] }),
          });
          const disposition = trigger.disposition;
          if (disposition !== null && disposition.kind === "main-session") {
            disposition.delivered ??= [];
            if (!disposition.delivered.includes(ticketId)) disposition.delivered.push(ticketId);
          }
          if (attach && thread) {
            thread.subscriptions.push({ ticketId, kind: "attached", at: now });
            const threads = (await tx.doc(TicketThreadsDoc, ticketId, null)).threads;
            if (threads.length === 0) threads.push({ threadKey: inputOf(latest).startThread, kind: "start", at: now });
            threads.push({ threadKey: primary, kind: "attached", at: now });
          }
          return {
            kind,
            result: { result: kind === "live" ? "delivered" : "resumed", ticketId, attached: attach, ...(answered === undefined ? {} : { answered }) },
          };
        }, CTX);

        if (step.kind !== "wait") break;
        await settled(rt, step.taskId);
        await rt.failpoint("deliver.after-wait");
      }

      if (step.kind !== "recorded") {
        rt.emit({
          kind: "disposition",
          source: { extension: input.source.extension, instance: input.source.instance },
          triggerId: input.triggerId,
          outcome: step.kind === "resumed" ? "resumed" : "delivered",
          ticketIds: [ticketId],
        });
        await rt.failpoint("deliver.after-commit");
      }
      if (step.result.result === "delivered") {
        await driveDeliveries(rt, ticketId);
        await rt.failpoint("deliver.after-handoff");
      }
      return step.result;
    });
    span.setAttributes({ result: result.result, attached: result.attached });
    return result;
  });
}
