import type { ConversationId, SubmissionId, TaskId, Tx } from "@earendil-works/pi-durable";
import { cardMarker, type ExecutorInput, type Trigger } from "@pivot/extension-api";
import type { DeliverInput, DeliverResult } from "./api.ts";
import { MAX_IDS, openQuestions } from "./questions.ts";
import { applyAnswers, applyDelivery } from "./attention.ts";
import { attachableOf } from "./candidates.ts";
import { parseInterviewReply, renderOpenQuestionsText, resolveInterviewReply } from "./interview-surface.ts";
import { triggerFromState } from "./trigger-state.ts";
import { CTX } from "./ctx.ts";
import { OutboxDoc, ReceiptDoc, ThreadDoc, TicketRecordDoc, TicketStateDoc, TicketThreadsDoc, TriggerDoc, type DeliveryLedgerEntry, type TriggerState, threadChannelOf } from "./docs.ts";
import { CoreError } from "./errors.ts";
import { executorContextFor } from "./executor-context.ts";
import { replyMessageId, threadDocKeyOf, triggerKeyOf, triggerRefOf } from "./ids.ts";
import { executorInput } from "./executor-images.ts";
import { modeFor, whenBusyOf } from "./input-mode.ts";
import { type DeliveryContext, type ResumedAfter, answerText, deliveryText, mainNoteText, mainResumeText, openQuestionsLine, resumeText } from "./messages.ts";
import { deliverReceipt } from "./outbox.ts";
import { createNextPeriod } from "./period.ts";
import { placeDelivered } from "./place.ts";
import type { Runtime } from "./runtime-context.ts";
import { checkpointOf, endedOf, findTicketIn, inputOf, isEnded, laneIn } from "./ticket-lookup.ts";

const RESUME_WAIT_MS = 30_000;

const nonEmpty = (value: unknown): value is string => typeof value === "string" && value !== "";

/** How a verified owner's numbered chat reply resolves against the card that is open now. */
export type CardReplyPlan =
  | {
      readonly kind: "answer";
      readonly ticketId: string;
      readonly questionIds: readonly string[];
      readonly answerText: string;
      readonly pv: number;
    }
  | { readonly kind: "stale"; readonly ticketId: string; readonly notice: string; readonly pv: number };

/**
 * Resolve a Source's verified card-reply candidate without writing anything. Strict grammar, one open question at a
 * time, and the card generation (`pv`) are core rules:
 * - no grammar match or no open question: ordinary message (`undefined`);
 * - generation differs from the card open now: `stale`, closing nothing and naming the current open card;
 * - more than one open question (ambiguous numbering): ordinary message (`undefined`).
 */
export async function planCardReply(tx: Tx, trigger: Trigger): Promise<CardReplyPlan | undefined> {
  const reply = trigger.cardReply;
  if (reply === undefined) return undefined;
  if (parseInterviewReply(trigger.text) === undefined) return undefined;
  const record = await findTicketIn(tx, reply.ticketId);
  if (!record || isEnded(record)) return undefined;
  const state = await tx.doc(TicketStateDoc, record.id as TaskId);
  if (state.result !== null || state.stopping === true) return undefined;
  const open = openQuestions(state);
  if (open.length === 0) return undefined;
  const current = Math.max(...open.map((item) => item.surfaceSeq ?? item.seq));
  if (reply.pv !== current) {
    const ordered = [...open].sort((a, b) => a.seq - b.seq);
    const cards = renderOpenQuestionsText(
      ordered.map((item) => ({
        id: item.id,
        text: item.text,
        ...(item.kind === undefined ? {} : { kind: item.kind }),
        ...(item.options === undefined ? {} : { options: item.options }),
      })),
      { ko: true },
    );
    const summary = cards.text.replace(/\s+/g, " ").trim();
    const marker = /^[^\s[\]:]+$/.test(reply.ticketId) ? `\n${cardMarker(reply.ticketId, current)}` : "";
    return {
      kind: "stale",
      ticketId: reply.ticketId,
      pv: current,
      notice: `그 카드는 바뀌었습니다 — 지금 열려 있는 질문: ${summary}${marker}`,
    };
  }
  if (open.length !== 1) return undefined;
  const question = open[0]!;
  const resolved = resolveInterviewReply(
    {
      id: question.id,
      text: question.text,
      ...(question.kind === undefined ? {} : { kind: question.kind }),
      ...(question.number === undefined ? {} : { number: question.number }),
      ...(question.options === undefined ? {} : { options: question.options }),
    },
    trigger.text,
  );
  if (resolved === undefined) return undefined;
  return { kind: "answer", ticketId: reply.ticketId, questionIds: [resolved.questionId], answerText: resolved.answerText, pv: current };
}

