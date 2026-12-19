// The plain text the Main Session's read tools return (S8 contract, section 1.3). Pure functions: the same input always gives
// the same text, lists are bounded (a Ticket's own texts are not), and the line prefixes are machine-consumed by tests (`test/read-format.ts`).
import { DEFAULT_TIME_ZONE, formatTime } from "@pivot/extension-api";
import type { ConversationEntry, HealthBoardEntry, TicketActivity, TicketPage, TicketSummary, TicketView, WaitingQuestion } from "./api.ts";
import type { EntryWindow, WindowEntry } from "./entries.ts";
import { CARD_TEXT_MAX, cutGrapheme } from "./messages.ts";

export const TOOL_OUTPUT_MAX = 6000;
const TOOL_THREADS_MAX = 6;
const HEALTH_LINES_MAX = 40;
const HEALTH_DETAIL_MAX = 160;
const ITEM_QUESTIONS_MAX = 3;
const DETAIL_QUESTIONS_MAX = 8;
// The most questions `read_waiting` lists whole; the rest are counted.
const WAITING_MAX = 24;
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
  if (activity.jobRunning && activity.run === undefined) return "background job running";
  if (activity.unavailable) return ACTIVITY_UNAVAILABLE;
  if (activity.run !== undefined) return `${turnsText(activity.run)}; in flight: ${stepText(activity.run, now)}`;
  return `no run in flight; ${activity.lastRun === undefined ? "no run recorded" : lastRunText(activity.lastRun)}`;
}

/** The list's shorter fragment: the step in flight and its age first, or `idle` and how the last run ended. */
function activityFragment(activity: TicketActivity | undefined, now: number): string {
  if (activity === undefined) return "no run yet";
  if (activity.jobRunning && activity.run === undefined) return "background job running";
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
  if (item.model !== undefined) lines.push(`  model: ${item.model.provider}/${item.model.model}`);
  if (item.thinkingLevel !== undefined) lines.push(`  thinking: ${item.thinkingLevel}`);
  if (showsActivity(item)) lines.push(`  activity: ${activityFragment(item.activity, now)}`);
  if (item.latest !== undefined) lines.push(`  latest: ${clip(item.latest, CARD_TEXT_MAX)}`);
  for (const question of item.questions.slice(0, ITEM_QUESTIONS_MAX)) {
    lines.push(`  question: ${question.id} (${question.blocking ? "blocking" : "non-blocking"}): ${clip(question.text, CARD_TEXT_MAX)}`);
  }
  if (item.questions.length > ITEM_QUESTIONS_MAX) lines.push(`  +${item.questions.length - ITEM_QUESTIONS_MAX} more questions`);
  return lines.join("\n");
}

/**
 * The list text of `read_waiting` (#306): every question waiting on the person, Main's and the Tickets' together, oldest
 * first. Each line names whose question it is, its id, when it was asked and what the person must do; a choice lists its
 * options so Main can restate them. Main's own questions are what it may withdraw or close as answered.
 */
export function formatWaiting(questions: readonly WaitingQuestion[], now: number, timeZone: string = DEFAULT_TIME_ZONE): string {
  const header = `waiting on the person: ${questions.length}${questions.length === 0 ? "" : ", oldest first"}; asof ${isoOf(now, timeZone)}`;
  if (questions.length === 0) return header;
  const shown = questions.slice(0, WAITING_MAX);
  const lines = shown.map((question) => {
    const from = question.source.kind === "main" ? "Main" : `${question.source.displayId} (Executor)`;
    const options = question.options === undefined ? "" : `; options: ${question.options.map((option) => `${option.key}=${option.label}${option.recommended === true ? " (recommended)" : ""}`).join(", ")}`;
    return `- ${question.id} from ${from} (${question.blocking ? "blocking" : "non-blocking"}, asked ${isoOf(question.askedAt, timeZone)}, waited ${ageOf(question.askedAt, now)}${question.seenAt === undefined ? "" : ", seen"}${question.aside ? ", aside" : ""}): ${flat(question.text)}${options}`;
  });
  const left = questions.length - shown.length;
  return [header, ...lines, ...(left > 0 ? [`+${left} more questions`] : [])].join("\n");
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
  if (view.model !== undefined) head.push(`model: ${view.model.provider}/${view.model.model}`);
  if (view.thinkingLevel !== undefined) head.push(`thinking: ${view.thinkingLevel}`);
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

  const questions = view.questions
    .slice(0, DETAIL_QUESTIONS_MAX)
    .map((question) => `question: ${question.id} (${question.blocking ? "blocking" : "non-blocking"}) asked ${isoOf(question.askedAt, timeZone)}: ${flat(question.text)}`);
  const left = view.questions.length - questions.length;
  return [...head, ...questions, ...(left > 0 ? [`+${left} more questions`] : [])].join("\n");
}

