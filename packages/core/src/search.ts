// The `tickets` stage read (S8 contract, section 1.2): filter, count, order and page the Tickets. Read-only, bounded output.
import type { TicketPage, TicketStatus, TicketSummary, TicketsWhere, TicketView } from "./api.ts";
import { CTX } from "./ctx.ts";
import { ThreadDoc } from "./docs.ts";
import { CoreError } from "./errors.ts";
import { threadDocKeyOf } from "./ids.ts";
import { CARD_TEXT_MAX } from "./messages.ts";
import type { ReadRuntime } from "./runtime-context.ts";
import { allTicketsRead, inputOf, type TicketPair } from "./ticket-lookup.ts";
import { activityField } from "./ticket-activity.ts";
import { ticketView } from "./ticket-view.ts";
import { clip } from "./view-text.ts";

const LIST_DEFAULT_LIMIT = 10;
export const LIST_MAX_LIMIT = 25;
const TERMS_MAX = 8;

export const TICKET_STATUSES: readonly TicketStatus[] = ["working", "attention", "blocked", "idle", "completed", "dropped", "stopped", "faulted", "failed"];
export const LIVE_STATUSES: readonly TicketStatus[] = ["working", "attention", "blocked", "idle", "faulted", "failed"];

const invalid = (message: string): CoreError => new CoreError("invalid_input", `read tickets: ${message}`);

function termsOf(text: string): string[] {
  return text
    .toLowerCase()
    .split(/\s+/)
    .filter((term) => term !== "")
    .slice(0, TERMS_MAX);
}

function haystackOf(view: TicketView): string {
  return [view.ticketId, view.displayId, view.title, view.brief, view.latestReport?.text ?? "", view.outcome?.text ?? "", ...view.questions.map((question) => question.text)]
    .join("\n")
    .toLowerCase();
}

function summaryOf(view: TicketView): TicketSummary {
  const report = view.latestReport;
  const latest = report ? `${report.state}: ${clip(report.text, CARD_TEXT_MAX)}` : view.outcome ? `${view.outcome.state}: ${clip(view.outcome.text, CARD_TEXT_MAX)}` : undefined;
  return {
    ticketId: view.ticketId,
    displayId: view.displayId,
    title: view.title,
    ...(view.model === undefined ? {} : { model: view.model }),
    status: view.status,
    stage: view.stage,
    startThread: view.startThread,
    threads: view.threads,
    startedAt: view.startedAt,
    updatedAt: view.updatedAt,
    assignments: view.assignments,
    ...(latest === undefined ? {} : { latest: clip(latest, CARD_TEXT_MAX) }),
    ...(report === undefined ? {} : { latestReport: { state: report.state, text: clip(report.text, CARD_TEXT_MAX), receivedAt: report.receivedAt, ...(report.heartbeat === true ? { heartbeat: true } : {}), ...(report.seq === undefined ? {} : { seq: report.seq }) } }),
    ...(view.inboxReport === undefined ? {} : { inboxReport: { ...view.inboxReport, text: clip(view.inboxReport.text, CARD_TEXT_MAX) } }),
    questions: view.questions.map((question) => ({ ...question, text: clip(question.text, CARD_TEXT_MAX) })),
    ...(view.activity === undefined ? {} : { activity: view.activity }),
  };
}

// Activity is read only for the page shown: it costs a few reads per open Ticket, and only the page needs it.
async function withActivity(rt: ReadRuntime, records: readonly TicketPair[], views: readonly TicketView[]): Promise<TicketView[]> {
  const byId = new Map(records.map((snapshot) => [inputOf(snapshot.record).ticketId, snapshot.record]));
  return Promise.all(views.map(async (view) => ({ ...view, ...(await activityField(rt, byId.get(view.ticketId)!)) })));
}

function parseCursor(cursor: string): { readonly updatedAt: number; readonly ticketId: string } {
  const match = /^(\d+):(\S+)$/.exec(cursor);
  if (!match) throw invalid("malformed cursor");
  return { updatedAt: Number(match[1]), ticketId: match[2]! };
}