type InternalDeliverInput = DeliverInput & {
  /** The resolved answer text (the numbered reply resolved to a choice key and optional comment). */
  readonly answerText?: string;
  /** The card generation the deterministic reply answered; verified again in the delivery commit. */
  readonly cardPv?: number;
};

type Step =
  | { readonly kind: "wait"; readonly taskId: number }
  | { readonly kind: "recorded" | "live" | "resumed"; readonly result: DeliverResult };

function validate(input: DeliverInput): void {
  const note = input?.note;
  const noteOk = typeof note === "object" && note !== null && typeof note.text === "string" && note.text.trim() !== "" && nonEmpty(note.key);
  const triggerOk = nonEmpty(input?.source?.entry) && nonEmpty(input?.triggerId);
  if (typeof input !== "object" || input === null || !nonEmpty(input.ticketId) || noteOk === triggerOk || (note !== undefined && !noteOk)) {
    throw new CoreError("invalid_input", "deliver: ticketId and either a received Trigger (source and triggerId) or Main's own note (note.text and note.key) are required");
  }
  if (noteOk) {
    // Main's own note is the message: what rides on a person's Trigger (its thread, its answers, a quote, Main's reading
    // of it) belongs to a message that came from somewhere else.
    if (input.attachThread !== undefined || input.answers !== undefined || input.pointsAt !== undefined || input.context !== undefined) {
      throw new CoreError("invalid_input", "deliver: Main's own note is the message itself; attachThread, answers, pointsAt and context go with a Trigger");
    }
    return;
  }
  if (input.attachThread !== undefined && typeof input.attachThread !== "boolean") {
    throw new CoreError("invalid_input", "deliver: attachThread must be a boolean");
  }
  if (input.context !== undefined && typeof input.context !== "string") throw new CoreError("invalid_input", "deliver: context must be text");
  const pointsAt: unknown = input.pointsAt;
  if (pointsAt !== undefined) {
    const ref = pointsAt as DeliverInput["pointsAt"];
    if (typeof pointsAt !== "object" || pointsAt === null || !nonEmpty(ref?.source?.entry) || !nonEmpty(ref?.triggerId)) {
      throw new CoreError("invalid_input", "deliver: pointsAt must name a received message (source and triggerId)");
    }
    if (ref.source.entry === input.source?.entry && ref.triggerId === input.triggerId) {
      throw new CoreError("invalid_input", "deliver: pointsAt must name an earlier message, not the one being delivered");
    }
  }
  const answers: unknown = input.answers;
  if (answers === undefined) return;
  if (!Array.isArray(answers) || answers.length === 0 || answers.length > MAX_IDS || answers.some((id) => !nonEmpty(id)) || new Set(answers).size !== answers.length) {
    throw new CoreError("invalid_input", `deliver: answers must be 1 to ${MAX_IDS} distinct question ids`);
  }
}

// Main's additions to a delivery: what the Executor reads (`extra`) and what the records keep (`record`, the triggerRef
// rather than a copy of the quoted text). Both are empty when Main added nothing, so the delivery renders as before.
function contextOf(input: DeliverInput, pointed: TriggerState | undefined): { extra: DeliveryContext; record: { context?: string; pointsAt?: string } } {
  const context = input.context?.trim() || undefined;
  const withContext = context === undefined ? {} : { context };
  return {
    extra: { ...withContext, ...(pointed === undefined ? {} : { pointsAt: triggerFromState(pointed) }) },
    record: { ...withContext, ...(input.pointsAt === undefined ? {} : { pointsAt: triggerRefOf(input.pointsAt.source, input.pointsAt.triggerId) }) },
  };
}

