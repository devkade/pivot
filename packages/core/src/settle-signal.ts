// The signal that wakes a Ticket's period into its settle phase. An ending Report (report.ts) and Recovery deliver it, so
// the wait for an outcome is Durable's own sleep on a key instead of a child task that exists only to be aborted. One key
// per period: a key that already woke a wait cannot be listed again, and each period is a task of its own.
//
// The wait has no deadline, exactly as the latch it replaces had none (the latch re-slept for another seven days on every
// wake): a period may wait for a person's answer for as long as it takes. The payload is empty on purpose; the key's value
// is the fact, and a timestamp typed as an integer would refuse a clock that reports fractions.
import { defineSignal } from "@earendil-works/pi-durable";
import { obj } from "@earendil-works/pi-schema";

export const TicketSettled = defineSignal({ name: "pivot.ticket-settled", version: 1, schema: obj({}) });

// The key a period sleeps on and is signalled with: the task id, fixed before the sleep is committed.
export const settleKeyOf = (taskId: number): string => `settle:${taskId}`;