function checkedWhere(where: TicketsWhere | undefined): { statuses: ReadonlySet<TicketStatus> | undefined; threadKey: string | undefined; terms: string[] } {
  if (where === undefined) return { statuses: undefined, threadKey: undefined, terms: [] };
  if (typeof where !== "object" || where === null) throw invalid("where must be an object");
  let statuses: ReadonlySet<TicketStatus> | undefined;
  if (where.status !== undefined) {
    if (!Array.isArray(where.status) || where.status.some((status) => !TICKET_STATUSES.includes(status))) throw invalid("unknown status");
    statuses = where.status.length === 0 ? undefined : new Set(where.status);
  }
  if (where.threadKey !== undefined && (typeof where.threadKey !== "string" || where.threadKey === "")) throw invalid("threadKey must not be empty");
  if (where.text !== undefined && typeof where.text !== "string") throw invalid("text must be a string");
  return { statuses, threadKey: where.threadKey, terms: where.text === undefined ? [] : termsOf(where.text) };
}

// The newest period of every Ticket: one task per period, oldest first.
function newestPeriods(snapshots: readonly TicketPair[]): TicketPair[] {
  const newest = new Map<string, TicketPair>();
  for (const snapshot of snapshots) newest.set(inputOf(snapshot.record).ticketId, snapshot);
  return [...newest.values()];
}

export async function searchTickets(
  rt: ReadRuntime,
  query: { readonly where?: TicketsWhere; readonly limit?: number; readonly cursor?: string; readonly activity?: boolean },
): Promise<TicketPage> {
  const limit = query.limit ?? LIST_DEFAULT_LIMIT;
  if (!Number.isInteger(limit) || limit < 1 || limit > LIST_MAX_LIMIT) throw invalid(`limit must be an integer from 1 to ${LIST_MAX_LIMIT}`);
  const after = query.cursor === undefined ? undefined : parseCursor(query.cursor);
  const { statuses, threadKey, terms } = checkedWhere(query.where);

  let subscribed: ReadonlySet<string> | undefined;
  if (threadKey !== undefined) {
    const doc = await rt.harness.snapshot(ThreadDoc, threadDocKeyOf(threadKey), CTX);
    subscribed = new Set(doc?.subscriptions.map((subscription) => subscription.ticketId) ?? []);
  }

  const records = newestPeriods(await allTicketsRead(rt.harness)).filter(
    ({ record }) => subscribed === undefined || subscribed.has(inputOf(record).ticketId),
  );
  const views = await Promise.all(records.map(({ record, generations }) => ticketView(rt, record, generations)));
  const matching = views.filter((view) => {
    if (terms.length === 0) return true;
    const haystack = haystackOf(view);
    return terms.every((term) => haystack.includes(term));
  });

  const counts = Object.fromEntries(TICKET_STATUSES.map((status) => [status, 0])) as Record<TicketStatus, number>;
  for (const view of matching) counts[view.status] += 1;

  const selected = matching
    .filter((view) => statuses === undefined || statuses.has(view.status))
    .sort((a, b) => b.updatedAt - a.updatedAt || (a.ticketId < b.ticketId ? -1 : a.ticketId > b.ticketId ? 1 : 0));
  const remaining =
    after === undefined ? selected : selected.filter((view) => view.updatedAt < after.updatedAt || (view.updatedAt === after.updatedAt && view.ticketId > after.ticketId));
  const page = query.activity === true ? await withActivity(rt, records, remaining.slice(0, limit)) : remaining.slice(0, limit);
  const last = page.at(-1);
  return {
    items: page.map(summaryOf),
    total: selected.length,
    counts,
    asOf: rt.now(),
    ...(remaining.length > page.length && last ? { next: `${last.updatedAt}:${last.ticketId}` } : {}),
  };
}