// The pointed-at message is quoted from its own record, so what the Executor reads is what the person wrote there.
async function pointedIn(tx: Tx, input: DeliverInput): Promise<TriggerState | undefined> {
  if (input.pointsAt === undefined) return undefined;
  const pointed = await tx.doc(TriggerDoc, triggerKeyOf(input.pointsAt.source, input.pointsAt.triggerId), null);
  if (!pointed.received) throw new CoreError("invalid_input", "deliver: pointsAt names a message that was never received");
  return pointed;
}

// A receive retry can use the Trigger's ledger to distinguish an owned delivery from an unrecorded one.
export async function deliverLanded(rt: Runtime, triggerKey: string, ticketId: string): Promise<DeliverResult["result"] | undefined> {
  const after = await rt.harness.snapshot(TriggerDoc, triggerKey, CTX);
  return (after?.delivered ?? []).find((entry) => entry.ticketId === ticketId)?.result;
}

const HANDOFF_FAILURE = "The Executor could not confirm receipt of this follow-up. It was recorded and can be retried.";

async function noticeHandoffFailure(rt: Runtime, ticketId: string, entry: { readonly key: string; readonly threadKey: string }): Promise<void> {
  const key = `delivery-fault:${ticketId}:${entry.key}`;
  const messageId = replyMessageId(key);
  const pending = await rt.harness.commit(async (tx) => {
    const thread = await tx.doc(ThreadDoc, threadDocKeyOf(entry.threadKey), null);
    if (!rt.channel(threadChannelOf(thread))) {
      if (!(await tx.submissionByRequest(rt.root.id, key))) {
        await rt.root.admit(tx, {
          type: "input", content: `[ticket ${ticketId}] ${HANDOFF_FAILURE} Answer this in plain text.`, requestId: key,
          whenBusy: "followUp", onAbort: "keep", entry: { kind: "pivot.fault", data: { ticketId, startThread: entry.threadKey } },
        });
      }
      return false;
    }
    const receipt = await tx.doc(ReceiptDoc, messageId, null);
    if (receipt.threadKey !== "") return receipt.status === "pending";
    const now = rt.now();
    Object.assign(receipt, { threadKey: entry.threadKey, text: HANDOFF_FAILURE, key, createdAt: now, updatedAt: now });
    (await tx.doc(OutboxDoc)).pending.push(messageId);
    return true;
  }, CTX);
  if (pending) void deliverReceipt(rt, messageId).catch(rt.reportExtension);
}

const JOB_END_PREFIX = "job:";

/** Whether a ledger key names one job's end (`job-task.ts`), the kind of entry a later job's end can join. */
const isJobEnd = (key: string): boolean => key.startsWith(JOB_END_PREFIX);

/**
 * Whether a job's end is still waiting to be delivered to the Executor's conversation: recorded and never handed over yet,
 * or handed and its Durable submission still queued in the conversation's inbox (not placed in the transcript). A
 * submission that is placed or answered, an entry from before the `handed` field, and an Executor the core cannot inspect
 * are read (or may be read) already: never fold them.
 */
async function stillWaiting(tx: Tx, entry: DeliveryLedgerEntry): Promise<boolean> {
  if (entry.handed === false) return true;
  if (entry.handed !== true || entry.submissionId === undefined) return false;
  return (await tx.submission(entry.submissionId as SubmissionId))?.status === "queued";
}

// Recorded before the hand-over, so a job's end arriving meanwhile is not folded into a delivery the Executor may already
// hold (`stillWaiting`).
async function markHanded(rt: Runtime, taskId: number, key: string): Promise<void> {
  await rt.harness.commit(async (tx) => {
    const entry = (await tx.doc(TicketStateDoc, taskId as TaskId)).deliveries?.find((item) => item.key === key);
    if (entry !== undefined) entry.handed = true;
  }, CTX);
}

type JobBatch = { readonly keys: readonly string[]; readonly text?: string };

/**
 * The message one job's end is delivered as: the job's own end, then the earlier job ends folded into it (`prev`) whose
 * submission is still waiting for the Executor's next boundary, or was withdrawn before it was placed. The walk stops at
 * the first one the model already has: its submission carried every older entry too, so nothing before it is repeated.
 * A head whose own key already has a submission is in the conversation and has nothing to deliver. `keys` names every
 * entry the batch accounts for, so the caller marks all of them driven.
 */
