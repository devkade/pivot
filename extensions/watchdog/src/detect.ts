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

// What restarts the stall clock inside one Assignment without a new Report: the end of the Ticket's own job. It belongs
// in the finding's identity, because a stall measured from a later start is a second silence the person has not heard
// about, and the core drops a Trigger id it already received as a duplicate (receive.ts).
function intervalOf(ticket: TicketSnapshot, report: TicketSnapshot["latestReport"]): string {
  const anchor = report === undefined ? "none" : `r${report.receivedAt}`;
  return ticket.lastJobEndedAtMs === undefined ? anchor : `${anchor}:j${ticket.lastJobEndedAtMs}`;
}

export function detectStalled(tickets: readonly TicketSnapshot[], ctx: StalledContext): Finding[] {
  const findings: Finding[] = [];
  for (const ticket of tickets) {
    if (!ctx.watchStages.includes(ticket.stage)) continue;
    // A Ticket waiting on its own background job is alive: the core posts a heartbeat naming the job (job-heartbeat.ts),
    // and the job's end starts the Executor's next run, so silence here is the design and not a stall.
    if (ticket.runningJob !== undefined) continue;
    const report = ticket.latestReport;
    if (report !== undefined && ctx.quietReportStates.includes(report.state)) continue;
    // What the silence is measured from: the newest word or event the Watchdog knows of, whichever came last. A command
    // that outlives the threshold leaves an older Report behind, so without the job's own end a Ticket would look an hour
    // silent the moment the command finished, while its next run had only just started.
    const source = Math.max(report?.receivedAt ?? 0, ticket.lastJobEndedAtMs ?? 0, ctx.firstSeen.get(firstSeenKey(ticket)) ?? 0);
    if (source === 0) continue;
    const base = Math.max(source, ctx.startedAt);
    if (ctx.now - base < ctx.stalledAfterMs) continue;
    const fields: Record<string, string | number> = { ticketId: ticket.ticketId, ...(ticket.displayId === undefined ? {} : { displayId: ticket.displayId }), assignments: ticket.assignments };
    if (report !== undefined) {
      fields.lastReportState = report.state;
      fields.lastReportText = report.text.slice(0, 120);
    }
    findings.push({
      kind: "stalled-ticket",
      id: `stalled:${ticket.ticketId}:${ticket.assignments}:${intervalOf(ticket, report)}`,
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
