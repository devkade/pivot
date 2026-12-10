// The plain text the Main Session's read tools return (S8 contract, section 1.3). Pure functions: the same input always gives
// the same text, lists are bounded (a Ticket's own texts are not), and the line prefixes are machine-consumed by tests (`test/read-format.ts`).
import { DEFAULT_TIME_ZONE, formatTime } from "@pivot/extension-api";
import type { HealthBoardEntry, TicketActivity, TicketPage, TicketSummary, TicketView } from "./api.ts";
import { CARD_TEXT_MAX } from "./messages.ts";

export const TOOL_OUTPUT_MAX = 6000;
const TOOL_THREADS_MAX = 6;
const HEALTH_LINES_MAX = 40;
const HEALTH_DETAIL_MAX = 160;
const ITEM_QUESTIONS_MAX = 3;
const DETAIL_QUESTIONS_MAX = 8;
// Room kept for the `truncated:` and `next:` lines of a list.
const TAIL_RESERVE = 200;
// The longest run-failure detail an `activity:` line repeats (Durable's detail is a short phrase, an error text is not).
const ACTIVITY_DETAIL_MAX = 120;
/** The longest tool argument an activity shows; the rest of a long command is not what tells stuck from working. */
export const ACTIVITY_ARGUMENT_MAX = 80;
const ACTIVITY_NAME_MAX = 40;
/** The longest `activity:` value either mode prints; the pieces above are what bound it. */
export const ACTIVITY_TEXT_MAX = 300;

/** One line: whitespace collapsed, nothing cut. A field of `read_tickets`' detail stays on its own line. */
const flat = (text: string): string => text.replace(/\s+/g, " ").trim();

/** One line: whitespace collapsed, cut to `max` characters with `...`. */
export function clip(text: string, max: number): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 3)}...` : flat;
}

/**
 * ISO 8601 of a time in milliseconds since the Unix epoch on `timeZone`'s wall clock (`2026-11-10T02:26:47.000Z` in UTC,
 * `2026-11-10T11:26:47.000+09:00` in Asia/Seoul). The default zone is UTC, so a caller that names none renders what it
 * always did; the text Main and the person read passes the instance's zone, and the compaction snapshot keeps UTC.
 */
export function isoOf(ms: number, timeZone: string = DEFAULT_TIME_ZONE): string {
  return formatTime(ms, timeZone);
}

function threadsText(startThread: string, threads: readonly string[]): string {
  const attached = threads.filter((thread) => thread !== startThread);
  if (attached.length === 0) return `start ${startThread}`;
  const shown = attached.slice(0, TOOL_THREADS_MAX);
  const more = attached.length - shown.length;
  return `start ${startThread}; attached ${shown.join(", ")}${more > 0 ? `, +${more} more` : ""}`;
}

/** How long ago `since` was, for a person: `45s`, `18m`, `2h 5m`. Never negative: a reader's clock may trail a writer's. */
export function ageOf(since: number, now: number): string {
  const seconds = Math.max(0, Math.floor((now - since) / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m`;
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

type Run = NonNullable<TicketActivity["run"]>;

function stepText(run: Run, now: number): string {
  if (run.tool !== undefined) {
    const argument = run.tool.argument === undefined ? "" : ` "${clip(run.tool.argument, ACTIVITY_ARGUMENT_MAX)}"`;
    return `${clip(run.tool.name, ACTIVITY_NAME_MAX)}${argument} for ${ageOf(run.tool.since, now)}`;
  }
  if (run.generationSince !== undefined) return `model call for ${ageOf(run.generationSince, now)}`;
  return "between steps";
}

const turnsText = (run: Run): string => `turn ${run.turns}${run.maxTurns === undefined ? "" : `/${run.maxTurns}`}`;

function lastRunText(last: NonNullable<TicketActivity["lastRun"]>): string {
  if (last.ended === "answered") return "last run answered";
  return `last run ended ${clip(last.ended, ACTIVITY_NAME_MAX)}${last.detail === undefined ? "" : ` (${clip(last.detail, ACTIVITY_DETAIL_MAX)})`}`;
}

const ACTIVITY_UNAVAILABLE = "activity unavailable";

/**
 * The detail view's `activity:` value: what the Executor is doing now, its age measured against `now`. Bounded by
 * ACTIVITY_TEXT_MAX: a tool name is cut at 40 characters, its argument at 80 and a failure detail at 120.
 */