async function jobBatchOf(rt: Runtime, ledger: readonly DeliveryLedgerEntry[], head: DeliveryLedgerEntry): Promise<JobBatch> {
  const chain: DeliveryLedgerEntry[] = [head];
  for (let prev = head.prev; prev !== undefined; ) {
    const entry = ledger.find((item) => item.key === prev);
    if (entry === undefined) break;
    chain.push(entry);
    prev = entry.prev;
  }
  const keys = chain.map((entry) => entry.key);
  if (head.submissionId !== undefined && (await rt.harness.submission(head.submissionId as SubmissionId, CTX)) !== undefined) return { keys };
  const texts: string[] = [head.text];
  for (const entry of chain.slice(1)) {
    // Recorded and never handed over. An entry from before the `handed` field cannot say, so it is left out.
    if (entry.handed === false) {
      texts.push(entry.text);
      continue;
    }
    // Handed over to an Executor whose conversation the core cannot inspect: it may be reading the text already.
    if (entry.handed !== true || entry.submissionId === undefined) break;
    const submission = await rt.harness.submission(entry.submissionId as SubmissionId, CTX);
    if (submission === undefined) {
      texts.push(entry.text);
      continue;
    }
    const status = await submission.status(CTX);
    if (status.status === "queued") {
      // Still waiting for the Executor's next boundary: take it back, so this one message carries both job ends.
      if ((await submission.abort(CTX)) !== "aborted") break;
      texts.push(entry.text);
      continue;
    }
    // `unanswered`: withdrawn before it reached the transcript, so the model never read it. `placed` or `done`: it did.
    if (status.status !== "unanswered") break;
    texts.push(entry.text);
  }
  return { keys, text: texts.reverse().join("\n\n") };
}

// Hands every ledger entry of the Ticket's open period to the Executor extension, in order, once per open. The caller holds
// `rt.lock(ticketId)`. A period whose Assignment has not reached `extension.start` yet is left alone: the start phase (or
// Recovery) drives the ledger right after `start` returned, so `start` always comes first.
export async function driveDeliveries(rt: Runtime, ticketId: string, period?: TaskId): Promise<void> {
  const open = await rt.harness.commit(async (tx) => {
    const record = await findTicketIn(tx, ticketId);
    if (!record || isEnded(record)) return undefined;
    const checkpoint = checkpointOf(record);
    return { taskId: record.id as number, input: inputOf(record), lane: checkpoint?.phase === "settle" ? checkpoint.lane : null };
  }, CTX);
  if (!open || (period !== undefined && open.taskId !== period) || !rt.started.has(open.taskId)) return;

  const state = await rt.harness.snapshot(TicketStateDoc, open.taskId as TaskId, CTX);
  if (state?.stopping === true || state?.holdsSession === false) return;
  const ledger = state?.deliveries ?? [];
  const pending = ledger.filter((entry) => !entry.cancelled && entry.absorbedInto === undefined && !rt.driven.has(`${open.taskId}:${entry.key}`));
  // A pending entry reaches the Executor from wherever it is, and two paths deliver one: the caller that just recorded it,
  // and Recovery replaying a delivery a crash left. Both come through here, so the place is tried once before any of them,
  // never per caller. The failure line sends the Executor to a `blocked` Report, which keeps the period open and so keeps
  // the retry inside it (place.ts `placeDelivered`); a place already reached moves nothing, and a Ticket with no workspace
  // asks the host for nothing at all.
  if (pending.length > 0 && open.lane !== null) await placeDelivered(rt, open.input, open.lane as ConversationId);
  for (const entry of pending) {
    const executor = rt.executors.of(open.input);
    // A job's end carries the earlier job ends folded into it (#704); the ledger keeps one entry per job, and the delivery
    // marks every entry of the fold driven with its head.
    const batch = isJobEnd(entry.key) ? await jobBatchOf(rt, ledger, entry) : undefined;
    // #695: the hand-over's own record: which delivery reached which Executor with which mode, and the submission the
    // Executor reported back for it (the placement a steer-as-queue investigation asks for).
    await rt.telemetry.startSpan(
      {
        name: "pivot.deliver.handoff",
        attributes: { ticketId, taskId: open.taskId, delivery: entry.key, ...(entry.whenBusy === undefined ? {} : { whenBusy: entry.whenBusy }) },
      },
      async (span) => {
        try {
          if (!executor) throw new CoreError("unavailable", `deliver: the Executor "${rt.executors.idOf(open.input)}" of this Ticket is not available; the delivery waits until it is back`);
          const lane = (open.lane ?? undefined) as ConversationId | undefined;
          let content: ExecutorInput;
          if (batch === undefined) {
            content = entry.images?.length ? await executorInput(rt, open.input, entry.text, entry.images, lane) : entry.text;
          } else {
            // Its submission is already in the Executor's conversation, waiting for the next boundary: nothing to hand over.
            if (batch.text === undefined) return;
            await markHanded(rt, open.taskId, entry.key);
            content = batch.text;
          }
          await executor.extension.deliver(ticketId, content, executorContextFor(rt, open.input, lane), {
            key: entry.key,
            ...(entry.whenBusy === undefined ? {} : { whenBusy: entry.whenBusy }),
          });
          // The Executor extension records the submission it admitted against this delivery (executor-context.ts); read it
          // back for the record, and leave the record without one when the extension reported none.
          const after = await rt.harness.snapshot(TicketStateDoc, open.taskId as TaskId, CTX);
          const submission = after?.deliveries?.find((item) => item.key === entry.key)?.submissionId;
          if (submission !== undefined) span.setAttributes({ submission });
        } catch (error) {
          rt.reportExtension(error);
          await noticeHandoffFailure(rt, ticketId, entry);
          if (error instanceof CoreError) throw error;
          throw new CoreError("unavailable", "deliver: the Executor extension failed", { cause: error });
        }
      },
    );
    for (const key of batch?.keys ?? [entry.key]) rt.driven.add(`${open.taskId}:${key}`);
  }
}

