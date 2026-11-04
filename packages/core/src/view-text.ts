// The plain text the Main Session's read tools return (S8 contract, section 1.3). Pure functions: the same input always gives
// the same text, every output is bounded, and the line prefixes are machine-consumed by tests (`test/read-format.ts`).
import type { HealthBoardEntry, TicketPage, TicketSummary, TicketView } from "./api.ts";
import { CARD_TEXT_MAX } from "./messages.ts";

export const TOOL_OUTPUT_MAX = 6000;
export const DETAIL_TEXT_MAX = 1200;
export const DETAIL_QUESTION_MAX = 400;
export const DETAIL_REPORT_MAX = 800;
export const DETAIL_EVIDENCE_MAX = 400;
export const TOOL_THREADS_MAX = 6;
export const HEALTH_LINES_MAX = 40;
export const HEALTH_DETAIL_MAX = 160;
const ITEM_QUESTIONS_MAX = 3;
const DETAIL_QUESTIONS_MAX = 8;
// Room kept for the `truncated:` and `next:` lines of a list.
const TAIL_RESERVE = 200;

/** One line: whitespace collapsed, cut to `max` characters with `...`. */
export function clip(text: string, max: number): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 3)}...` : flat;
}

/** ISO 8601 UTC of a time in milliseconds since the Unix epoch. */
export function isoOf(ms: number): string {
  return Number.isFinite(ms) && Math.abs(ms) <= 8.64e15 ? new Date(ms).toISOString() : String(ms);
}

function threadsText(startThread: string, threads: readonly string[]): string {
  const attached = threads.filter((thread) => thread !== startThread);
  if (attached.length === 0) return `start ${startThread}`;
  const shown = attached.slice(0, TOOL_THREADS_MAX);
  const more = attached.length - shown.length;
  return `start ${startThread}; attached ${shown.join(", ")}${more > 0 ? `, +${more} more` : ""}`;
}

const cursorOf = (item: TicketSummary): string => `${item.updatedAt}:${item.ticketId}`;

function summaryBlock(item: TicketSummary): string {
  const lines = [
    `ticket ${item.ticketId} (${item.status}) "${item.title}"`,
    `  threads: ${threadsText(item.startThread, item.threads)}`,
    `  started: ${isoOf(item.startedAt)}; updated: ${isoOf(item.updatedAt)}; assignments: ${item.assignments}`,
  ];
  if (item.latest !== undefined) lines.push(`  latest: ${clip(item.latest, CARD_TEXT_MAX)}`);
  for (const question of item.questions.slice(0, ITEM_QUESTIONS_MAX)) {
    lines.push(`  question: ${question.id} (${question.blocking ? "blocking" : "non-blocking"}): ${clip(question.text, CARD_TEXT_MAX)}`);
  }
  if (item.questions.length > ITEM_QUESTIONS_MAX) lines.push(`  +${item.questions.length - ITEM_QUESTIONS_MAX} more questions`);
  return lines.join("\n");
}

/** The text of `list_tickets` and `find_tickets`: header, counts, whole blocks while they fit, then `next:` when anything is left. */
export function formatPage(page: TicketPage): string {
  const counts = `counts: ${Object.entries(page.counts)
    .map(([status, count]) => `${status} ${count}`)
    .join(", ")}`;
  const header = (shown: number): string => `tickets: showing ${shown} of ${page.total} matching; asof ${isoOf(page.asOf)}`;
  const blocks = page.items.map(summaryBlock);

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

/** The text of `read_ticket`: one Ticket in detail, at most `TOOL_OUTPUT_MAX` characters. */
export function formatTicket(view: TicketView): string {
  const head = [
    `ticket ${view.ticketId} (${view.status}) "${view.title}"`,
    `stage: ${view.stage}`,
    `threads: ${threadsText(view.startThread, view.threads)}`,
    `started: ${isoOf(view.startedAt)}; updated: ${isoOf(view.updatedAt)}; assignments: ${view.assignments}`,
    `brief: ${clip(view.brief, DETAIL_TEXT_MAX)}`,
  ];
  if (view.latestReport) {
    head.push(`latest report: ${view.latestReport.state} at ${isoOf(view.latestReport.receivedAt)}: ${clip(view.latestReport.text, DETAIL_REPORT_MAX)}`);
  }
  const evidence = view.latestReport?.evidence ?? view.outcome?.evidence;
  if (evidence !== undefined) head.push(`evidence: ${clip(evidence, DETAIL_EVIDENCE_MAX)}`);
  if (view.outcome) head.push(`outcome: ${view.outcome.state} at ${isoOf(view.outcome.endedAt)}: ${clip(view.outcome.text, DETAIL_TEXT_MAX)}`);

  const questions = view.questions
    .slice(0, DETAIL_QUESTIONS_MAX)
    .map((question) => `question: ${question.id} (${question.blocking ? "blocking" : "non-blocking"}) asked ${isoOf(question.askedAt)}: ${clip(question.text, DETAIL_QUESTION_MAX)}`);
  let used = head.join("\n").length;
  let shown = 0;
  for (const line of questions) {
    if (used + line.length + 1 > TOOL_OUTPUT_MAX - 40) break;
    used += line.length + 1;
    shown += 1;
  }
  const left = view.questions.length - shown;
  return [...head, ...questions.slice(0, shown), ...(left > 0 ? [`+${left} more questions`] : [])].join("\n");
}

const HEALTH_RANK = { down: 0, degraded: 1, ok: 2 } as const;

/** The text of `read_health`: worst first, then by key. */
export function formatHealth(entries: readonly HealthBoardEntry[], asOf: number): string {
  const sorted = [...entries].sort((a, b) => HEALTH_RANK[a.status] - HEALTH_RANK[b.status] || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  const header = `health: ${sorted.length} ${sorted.length === 1 ? "entry" : "entries"}; asof ${isoOf(asOf)}`;
  const lines = sorted.map(
    (entry) =>
      `health ${entry.key} status=${entry.status} updated=${isoOf(entry.updatedAt)}${entry.detail === undefined ? "" : ` detail=${clip(entry.detail, HEALTH_DETAIL_MAX)}`}`,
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
