// C2: what a Source hands the core when it wants one Ticket to work again. The whole of it runs on the path `receive`
// already walks for a Trigger typed into a Ticket's Executor (`deliverTo`), so a delivery is one recorded Trigger, a
// dedupe by (entry, triggerId), one entry in the Ticket's ledger, a resume of an ended Ticket, and a refusal for a
// stopped one. Nothing here is a new document kind, a new Disposition or a new Trigger version.
import type { EntryId, SourceDelivery, Trigger } from "@pivot/extension-api";
import type { CoreErrorCode } from "./api.ts";
import { CoreError } from "./errors.ts";
import { receive } from "./receive.ts";
import { resolveTicketId } from "./ticket-names.ts";
import type { Runtime } from "./runtime-context.ts";

/**
 * The most Triggers one Source may hand one Ticket's period. A repeating timer that names a different triggerId each
 * time would otherwise pile message after message onto one Executor, so the count (kept in the Ticket's own state and
 * reset by a new period) is the one thing that bounds it.
 */
export const SOURCE_DELIVERY_MAX = 20;

// A core refusal a Source can act on, as the word its contract uses. A code not listed here is a fault in the caller
// (a malformed Trigger), so it is thrown rather than reported as an outcome.
const REFUSAL_WORD: Readonly<Partial<Record<CoreErrorCode, "unknown_ticket" | "stopped" | "attention" | "too_many" | "unavailable">>> = {
  unknown_ticket: "unknown_ticket",
  ticket_stopped: "stopped",
  attention: "attention",
  too_many: "too_many",
  unavailable: "unavailable",
};

/** Hands one Trigger to one Ticket, as `SourceContext.deliver` promises (C2). */
export async function deliverFromSource(rt: Runtime, entry: EntryId, ticketId: string, trigger: Trigger): Promise<SourceDelivery> {
  if (trigger === null || typeof trigger !== "object" || trigger.source?.entry !== entry) {
    throw new CoreError("invalid_input", "deliver: the Trigger's source must be the entry this context belongs to");
  }
  if (typeof ticketId !== "string" || ticketId === "") throw new CoreError("invalid_input", "deliver: a ticketId is required");
  // The id a person and Main read is `T-<number>` (or a `<slug>-<id>` form), and that is what a Source is handed: Main sets
  // a schedule from what it read, not from an id it was never shown. Every core tool resolves it the same way.
  const resolved = await resolveTicketId(rt.harness, ticketId);
  try {
    const result = await receive(rt, trigger, {
      deliverTo: resolved,
      // Scheduled work keeps the built-in Executor’s steering policy regardless of the person’s preference.
      inputMode: "steer",
      sourceDelivery: { entry, max: SOURCE_DELIVERY_MAX },
      refuseWhenWaiting: true,
      noticeReason: "a Source handed it to this Ticket",
    });
    if (result.delivery === undefined) throw new CoreError("unavailable", "deliver: the core recorded no delivery");
    return { kind: result.delivery };
  } catch (error) {
    if (!(error instanceof CoreError)) throw error;
    const why = REFUSAL_WORD[error.code];
    if (why === undefined) throw error;
    return { kind: "refused", why };
  }
}
