import type { HealthEntry } from "./health.ts";
import type { WatchdogExtension } from "./extension.ts";

// Structural subsets of the core's TicketView and Receipt. The host adapter assigns the real fields to these, so a
// rename in the core fails tsc there.
export interface TicketSnapshot {
  readonly ticketId: string;
  // What a person reads: `<slug>-<ticketId>` (core slug.ts). The core always sets it; a fake reader may leave it out.
  readonly displayId?: string;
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

// A Watchdog's whole authority to look at Pivot: four reads, nothing else. The host implements it on top of core reads.
export interface WatchdogReader {
  health(): Promise<readonly HealthEntry[]>;
  openTickets(): Promise<readonly TicketSnapshot[]>;
  thread(key: string): Promise<{ readonly tickets: readonly string[] } | undefined>;
  receipt(messageId: string): Promise<ReceiptSnapshot | undefined>;
}

// What a Watchdog definition builds: the host calls it once per open with a read-only reader over that open.
export type WatchdogFactory = (reader: WatchdogReader) => WatchdogExtension;