/**
 * Hands a job's end to the Executor of the Ticket that owns the job, the way a person's follow-up is handed over: it is
 * recorded in the open period's delivery ledger under the job's key, then driven like any entry, so a restart that cuts the
 * Executor's run short re-drives it with the same key (the built-in Executor's self-check, and its waits, are in memory).
 * A job's end that arrives while the earlier job's end has not reached the Executor's transcript yet is folded into the
 * later one's delivery (`jobBatchOf`), so one message and one turn carry every job result (#704). The Executor
 * extension's `deliver` joins a run that is still going, else starts the next one. `nobody`: the Ticket ended or is
 * stopping. `later`: its open period has not reached the Executor's `start` since this open (a restart re-drives it), so
 * the caller asks again.
 */
export async function deliverJobEnd(rt: Runtime, ticketId: string, text: string, key: string): Promise<"delivered" | "nobody" | "later"> {
  return rt.lock(ticketId, async () => {
    const recorded = await rt.harness.commit(async (tx) => {
      const record = await findTicketIn(tx, ticketId);
      if (!record || isEnded(record)) return "nobody" as const;
      const state = await tx.doc(TicketStateDoc, record.id as TaskId);
      if (state.stopping === true) return "nobody" as const;
      const input = inputOf(record);
      // An Executor entry that is not available right now (disabled, or still loading) is "later", not a fault: the caller
      // asks again within its own limit, and a Ticket nobody can wake keeps the result in its job record.
      if (checkpointOf(record)?.phase !== "settle" || !rt.started.has(record.id) || !rt.executors.of(input)) return "later" as const;
      state.deliveries ??= [];
      // The thread of the newest delivery, so a Report the job's end brings goes where the Ticket was last spoken to.
      if (!state.deliveries.some((entry) => entry.key === key)) {
        const threadKey = state.deliveries.at(-1)?.threadKey ?? input.resume?.threadKey ?? input.startThread;
        const now = rt.now();
        // A job's end that arrives while the earlier job's end still waits for the Executor's next boundary (or was never
        // handed over) joins that one's delivery: one message, one turn, every job's own result text (#704).
        const waiting = isJobEnd(key)
          ? state.deliveries.findLast((entry) => isJobEnd(entry.key) && entry.absorbedInto === undefined && entry.cancelled !== true)
          : undefined;
        if (waiting !== undefined && (await stillWaiting(tx, waiting))) {
          waiting.absorbedInto = key;
          state.deliveries.push({ key, threadKey, text, at: now, handed: false, prev: waiting.key });
        } else {
          state.deliveries.push({ key, threadKey, text, at: now, handed: false });
        }
      }
      return record.id as number;
    }, CTX);
    if (typeof recorded === "string") return recorded;
    await driveDeliveries(rt, ticketId, recorded as TaskId);
    return rt.driven.has(`${recorded}:${key}`) ? "delivered" : "nobody";
  });
}