export function activityText(activity: TicketActivity | undefined, now: number): string {
  if (activity === undefined) return "no run yet";
  if (activity.unavailable) return ACTIVITY_UNAVAILABLE;
  if (activity.run !== undefined) return `${turnsText(activity.run)}; in flight: ${stepText(activity.run, now)}`;
  return `no run in flight; ${activity.lastRun === undefined ? "no run recorded" : lastRunText(activity.lastRun)}`;
}

/** The list's shorter fragment: the step in flight and its age first, or `idle` and how the last run ended. */
function activityFragment(activity: TicketActivity | undefined, now: number): string {
  if (activity === undefined) return "no run yet";
  if (activity.unavailable) return ACTIVITY_UNAVAILABLE;
  if (activity.run !== undefined) return `${stepText(activity.run, now)}; ${turnsText(activity.run)}`;
  return `idle; ${activity.lastRun === undefined ? "no run recorded" : lastRunText(activity.lastRun)}`;
}

// An open Ticket has an Executor that may be working; an ended, failed or faulted one has none to describe.
const showsActivity = (ticket: { readonly stage: string; readonly status: string }): boolean => ticket.stage === "open" && ticket.status !== "faulted" && ticket.status !== "failed";

const cursorOf = (item: TicketSummary): string => `${item.updatedAt}:${item.ticketId}`;

function summaryBlock(item: TicketSummary, timeZone: string, now: number): string {
  const lines = [
    `ticket ${item.displayId} (${item.status}) "${item.title}"`,
    `  threads: ${threadsText(item.startThread, item.threads)}`,
    `  started: ${isoOf(item.startedAt, timeZone)}; updated: ${isoOf(item.updatedAt, timeZone)}; assignments: ${item.assignments}`,
  ];
  if (showsActivity(item)) lines.push(`  activity: ${activityFragment(item.activity, now)}`);
  if (item.latest !== undefined) lines.push(`  latest: ${clip(item.latest, CARD_TEXT_MAX)}`);
  for (const question of item.questions.slice(0, ITEM_QUESTIONS_MAX)) {
    lines.push(`  question: ${question.id} (${question.blocking ? "blocking" : "non-blocking"}): ${clip(question.text, CARD_TEXT_MAX)}`);
  }
  if (item.questions.length > ITEM_QUESTIONS_MAX) lines.push(`  +${item.questions.length - ITEM_QUESTIONS_MAX} more questions`);
  return lines.join("\n");
}

/**
 * The list text of `read_tickets`: header, counts, whole blocks while they fit in TOOL_OUTPUT_MAX characters, then `next:`
 * when anything is left. An open Ticket's block carries an `activity:` line aged against the page's `asOf`.
 */
export function formatPage(page: TicketPage, timeZone: string = DEFAULT_TIME_ZONE): string {
  const counts = `counts: ${Object.entries(page.counts)
    .map(([status, count]) => `${status} ${count}`)
    .join(", ")}`;
  const header = (shown: number): string => `tickets: showing ${shown} of ${page.total} matching; asof ${isoOf(page.asOf, timeZone)}`;
  const blocks = page.items.map((item) => summaryBlock(item, timeZone, page.asOf));

  let used = header(blocks.length).length + counts.length + 2 + TAIL_RESERVE;
  let shown = 0;
  for (const block of blocks) {
    if (shown > 0 && used + block.length + 1 > TOOL_OUTPUT_MAX) break;
    used += block.length + 1;
    shown += 1;
  }
  const truncated = shown < blocks.length;
  const lines = [header(shown), counts, ...blocks.slice(0, shown)];
  if (truncated) lines.push(`truncated: showing ${shown} of ${blocks.length}`);
  const next = truncated ? cursorOf(page.items[shown - 1]!) : page.next;
  if (next !== undefined) lines.push(`next: ${next}`);
  return lines.join("\n");
}

// Main reads a Ticket's contract from the same text a person does: the card it wrote (or the proposal waiting on it), its
// criteria and each one's judged status. The effective card is what completion is measured against, so it comes first.
function planLines(label: "plan" | "plan proposal", view: TicketView): string[] {
  const card = label === "plan" ? view.plan : view.planProposal;
  if (card === undefined) return [];
  const lines = [
    `${label}: ${view.ticketId} rev ${card.rev} ${card.state}${card.approvedBy === undefined ? "" : ` by ${card.approvedBy}`}`,
    `  title: ${clip(card.title, CARD_TEXT_MAX)}`,
    `  goal: ${clip(card.goal, CARD_TEXT_MAX)}`,
    `  deliverables: ${card.deliverables.map((item) => `${item.path} (${item.kind}${item.mustExist ? "" : ", optional"})`).join(", ")}`,
  ];
  for (const criterion of card.criteria) {
    lines.push(
      `  criterion ${criterion.id} (${criterion.kind}, ${criterion.required ? "required" : "optional"}): ${criterion.status}; ${clip(criterion.statement, CARD_TEXT_MAX)}`,
    );
  }
  return lines;
}

