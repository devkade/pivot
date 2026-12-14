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
  /** A model/tool call or owned background job is running, read from runtime state rather than Report age. */
  readonly executorRunning?: boolean;
  /**
   * The newest moment the Ticket's Executor recorded anything (milliseconds since the Unix epoch): its newest
   * conversation entry, which an input placed for it also writes. Absent when the Ticket has no Executor conversation yet
   * (or a fake reader omits it). The stall clock counts from here and from the last Report: a Ticket that was working, or
   * was handed work, within `stalledAfterMs` is not stalled (detect.ts).
   */
  readonly lastActivityAt?: number;
  // The start Trigger's `receivedAt`: when this Ticket's work began. 0 when the Trigger's record is absent.
  readonly startedAt: number;
  /** When this Ticket opened with an answer channel. Absent when no announcement was tracked. */
  readonly openingAt?: number;
  /** Last observed platform post at opening: null for known empty, absent when unknown. */
  readonly openingAfter?: string | null;
  /** This Ticket's own fallback reached its channel, even without platform ordering evidence. */
  readonly openingFallbackSent?: boolean;
  readonly latestReport?: { readonly state: string; readonly text: string; readonly receivedAt: number };
}

export interface ThreadSnapshot {
  readonly tickets: readonly string[];
  // When a message last landed in this Thread; 0 when nothing was ever posted there.
  readonly lastMessageAt: number;
  readonly lastMessageOrder?: string;
}

// A Watchdog's whole authority to look at Pivot: three reads, nothing else. The host implements it on top of core reads.
// It reads no Receipt: a Watchdog watches whether the work and the words are moving, and a Ticket's Thread is where the
// words are (detect.ts).
export interface WatchdogReader {
  health(): Promise<readonly HealthEntry[]>;
  openTickets(): Promise<readonly TicketSnapshot[]>;
  thread(key: string): Promise<ThreadSnapshot | undefined>;
}

// What a Watchdog definition builds: the host calls it once per open with a read-only reader over that open.
export type WatchdogFactory = (reader: WatchdogReader) => WatchdogExtension;
