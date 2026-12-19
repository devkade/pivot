// Taking a person's message back before the conversation places it. Two conversations take a message: Main holds it as a
// submission (the relay `receive` admitted), a Ticket's Executor holds it as a delivery. This module asks the one that
// holds it to withdraw it, and says what happened; it never hides a row the conversation has already placed.
//
// The answer a caller acts on: `withdrawn` (the message will never run), `placed` (the conversation already read it into a
// run, so it cannot be taken back), `settled` (its run finished), `unknown` (nothing of this message is waiting here).

import type { SubmissionId } from "@earendil-works/pi-durable";
import { CTX } from "./ctx.ts";
import { TicketStateDoc, TriggerDoc } from "./docs.ts";
import { CoreError } from "./errors.ts";
import type { EntryId } from "@pivot/extension-api";
import { restoreMainAnswers } from "./main-questions.ts";
import { triggerKeyOf, triggerRefOf } from "./ids.ts";
import type { Runtime } from "./runtime-context.ts";
import { restoreAnswers } from "./questions.ts";
import { findTicketIn, isEnded } from "./ticket-lookup.ts";

import type { WithdrawInput, WithdrawResult } from "./api.ts";

/** Withdraws one queued submission without interrupting the active turn. */
export async function withdraw(rt: Runtime, input: WithdrawInput): Promise<WithdrawResult> {
  const key = triggerKeyOf({ entry: input.source.entry as EntryId }, input.triggerId);
  return input.conversation === "main" ? withdrawFromMain(rt, key) : withdrawFromTicket(rt, input.conversation.ticketId, key);
}

/** Main: the relay admission named on the Trigger. A withdrawn message stays withdrawn, so a reconnect's retry cannot bring it back. */
async function withdrawFromMain(rt: Runtime, key: string): Promise<WithdrawResult> {
  const held = await rt.harness.commit(async (tx) => {
    const doc = await tx.doc(TriggerDoc, key, null);
    if (doc === null) return { result: "unknown" as const };
    if (doc.withdrawn === true) return { result: "withdrawn" as const };
    if (doc.mainSubmissionId === undefined) return { result: "unknown" as const };
    if (doc.disposition !== null && doc.disposition.kind !== "main-session") return { result: "unknown" as const };
    return { result: "held" as const, id: doc.mainSubmissionId };
  }, CTX);
  if (held.result !== "held") return { result: held.result };
  const aborted = await rt.harness.abortSubmission(held.id as SubmissionId, CTX, rt.root.id);
  if (aborted === "already_placed") return { result: "placed" };
  if (aborted === "settled") return { result: "settled" };
  if (aborted === "not_found") return { result: "unknown" };
  await rt.harness.commit(async (tx) => {
    const doc = await tx.doc(TriggerDoc, key, null);
    if (!doc || doc.withdrawn) return;
    doc.withdrawn = true;
    if (doc.mainQuestions?.answered.length) await restoreMainAnswers(tx, rt, doc.mainQuestions.answered, triggerRefOf(doc.source, doc.triggerId));
  }, CTX);
  return { result: "withdrawn" };
}

/**
 * A Ticket's Executor: the delivery this message was recorded as, withdrawn by the Executor that holds it. The ledger entry
 * keeps the withdrawal, so a restart re-drives neither the hand-over nor the run.
 */
async function withdrawFromTicket(rt: Runtime, ticketId: string, key: string): Promise<WithdrawResult> {
  return rt.lock(ticketId, async (): Promise<WithdrawResult> => {
    const held = await rt.harness.commit(async (tx) => {
      const record = await findTicketIn(tx, ticketId);
      if (!record) throw new CoreError("unknown_ticket", `withdraw: no Ticket ${ticketId}`);
      if (isEnded(record)) return { task: record.id, cancelled: false, id: undefined };
      const state = await tx.doc(TicketStateDoc, record.id);
      const entry = state.deliveries.find((item) => item.key === `trigger:${key}`);
      return { task: record.id, cancelled: entry?.cancelled, id: entry?.submissionId };
    }, CTX);
    if (held.cancelled) return { result: "withdrawn" };
    if (held.id === undefined) return { result: "unknown" };
    const result = await rt.harness.abortSubmission(held.id as SubmissionId, CTX);
    if (result === "already_placed") return { result: "placed" };
    if (result === "settled") return { result: "settled" };
    if (result === "not_found") return { result: "unknown" };
    await rt.harness.commit(async (tx) => {
      const record = await findTicketIn(tx, ticketId);
      if (!record || record.id !== held.task || isEnded(record)) return;
      const state = await tx.doc(TicketStateDoc, held.task);
      const entry = state.deliveries.find(item => item.key === `trigger:${key}` && item.submissionId === held.id);
      if (!entry) return;
      entry.cancelled = true;
      if (!entry.answers?.length || state.stopping || state.result || !state.attention) return;
      const trigger = await tx.doc(TriggerDoc, key, null);
      restoreAnswers(state.attention, entry.answers, triggerRefOf(trigger.source, trigger.triggerId));
    }, CTX);
    return { result: "withdrawn" };
  });
}
