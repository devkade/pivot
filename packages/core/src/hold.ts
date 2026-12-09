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
      const held = record.heldDelivery;
      if (record.ticketId === "" || held === undefined) return;
      const card = record.plan;
      if (card === undefined || card.state !== "approved" || !goalMentionsBrief(card.goal, held.triggerText)) return;
      const latest = record.latestTaskId === 0 ? undefined : await tx.task(record.latestTaskId as TaskId);
      if (latest === undefined) return;
      record.heldDelivery = undefined;
      await createNextPeriod(rt, tx, {
        latestTaskId: record.latestTaskId as TaskId,
        previous: inputOf(latest),
        lane: held.lane,
        resume: {
          source: { entry: held.source.entry as never },
          triggerId: held.triggerId,
          threadKey: held.threadKey,
          text: held.text,
          after: held.after as ResumedAfter,
          ...(held.context === undefined ? {} : { context: held.context }),
          ...(held.pointsAt === undefined ? {} : { pointsAt: held.pointsAt }),
        },
      });
    }, CTX),
  );
}
