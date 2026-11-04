import type { HealthEntry } from "@pivot/plugin-sdk";

// Frozen S1a identifier: the acknowledgement Receipt of a Ticket is `ack:<ticketId>` (core ids.ts ackMessageId).
export const ACK_MESSAGE_PREFIX = "ack:";

// Structural subsets of the core's TicketView and Receipt. The host adapter assigns the real fields to these, so a
// rename in the core fails tsc there.
export interface TicketSnapshot {
  readonly ticketId: string;
  readonly stage: string;
  readonly startThread: string;
  readonly brief: string;
  readonly assignments: number;
  readonly latestReport?: { readonly state: string; readonly text: string; readonly receivedAt: number };
}

export interface ReceiptSnapshot {
  readonly messageId: string;
  readonly threadKey: string;
  readonly status: string;
  readonly attempts: number;
  readonly updatedAt: number;
}

// The Watchdog's whole authority to look at Pivot: four reads, nothing else.
export interface WatchdogReader {
  health(): Promise<readonly HealthEntry[]>;
  openTickets(): Promise<readonly TicketSnapshot[]>;
  thread(key: string): Promise<{ readonly tickets: readonly string[] } | undefined>;
  receipt(messageId: string): Promise<ReceiptSnapshot | undefined>;
}
