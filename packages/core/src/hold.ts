import type { TaskId, Tx } from "@earendil-works/pi-durable";
import { CTX } from "./ctx.ts";
import { TicketRecordDoc, type TicketRecordValue } from "./docs.ts";
import type { ResumedAfter } from "./messages.ts";
import { createNextPeriod } from "./period.ts";
import { goalMentionsBrief } from "./plan.ts";
import type { Runtime } from "./runtime-context.ts";
import { endedOf, inputOf, resumableAfter, type TicketRecord } from "./ticket-lookup.ts";

/**
 * Opens the next Assignment a held Resume waited for, once the Ticket's approved card promises what the message asked, and
 * only when the current period ended: an open Assignment owns the Ticket until its own Report, so a held message waits.
 * Callers run it in the transaction that also confirms the card that covers it, so the approval and its consumption are
 * one durable fact; a mismatch or an open period keeps the queue and returns false.
 */
export async function consumeHeldIn(rt: Runtime, tx: Tx, record: TicketRecordValue, latest: TicketRecord | undefined): Promise<boolean> {
  const held = record.heldDeliveries ?? [];
  const card = record.plan;
  if (record.ticketId === "" || card === undefined || card.state !== "approved") return false;
  if (latest === undefined || !resumableAfter(endedOf(latest))) return false;
  // The oldest message the approved card promises resumes now; the others keep their place for a later revision.
  const at = held.findIndex((entry) => goalMentionsBrief(card.goal, entry.triggerText));
  if (at < 0) return false;
  const nextHeld = held[at];
  if (nextHeld === undefined) return false;
  record.heldDeliveries = held.filter((_, index) => index !== at);
  await createNextPeriod(rt, tx, {
    latestTaskId: record.latestTaskId as TaskId,
    previous: inputOf(latest),
    lane: nextHeld.lane,
    resume: {
      source: { entry: nextHeld.source.entry as never },
      triggerId: nextHeld.triggerId,
      threadKey: nextHeld.threadKey,
      text: nextHeld.text,
      after: nextHeld.after as ResumedAfter,
      ...(nextHeld.context === undefined ? {} : { context: nextHeld.context }),
      ...(nextHeld.pointsAt === undefined ? {} : { pointsAt: nextHeld.pointsAt }),
    },
  });
  return true;
}

/**
 * The boot reconcile: a Ticket that keeps a held Resume its approved card covers, with no period running, gets it now.
 * The approval transaction consumes as part of itself, so this path exists for what an older build left and for a
 * message that arrived held after the last approval.
 */
export async function resumeHeld(rt: Runtime, ticketId: string): Promise<void> {
  await rt.lock(ticketId, () =>
    rt.harness.commit(async (tx) => {
      const record = await tx.doc(TicketRecordDoc, ticketId, null);
      const latest = record.latestTaskId === 0 ? undefined : await tx.task(record.latestTaskId as TaskId);
      await consumeHeldIn(rt, tx, record, latest);
    }, CTX),
  );
}
