// The plain text the Main Session's read tools return (S8 contract, section 1.3). Pure functions: the same input always gives
// the same text, lists are bounded (a Ticket's own texts are not), and the line prefixes are machine-consumed by tests (`test/read-format.ts`).
import { DEFAULT_TIME_ZONE, formatTime } from "@pivot/extension-api";
import type { HealthBoardEntry, TicketPage, TicketSummary, TicketView } from "./api.ts";
import { CARD_TEXT_MAX } from "./messages.ts";

export const TOOL_OUTPUT_MAX = 6000;
const TOOL_THREADS_MAX = 6;
const HEALTH_LINES_MAX = 40;
const HEALTH_DETAIL_MAX = 160;
const ITEM_QUESTIONS_MAX = 3;
const DETAIL_QUESTIONS_MAX = 8;
// Room kept for the `truncated:` and `next:` lines of a list.
const TAIL_RESERVE = 200;

/** One line: whitespace collapsed, nothing cut. A field of `read_ticket` stays on its own line. */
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

const cursorOf = (item: TicketSummary): string => `${item.updatedAt}:${item.ticketId}`;

function summaryBlock(item: TicketSummary, timeZone: string): string {
  const lines = [
    `ticket ${item.displayId} (${item.status}) "${item.title}"`,
    `  threads: ${threadsText(item.startThread, item.threads)}`,
    `  started: ${isoOf(item.startedAt, timeZone)}; updated: ${isoOf(item.updatedAt, timeZone)}; assignments: ${item.assignments}`,
  ];
  if (item.latest !== undefined) lines.push(`  latest: ${clip(item.latest, CARD_TEXT_MAX)}`);
  for (const question of item.questions.slice(0, ITEM_QUESTIONS_MAX)) {
    lines.push(`  question: ${question.id} (${question.blocking ? "blocking" : "non-blocking"}): ${clip(question.text, CARD_TEXT_MAX)}`);
  }
  if (item.questions.length > ITEM_QUESTIONS_MAX) lines.push(`  +${item.questions.length - ITEM_QUESTIONS_MAX} more questions`);
  return lines.join("\n");
}

/** The text of `find_tickets`: header, counts, whole blocks while they fit, then `next:` when anything is left. */
export function formatPage(page: TicketPage, timeZone: string = DEFAULT_TIME_ZONE): string {
  const counts = `counts: ${Object.entries(page.counts)
    .map(([status, count]) => `${status} ${count}`)
    .join(", ")}`;
  const header = (shown: number): string => `tickets: showing ${shown} of ${page.total} matching; asof ${isoOf(page.asOf, timeZone)}`;
  const blocks = page.items.map((item) => summaryBlock(item, timeZone));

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

/**
 * The text of `read_ticket`: one Ticket in detail, its own texts whole, one line per field. Main asked for this one Ticket, and it already
 * read each report whole when it arrived, so a cut here would only hide what it saw before. Only the number of
 * questions is bounded.
 */
export function formatTicket(view: TicketView, timeZone: string = DEFAULT_TIME_ZONE): string {
  const head = [
    `ticket ${view.displayId} (${view.status}) "${view.title}"`,
    `stage: ${view.stage}`,
    `threads: ${threadsText(view.startThread, view.threads)}`,
    `started: ${isoOf(view.startedAt, timeZone)}; updated: ${isoOf(view.updatedAt, timeZone)}; assignments: ${view.assignments}`,
    `brief: ${flat(view.brief)}`,
  ];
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
