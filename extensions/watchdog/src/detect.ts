import type { HealthEntry, TicketSnapshot } from "@pivot/extension-api";

export type FindingKind = "connection" | "stalled-ticket";

export interface Finding {
  readonly kind: FindingKind;
  readonly id: string;
  // Undefined only for a connection finding when no notifyThread is configured.
  readonly threadKey: string | undefined;
  readonly ticketId?: string;
  // What a person reads instead of the bare id: `<slug>-<ticketId>`. Absent when the finding has no Ticket view.
  readonly displayId?: string;
  readonly base: number;
  readonly fields: Readonly<Record<string, string | number>>;
}

interface Timing {
  readonly now: number;
  readonly startedAt: number;
}

export interface StalledContext extends Timing {
  readonly watchStages: readonly string[];
  readonly quietReportStates: readonly string[];
  readonly stalledAfterMs: number;
  // First sighting of `<ticketId>:<assignments>` for Tickets with no Report in this period.
  readonly firstSeen: ReadonlyMap<string, number>;
}

export interface ConnectionContext extends Timing {
  readonly healthKeySuffixes: readonly string[];
  readonly connectionDownMs: number;
  readonly notifyThread?: string;
}

export function firstSeenKey(ticket: TicketSnapshot): string {
  return `${ticket.ticketId}:${ticket.assignments}`;
}

export function detectStalled(tickets: readonly TicketSnapshot[], ctx: StalledContext): Finding[] {
  const findings: Finding[] = [];
  for (const ticket of tickets) {
    if (!ctx.watchStages.includes(ticket.stage)) continue;
    const report = ticket.latestReport;
    if (report !== undefined && ctx.quietReportStates.includes(report.state)) continue;
    const source = report?.receivedAt ?? ctx.firstSeen.get(firstSeenKey(ticket));
    if (source === undefined) continue;
    const base = Math.max(source, ctx.startedAt);
    if (ctx.now - base < ctx.stalledAfterMs) continue;
    const anchor = report === undefined ? "none" : `r${report.receivedAt}`;
    const fields: Record<string, string | number> = { ticketId: ticket.ticketId, ...(ticket.displayId === undefined ? {} : { displayId: ticket.displayId }), assignments: ticket.assignments };
    if (report !== undefined) {
      fields.lastReportState = report.state;
      fields.lastReportText = report.text.slice(0, 120);
    }
    findings.push({
      kind: "stalled-ticket",
      id: `stalled:${ticket.ticketId}:${ticket.assignments}:${anchor}`,
      threadKey: ticket.startThread,
      ticketId: ticket.ticketId,
      ...(ticket.displayId === undefined ? {} : { displayId: ticket.displayId }),
      base,
      fields,
    });
  }
  return findings;
}

export function detectConnection(board: readonly HealthEntry[], ctx: ConnectionContext): Finding[] {
  const findings: Finding[] = [];
  for (const entry of board) {
    if (!ctx.healthKeySuffixes.some((suffix) => entry.key.endsWith(suffix))) continue;
    if (entry.status === "ok") continue;
    const base = Math.max(entry.updatedAt, ctx.startedAt);
    if (ctx.now - base < ctx.connectionDownMs) continue;
    findings.push({
      kind: "connection",
      id: `health:${entry.key}:${entry.status}:${entry.updatedAt}`,
      threadKey: ctx.notifyThread,
      base,
      fields: { entry: entry.key, status: entry.status, detail: entry.detail ?? "" },
    });
  }
  return findings;
}
