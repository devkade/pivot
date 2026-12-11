import type { Tx } from "@earendil-works/pi-durable";
import { TicketRecordDoc } from "./docs.ts";
import { CoreError } from "./errors.ts";

// A person-facing cadence, shared by both tools and persisted across Ticket periods. The accepted Report commit owns
// this timestamp; a refused attempt neither consumes the window nor advances the watchdog's progress latch.
export const PROGRESS_MIN_INTERVAL_MS = 3 * 60_000;

export async function checkProgressRate(tx: Tx, ticketId: string, now: number): Promise<void> {
  const record = await tx.doc(TicketRecordDoc, ticketId, null);
  const last = record.lastProgressReportAt;
  if (last === undefined || now - last >= PROGRESS_MIN_INTERVAL_MS) return;
  const seconds = Math.ceil((last + PROGRESS_MIN_INTERVAL_MS - now) / 1000);
  throw new CoreError("invalid_input", `progress refused: ${seconds} seconds remain in this Ticket's three-minute interval. Keep working; do not retry before the interval ends. Questions and non-progress reports are not limited.`);
}
