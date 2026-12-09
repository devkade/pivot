import type { TaskId } from "@earendil-works/pi-durable";
import { CTX } from "./ctx.ts";
import { TicketRecordDoc } from "./docs.ts";
import type { ResumedAfter } from "./messages.ts";
import { createNextPeriod } from "./period.ts";
import { goalMentionsBrief } from "./plan.ts";
import type { Runtime } from "./runtime-context.ts";
import { inputOf } from "./ticket-lookup.ts";

/**
 * Opens the next Assignment a held Resume waited for, once the Ticket's approved card promises what the message asked. Called
 * after a card revision is approved; a mismatch leaves the Ticket held, and the caller reads the record for the reason.
 */
export async function resumeHeld(rt: Runtime, ticketId: string): Promise<void> {
  await rt.lock(ticketId, () =>
    rt.harness.commit(async (tx) => {
      const record = await tx.doc(TicketRecordDoc, ticketId, null);
      const held = record.heldDeliveries ?? [];
      if (record.ticketId === "" || held.length === 0) return;
      const card = record.plan;
      if (card === undefined || card.state !== "approved") return;
      // The oldest message the approved card promises resumes now; the others keep their place for a later revision.
      const at = held.findIndex((entry) => goalMentionsBrief(card.goal, entry.triggerText));
      if (at < 0) return;
      const nextHeld = held[at];
      if (nextHeld === undefined) return;
      const latest = record.latestTaskId === 0 ? undefined : await tx.task(record.latestTaskId as TaskId);
      if (latest === undefined) return;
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
    }, CTX),
  );
}