/**
 * The detail text of `read_tickets`: one Ticket, its own texts whole, one line per field. Main asked for this one Ticket, and it already
 * read each report whole when it arrived, so a cut here would only hide what it saw before. What is bounded: the number
 * of questions (8) and the `activity:` line of an open Ticket (see activityText), whose ages are measured against `now`.
 */
export function formatTicket(view: TicketView, now: number, timeZone: string = DEFAULT_TIME_ZONE): string {
  const head = [
    `ticket ${view.displayId} (${view.status}) "${view.title}"`,
    `stage: ${view.stage}`,
    `threads: ${threadsText(view.startThread, view.threads)}`,
    `started: ${isoOf(view.startedAt, timeZone)}; updated: ${isoOf(view.updatedAt, timeZone)}; assignments: ${view.assignments}`,
    `brief: ${flat(view.brief)}`,
  ];
  if (view.plan !== undefined) head.push(...planLines("plan", view), ...planLines("plan proposal", view));
  if (showsActivity(view)) head.push(`activity: ${activityText(view.activity, now)}`);
  if (view.latestReport) {
    head.push(`latest report: ${view.latestReport.state} at ${isoOf(view.latestReport.receivedAt, timeZone)}: ${flat(view.latestReport.text)}`);
  }
  const evidence = view.latestReport?.evidence ?? view.outcome?.evidence;
  if (evidence !== undefined) head.push(`evidence: ${flat(evidence)}`);
  if (view.deliveryContext) {
    const { context, pointsAt, at } = view.deliveryContext;
    head.push(`context you gave the executor at ${isoOf(at, timeZone)}: ${context === undefined ? "(none)" : flat(context)}${pointsAt === undefined ? "" : `; points at ${pointsAt}`}`);
  }
  if (view.outcome) head.push(`outcome: ${view.outcome.state} at ${isoOf(view.outcome.endedAt, timeZone)}: ${flat(view.outcome.text)}`);
  // The gate-off mark (issue 222's recording mode): the completion stands, and the criteria that failed are named with
  // their reasons, so a reader never takes it for a verified result.
  const unverified = view.outcome?.unverified ?? [];
  if (unverified.length > 0) head.push(`unverified (failed criteria: ${unverified.map((item) => `${item.id}${item.detail === undefined ? "" : ` — ${item.detail}`}`).join("; ")})`);

  const questions = view.questions
    .slice(0, DETAIL_QUESTIONS_MAX)
    .map((question) => `question: ${question.id} (${question.blocking ? "blocking" : "non-blocking"}) asked ${isoOf(question.askedAt, timeZone)}: ${flat(question.text)}`);
  const left = view.questions.length - questions.length;
  return [...head, ...questions, ...(left > 0 ? [`+${left} more questions`] : [])].join("\n");
}

const HEALTH_RANK = { down: 0, degraded: 1, ok: 2 } as const;

/** The text of `read_health`: worst first, then by key. */
export function formatHealth(entries: readonly HealthBoardEntry[], asOf: number, timeZone: string = DEFAULT_TIME_ZONE): string {
  const sorted = [...entries].sort((a, b) => HEALTH_RANK[a.status] - HEALTH_RANK[b.status] || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  const header = `health: ${sorted.length} ${sorted.length === 1 ? "entry" : "entries"}; asof ${isoOf(asOf, timeZone)}`;
  const lines = sorted.map(
    (entry) =>
      `health ${entry.key} status=${entry.status} updated=${isoOf(entry.updatedAt, timeZone)}${entry.detail === undefined ? "" : ` detail=${clip(entry.detail, HEALTH_DETAIL_MAX)}`}`,
  );
  let used = header.length + 40;
  let shown = 0;
  for (const line of lines) {
    if (shown >= HEALTH_LINES_MAX || used + line.length + 1 > TOOL_OUTPUT_MAX) break;
    used += line.length + 1;
    shown += 1;
  }
  const left = lines.length - shown;
  return [header, ...lines.slice(0, shown), ...(left > 0 ? [`+${left} more entries`] : [])].join("\n");
}