// One drawn part of an entry. A thought, a call and its result carry a label, so a turn that thinks, answers and calls a tool
// is not read as three unrelated sentences; the words the entry itself says stay unlabelled.
function partText(line: ConversationEntry, whole: boolean): string {
  const withText = (text: string): string => (whole ? text : clip(text, CARD_TEXT_MAX));
  if (line.kind === "thinking") return `thinking: ${withText(line.text)}`;
  if (line.kind === "tool_call") return `tool_call ${line.tool ?? "tool"} ${whole ? (line.args ?? "") : clip(line.args ?? "", CARD_TEXT_MAX)}`;
  if (line.kind === "tool_result") return `tool_result ${line.tool ?? "tool"}${line.isError === true ? " (failed)" : ""}: ${withText(line.text)}`;
  // One of Main's own questions (#306): the record it opened, or its close.
  if (line.question !== undefined) {
    const record = line.question;
    return record.event === "asked" ? `question ${record.id} (asked): ${withText(record.text ?? "")}` : `question ${record.id} closed by ${record.by ?? "withdrawn"}`;
  }
  // A Report's own words, not the relay lines Main already read when it arrived.
  if (line.report !== undefined) {
    const evidence = line.report.evidence;
    return [whole ? line.report.text : clip(line.report.text, CARD_TEXT_MAX), ...(evidence === undefined ? [] : [`evidence: ${withText(evidence)}`])].join("\n");
  }
  return withText(line.text);
}

// The kinds that name a whole entry, so a turn that opened with a thought still reads as what it is: `assistant`, not
// `thinking`, on the header line.
const WHOLE_ENTRY_KINDS = new Set<string>(["trigger", "assistant", "report", "system", "reset"]);

function entryBlock(entry: WindowEntry, whole: boolean, timeZone: string): string {
  const drawn = entry.lines;
  const named = drawn.find((line) => WHOLE_ENTRY_KINDS.has(line.kind));
  // A turn that only thought or only called a tool is still one `assistant` entry: its parts are what it drew, not what it
  // is. Any other entry draws its own kind on the header.
  const kind = named?.kind ?? (drawn.some((line) => line.kind === "thinking" || line.kind === "tool_call") ? "assistant" : (drawn[0]?.kind ?? "empty"));
  const at = named === undefined || named.at === 0 ? (drawn[0] === undefined || drawn[0].at === 0 ? "no time" : isoOf(drawn[0].at, timeZone)) : isoOf(named.at, timeZone);
  const head = `entry ${entry.id} ${kind} ${at}`;
  const parts = drawn.map((line) => partText(line, whole)).filter((part) => part.trim() !== "");
  // A reset draws a divider and no text: its header line alone is the whole entry.
  return parts.length === 0 ? head : [head, ...parts].join("\n");
}

/**
 * The text of `read_entry`: the entry asked for whole, as the console draws it, and any neighbours it was asked for with a
 * short first line each. The answer stays inside TOOL_OUTPUT_MAX characters, and the entry the call was for is what the
 * budget is spent on first: a window of long turns can never crowd it out or hide behind its own cut.
 */
export function formatEntryWindow(window: EntryWindow, entryId: number, timeZone: string = DEFAULT_TIME_ZONE): string {
  const target = String(entryId);
  const blocks = window.entries.map((entry) => ({ isTarget: entry.id === target, text: entryBlock(entry, entry.id === target, timeZone) }));
  const at = blocks.findIndex((block) => block.isTarget);
  // The tool refuses an id it did not find before it gets here; a window without it is drawn as it stands.
  if (at < 0) return blocks.map((block) => block.text).join("\n\n");
  const asked = blocks[at]!.text;
  const room = TOOL_OUTPUT_MAX - TAIL_RESERVE;
  const body = asked.length <= room ? asked : `${cutGrapheme(asked, room - 60)}\n... (first ${room - 60} of ${asked.length} characters)`;
  // The neighbours are context, and the nearest are the ones that explain the entry: add them outward while they fit.
  let left = room - body.length;
  const older: string[] = [];
  const newer: string[] = [];
  let roomForOlder = true;
  let roomForNewer = true;
  for (let step = 0; step < Math.max(at, blocks.length - at - 1); step += 1) {
    const before = blocks[at - 1 - step];
    if (roomForOlder && before !== undefined) {
      if (before.text.length + 2 > left) roomForOlder = false;
      else {
        older.unshift(before.text);
        left -= before.text.length + 2;
      }
    }
    const after = blocks[at + 1 + step];
    if (roomForNewer && after !== undefined) {
      if (after.text.length + 2 > left) roomForNewer = false;
      else {
        newer.push(after.text);
        left -= after.text.length + 2;
      }
    }
    if (!roomForOlder && !roomForNewer) break;
  }
  return [...older, body, ...newer].join("\n\n");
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