export async function settled(rt: Runtime, taskId: number, verb: "deliver" | "retry"): Promise<void> {
  const waiting = rt.harness.waitForTask(taskId as TaskId, CTX);
  waiting.catch(() => undefined);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new CoreError("unavailable", `${verb}: the previous period is still settling; repeat the call`)),
      rt.options.resumeWaitMs ?? RESUME_WAIT_MS,
    );
  });
  try {
    await Promise.race([waiting, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

export function deliver(rt: Runtime, input: InternalDeliverInput): Promise<DeliverResult> {
  validate(input);
  const { ticketId } = input;
  const note = input.note;
  // Main's own note (#692) has no Trigger behind it: its name is the delivery's key, and the Trigger record is read only
  // when a Trigger is what is being delivered.
  const triggerKey = note === undefined ? triggerKeyOf(input.source!, input.triggerId!) : undefined;
  const ledgerKey = note === undefined ? `trigger:${triggerKey}` : `main:${note.key}`;
  // The mode this delivery carries into a run that is going (`whenBusyOf(modeFor(...))` below), recorded on the
  // delivery's own span (#695) beside which message it is.
  const whenBusy = whenBusyOf(modeFor(input.inputMode, rt.options.inputMode));
  return rt.telemetry.startSpan(
    {
      name: "pivot.deliver",
      attributes: { ticketId, delivery: ledgerKey, whenBusy },
    },
    async (span) => {
    let primary: string | undefined;
    // Read before the commit (subscriptions only ever grow), used only when an attach is asked for.
    let pointsAtTicket = false;
    let attachable = false;
    if (note !== undefined) span.setAttributes(rt.observations.content({}, note.text));
    if (note === undefined) {
      const stored = await rt.harness.snapshot(TriggerDoc, triggerKey!, CTX);
      if (!stored?.received) throw new CoreError("unknown_trigger", "deliver: the Trigger was never received");
      span.setAttributes(rt.observations.content({}, stored.text));
      // A Disposition of kind "ticket" names the Ticket the user typed this Trigger into; a call for that same ticketId is the
      // hand-over itself (`receive.ts` drives it through this function), not Main taking owned work, so it still runs.
      const owner = stored.disposition !== null && stored.disposition.kind === "ticket" ? stored.disposition.ticketId : undefined;
      if (owner !== undefined && owner !== ticketId) {
        throw new CoreError("trigger_owned", `deliver: ticket ${owner} already holds this Trigger; only stop_ticket can act on it`);
      }
      primary = stored.threadKeys[0]!;
      if (input.attachThread === true) {
        for (const referenceKey of stored.references ?? []) {
          const thread = await rt.harness.snapshot(ThreadDoc, threadDocKeyOf(referenceKey), CTX);
          if (thread?.subscriptions.some((subscription) => subscription.ticketId === ticketId)) {
            pointsAtTicket = true;
            break;
          }
        }
        // The primary Thread's own channel, not the Trigger source's: a Thread answered elsewhere is a conversation or a
        // stream by that answerer's rules, not the source's.
        const primaryThread = await rt.harness.snapshot(ThreadDoc, threadDocKeyOf(primary), CTX);
        attachable = attachableOf(rt.channel(primaryThread ? threadChannelOf(primaryThread) : stored.source.entry), primary);
      }
    }

    const acknowledged = Promise.withResolvers<DeliverResult>();
    let recorded = false;
    const work = rt.lock(ticketId, async () => {
      await rt.failpoint("deliver.before-commit");

      let step: Step;
      for (;;) {
        step = await rt.telemetry.startSpan({ name: "pivot.deliver.commit", attributes: { ticketId } }, () => rt.harness.commit(async (tx): Promise<Step> => {
          // Read phase: every table read comes before the first write.
          const latest = await findTicketIn(tx, ticketId);
          if (!latest) throw new CoreError("unknown_ticket", `deliver: no Ticket ${ticketId}`);
          const ended = endedOf(latest);
          const lane = ended !== undefined && ended !== "stopped" ? await laneIn(tx, latest) : null;

          const trigger = note === undefined ? await tx.doc(TriggerDoc, triggerKey!, null) : undefined;
          // The Ticket's own record, for a Main note: which notes it already took, across periods.
          const noteRecord = note === undefined ? undefined : await tx.doc(TicketRecordDoc, ticketId, null);
          const pointed = await pointedIn(tx, input);
          if (trigger !== undefined) {
            if (!trigger.received) throw new CoreError("unknown_trigger", "deliver: the Trigger was never received");
            trigger.delivered ??= [];
            const already = trigger.delivered.find((entry) => entry.ticketId === ticketId);
            if (already) {
              return {
                kind: "recorded",
                result: { result: already.result, ticketId, attached: already.attached, ...(already.answers === undefined ? {} : { answered: [...already.answers] }) },
              };
            }
          } else if (note !== undefined) {
            const already = noteRecord!.notes?.[note.key];
            if (already !== undefined) return { kind: "recorded", result: { result: already, ticketId, attached: false } };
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
            if (input.cardPv !== undefined && input.answers.some((id) => {
              const item = open.find((candidate) => candidate.id === id);
              return item !== undefined && (item.surfaceSeq ?? item.seq) !== input.cardPv;
            })) {
              throw new CoreError("invalid_input", "deliver: the question card changed; answer the card that is open now");
            }
          }
          if (state && state.result !== null) return { kind: "wait", taskId: latest.id };

          const startThread = inputOf(latest).startThread;
          // Where the delivery is recorded: the Trigger's own Thread, or the Ticket's own for Main's note, which came
          // through no Thread at all.
          const threadKey = primary ?? startThread;
          const thread = input.attachThread === true && primary !== undefined ? await tx.doc(ThreadDoc, threadDocKeyOf(primary), null) : undefined;
          let attach = false;
          if (thread && !thread.subscriptions.some((subscription) => subscription.ticketId === ticketId)) {
            if (!pointsAtTicket) throw new CoreError("invalid_input", "deliver: the message does not point at this ticket, so its thread cannot be attached");
            if (!attachable) throw new CoreError("invalid_input", "deliver: this thread is a channel stream, not a conversation, and cannot be attached");
            attach = true;
          }

          const now = rt.now();
          const quoted = trigger === undefined ? undefined : triggerFromState(trigger);
          const { extra, record } = contextOf(input, pointed);
          let kind: "live" | "resumed";
          let answered: string[] | undefined;
          if (state) {
            let entryText: string;
            if (note !== undefined) {
              applyDelivery(state);
              const waiting = openQuestions(state);
              entryText = waiting.length === 0 ? mainNoteText(note.key, note.text) : `${mainNoteText(note.key, note.text)}\n${openQuestionsLine(waiting)}`;
            } else if (input.answers !== undefined) {
              const closed = applyAnswers(state, input.answers, now);
              answered = closed.map((item) => item.id);
              const quotedAnswer = quoted !== undefined && input.answerText !== undefined ? { ...quoted, text: input.answerText } : quoted;
              entryText = answerText(quotedAnswer!, closed, extra);
            } else {
              applyDelivery(state);
              const waiting = openQuestions(state);
              entryText = waiting.length === 0 ? deliveryText(quoted!, extra) : `${deliveryText(quoted!, extra)}\n${openQuestionsLine(waiting)}`;
            }
            state.deliveries ??= [];
            state.deliveries.push({
              key: ledgerKey,
              threadKey,
              text: entryText,
              ...(trigger?.images?.length ? { images: trigger.images.map((image) => ({ ...image })) } : {}),
              at: now,
              ...(answered === undefined ? {} : { answers: [...answered] }),
              // The person's own message: this message's choice or `input.mode` as it stands now, read here so a crash's
              // re-drive repeats it.
              whenBusy,
              // Main's own note (`main:…`), so a reader of the ledger can tell the two apart.
              ...(note === undefined ? {} : { main: true as const }),
              ...record,
            });
            kind = "live";
          } else {
            const previous = inputOf(latest);
            const after = ended as ResumedAfter;
            await createNextPeriod(rt, tx, {
              latestTaskId: latest.id,
              previous,
              lane,
              // Main's note reopened a Ticket no Trigger asked for: the resume carries the note and its own time.
              resume: note !== undefined
                ? { main: { key: note.key, at: now }, threadKey: startThread, text: mainResumeText(note.key, note.text, after), after }
                : {
                    source: { entry: trigger!.source.entry },
                    triggerId: trigger!.triggerId,
                    threadKey: primary!,
                    text: resumeText(quoted!, after, extra),
                    ...(trigger!.images?.length ? { images: trigger!.images.map((image) => ({ ...image })) } : {}),
                    after,
                    ...record,
                  },
            });
            kind = "resumed";
          }

          if (trigger !== undefined) {
            trigger.delivered.push({
              ticketId,
              result: kind === "live" ? "delivered" : "resumed",
              attached: attach, at: now,
              ...(answered === undefined ? {} : { answers: [...answered] }),
              ...record,
            });
            const disposition = trigger.disposition;
            if (disposition !== null && disposition.kind === "main-session") {
              disposition.delivered ??= [];
              if (!disposition.delivered.includes(ticketId)) disposition.delivered.push(ticketId);
            }
          } else if (note !== undefined) {
            noteRecord!.ticketId = ticketId;
            noteRecord!.notes = { ...(noteRecord!.notes ?? {}), [note.key]: kind === "live" ? "delivered" : "resumed" };
          }
          if (attach && thread && primary !== undefined) {
            thread.subscriptions.push({ ticketId, kind: "attached", at: now });
            const threads = (await tx.doc(TicketThreadsDoc, ticketId, null)).threads;
            if (threads.length === 0) threads.push({ threadKey: startThread, kind: "start", at: now });
            threads.push({ threadKey: primary, kind: "attached", at: now });
          }
          return {
            kind,
            result: { result: kind === "live" ? "delivered" : "resumed", ticketId, attached: attach, ...(answered === undefined ? {} : { answered }) },
          };
        }, CTX));

        if (step.kind !== "wait") break;
        // Resume must claim a terminal predecessor and its sealed lane in the same commit as the Trigger. Keep the
        // Ticket lock through settlement so a queued stop targets the new period, not the already-decided predecessor.
        const { taskId } = step;
        await rt.telemetry.startSpan({ name: "pivot.deliver.wait", attributes: { ticketId, taskId } }, async () => {
          await settled(rt, taskId, "deliver");
          await rt.failpoint("deliver.after-wait");
        });
      }

      // Handoff keeps its place ahead of stop in the Ticket lock, but cannot change the committed response.
      recorded = true;
      acknowledged.resolve(step.result);
      if (step.kind !== "recorded") {
        // A Trigger has a Disposition to record; Main's own note has no Trigger for one to hang on.
        if (note === undefined) {
          rt.emit({
            kind: "disposition",
            source: { entry: input.source!.entry },
            triggerId: input.triggerId!,
            outcome: step.kind === "resumed" ? "resumed" : "delivered",
            ticketIds: [ticketId],
          });
        }
        await rt.failpoint("deliver.after-commit");
      }
      if (step.result.result === "delivered") {
        await driveDeliveries(rt, ticketId);
        await rt.failpoint("deliver.after-handoff");
      }
    });
    void work.catch((error: unknown) => {
      if (!recorded) acknowledged.reject(error);
      else if (!(error instanceof CoreError)) rt.reportExtension(error);
    });
    const result = await acknowledged.promise;
    span.setAttributes({ result: result.result, attached: result.attached });
    return result;
  },
  );
}
