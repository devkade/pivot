import type { HealthEntry, TicketSnapshot } from "@pivot/extension-api";

export type FindingKind = "connection" | "stalled-ticket" | "ticket-silent";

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

interface StalledContext extends Timing {
  readonly watchStages: readonly string[];
  readonly quietReportStates: readonly string[];
  readonly stalledAfterMs: number;
  // First sighting of `<ticketId>:<assignments>` for Tickets with no Report in this period.
  readonly firstSeen: ReadonlyMap<string, number>;
}

interface ConnectionContext extends Timing {
  readonly healthKeySuffixes: readonly string[];
  readonly connectionDownMs: number;
  readonly notifyThread?: string;
}

// A Ticket whose Thread has said nothing since the Ticket opened. `silence` is what the Watchdog read: the Ticket's own
// start time and whether its Thread ever heard from anyone. The Ticket itself may be perfectly healthy (an Executor that
// has not reported yet is `stalled-ticket`'s business); what this catches is the person never being told the work started.
interface SilentContext extends Timing {
  readonly watchStages: readonly string[];
  readonly silentThreadMs: number;
  // Whether a post reached the Start Thread after the Ticket opened.
  readonly threadHeard: (ticket: TicketSnapshot) => boolean;
}

export function firstSeenKey(ticket: TicketSnapshot): string {
  return `${ticket.ticketId}:${ticket.assignments}`;
}

export function detectStalled(tickets: readonly TicketSnapshot[], ctx: StalledContext): Finding[] {
  const findings: Finding[] = [];
  for (const ticket of tickets) {
    if (!ctx.watchStages.includes(ticket.stage)) continue;
    // Report silence is normal while work runs; a stopped run with no outcome must still be detected.
    if (ticket.executorRunning === true) continue;
    const report = ticket.latestReport;
    if (report !== undefined && ctx.quietReportStates.includes(report.state)) continue;
    const seenAt = ctx.firstSeen.get(firstSeenKey(ticket));
    // The clock counts from the last thing the Ticket did or said, not from its last Report alone: a Ticket that is
    // working for 25 minutes without reporting is not stalled, and neither is one handed work a minute ago
    // (`lastActivityAt`, the Executor conversation's newest entry). A Report still counts; first sighting is the floor
    // for a Ticket that has neither yet.
    const known = [report?.receivedAt, ticket.lastActivityAt, seenAt].filter((at): at is number => at !== undefined);
    if (known.length === 0) continue;
    const base = Math.max(ctx.startedAt, ...known);
    if (ctx.now - base < ctx.stalledAfterMs) continue;
    // The anchor names this silence by the newest thing the Ticket itself did or said: its last Report (`r<at>`), or its
    // Executor's last entry (`a<at>`, `lastActivityAt`) when that is newer, or neither yet (`none`). A later Report or
    // entry is a new silence with a new anchor; the Watchdog's own start and first sighting are not in the anchor, so a
    // restart does not notice the same silence again (watchdog.ts keeps a stalled id raised while its Ticket is watched).
    const reportAt = report?.receivedAt;
    const activityAt = ticket.lastActivityAt;
    const newest = Math.max(reportAt ?? Number.NEGATIVE_INFINITY, activityAt ?? Number.NEGATIVE_INFINITY);
    const anchor = newest === Number.NEGATIVE_INFINITY ? "none" : reportAt !== undefined && reportAt >= newest ? `r${reportAt}` : `a${activityAt}`;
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

// A Ticket's Thread that has never heard from anyone, `silentThreadMs` after the Ticket opened. The core posts nothing at
// creation any more: Main's own reply is what a person sees, so a Thread still empty this long after the work started means
// that reply never came (or never arrived), and nobody else will say anything until the Executor reports.
// The finding's identity carries the Ticket's own start time and its Thread, so it is raised once per silence and not
// again on every tick.
export function detectSilentTickets(tickets: readonly TicketSnapshot[], ctx: SilentContext): Finding[] {
  const findings: Finding[] = [];
  for (const ticket of tickets) {
    if (ticket.openingAt === undefined || !ctx.watchStages.includes(ticket.stage) || ctx.threadHeard(ticket)) continue;
    const base = Math.max(ticket.openingAt, ctx.startedAt);
    if (ctx.now - base < ctx.silentThreadMs) continue;
    findings.push({
      kind: "ticket-silent",
      id: `silent:${ticket.ticketId}:${ticket.openingAt}`,
      threadKey: ticket.startThread,
      ticketId: ticket.ticketId,
      ...(ticket.displayId === undefined ? {} : { displayId: ticket.displayId }),
      base,
      fields: { ticketId: ticket.ticketId, ...(ticket.displayId === undefined ? {} : { displayId: ticket.displayId }), thread: ticket.startThread, silent: "since open" },
    });
  }
  return findings;
}
