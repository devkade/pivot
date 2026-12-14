// What the host child experienced of a handover (#695): the drain it was asked for and the activation it was given, each
// recorded in the host's telemetry. The supervisor's own phases are its journal (supervisor-handover.ts); a stalled
// handover was reconstructed from log lines because neither side said how long it waited or what still held the drain.
import type { SpanAttributes, TelemetryContext } from "@earendil-works/pi-telemetry";

/** One handover drain this host child ran: what was pending, how long it waited, and how it ended. */
export const DRAIN_RECORD = "pivot.handover.drain";
/** One activation this host child ran after a handover: the generation taking the database and how long it took. */
export const ACTIVATE_RECORD = "pivot.handover.activate";

/** The open core's pending work (core `pendingWork`), as counts only. */
export interface PendingCounts {
  readonly tickets?: number;
  readonly jobs?: number;
  readonly compactions?: number;
  readonly tasks?: number;
  readonly calls?: number;
  readonly writes?: number;
  readonly sources?: number;
}

const PENDING_KEYS = ["tickets", "jobs", "compactions", "tasks", "calls", "writes", "sources"] as const;

/** Pending counts as span attributes, one `pending.<name>` each; absent counts add nothing. */
export function pendingAttributes(counts: PendingCounts | undefined): SpanAttributes {
  const attributes: SpanAttributes = {};
  if (counts === undefined) return attributes;
  for (const key of PENDING_KEYS) {
    const value = counts[key];
    if (typeof value === "number") attributes[`pending.${key}`] = value;
  }
  return attributes;
}

/** What the drain is asked of: the open core, narrowed so a test can pass its own. */
export interface DrainSubject {
  pendingWork(): Promise<PendingCounts | undefined>;
  drain(signal: AbortSignal, mode?: "handover"): Promise<void>;
}

/**
 * Run one handover drain and record it as `pivot.handover.drain`: what was pending when it was asked for, how long it
 * waited, and how it ended (`drained`, `resumed` when the supervisor's wait ran out and cancelled it, or `failed`).
 */
export async function drainWithRecord(telemetry: TelemetryContext, attributes: SpanAttributes, subject: DrainSubject, signal: AbortSignal): Promise<void> {
  const began = Date.now();
  // The counts before the wait: a stalled drain is held by these, not by what remains after it.
  const pending = await subject.pendingWork().catch(() => undefined);
  await telemetry.startSpan({ name: DRAIN_RECORD, attributes: { ...attributes, ...pendingAttributes(pending) } }, async (span) => {
    try {
      await subject.drain(signal, "handover");
      span.setAttributes({ outcome: "drained", "drain.ms": Date.now() - began });
    } catch (error) {
      span.setAttributes({ outcome: signal.aborted ? "resumed" : "failed", "drain.ms": Date.now() - began });
      throw error;
    }
  });
}

/** Run one activation and record it as `pivot.handover.activate`: the generation taking the database, and how long it took. */
export async function activateWithRecord(telemetry: TelemetryContext, attributes: SpanAttributes, activate: () => Promise<void>): Promise<void> {
  const began = Date.now();
  await telemetry.startSpan({ name: ACTIVATE_RECORD, attributes }, async (span) => {
    try {
      await activate();
      span.setAttributes({ outcome: "activated", "activate.ms": Date.now() - began });
    } catch (error) {
      span.setAttributes({ outcome: "failed", "activate.ms": Date.now() - began });
      throw error;
    }
  });
}
