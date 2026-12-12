// The Main Session's compaction summary (S8 contract, section 3.4). A `beforeCompact` hook in `pivot.core` places a
// deterministic summary built from DURABLE state (the `tickets` stage read), so the facts that must survive (Ticket ids,
// Threads, open questions) never depend on a model's summary. No model call; when the hook cannot build the summary it
// returns `undefined` and Durable summarises with the model.
import type { Message } from "@earendil-works/pi-ai";
import { CompactionTask, hook } from "@earendil-works/pi-durable";
import type { HookRegistration } from "@earendil-works/pi-durable";
import type { TicketStatus, TicketSummary } from "./api.ts";
import type { Runtime } from "./runtime-context.ts";
import { LIST_MAX_LIMIT, LIVE_STATUSES } from "./search.ts";
import { clip, isoOf } from "./view-text.ts";

export const SUMMARY_MAX_CHARS = 8000;
export const SUMMARY_OPEN_MAX = 40;
export const SUMMARY_ENDED_MAX = 10;
export const DIGEST_MAX = 20;
export const DIGEST_TEXT_MAX = 100;

const ENDED_STATUSES: readonly TicketStatus[] = ["completed", "dropped", "stopped"];
const QUESTION_TRIM = 80;
const DIGEST_LINE_MAX = 240;
const NOTE = "note: a snapshot taken at compaction; read_tickets and read_health show the current truth.";
// The header a `/clear` starts Main's context with (clear.ts): the same snapshot, no digest of what was said, and one
// line saying why the context holds nothing else.
export const CLEARED_LINE = "session: cleared on a person's request; earlier turns are not in this context";
export const CLEARED_NOTE = "note: a snapshot taken when the session was cleared; read_tickets and read_health show the current truth.";
// The line a person's instructions become on a manual compaction (`Core.compact`): Main's summary has no model to give them to.
export const KEPT_ON_REQUEST = "kept on request: ";

interface SummaryInput {
  readonly asOf: number;
  readonly open: readonly TicketSummary[];
  readonly openTotal: number;
  readonly ended: readonly TicketSummary[];
  readonly endedTotal: number;
  readonly digest: readonly string[];
  /** A person's instructions for this compaction, appended as one `kept on request:` line inside the bound. */
  readonly requested?: string;
}

interface Detail {
  readonly digest: number;
  readonly ended: number;
  // How many of the open Tickets are written: the rest are counted on `open-overflow`, which names `read_tickets`.
  readonly open: number;
  readonly latest: boolean;
  readonly questionMax: number;
}

function render(input: SummaryInput, detail: Detail, cleared = false): string {
  const open = input.open.slice(0, Math.min(detail.open, SUMMARY_OPEN_MAX));
  const openTotal = Math.max(input.openTotal, input.open.length);
  const ended = input.ended.slice(0, detail.ended);
  const endedTotal = Math.max(input.endedTotal, input.ended.length);
  const digest = detail.digest === 0 ? [] : input.digest.slice(-Math.min(DIGEST_MAX, detail.digest));
  const lines = [`pivot-state asof=${isoOf(input.asOf)}`, ...(cleared ? [CLEARED_LINE] : []), `open-tickets: ${openTotal}`];
  for (const item of open) {
    const attached = item.threads.filter((thread) => thread !== item.startThread);
    lines.push(
      `ticket ${item.displayId} (${item.status}) "${item.title}" start=${item.startThread}${attached.length > 0 ? ` attached=${attached.join(",")}` : ""} updated=${isoOf(item.updatedAt)}`,
    );
    if (item.model !== undefined) lines.push(`  model: ${item.model.provider}/${item.model.model}`);
    if (item.thinkingLevel !== undefined) lines.push(`  thinking: ${item.thinkingLevel}`);
    if (detail.latest && item.latest !== undefined) lines.push(`  latest: ${item.latest}`);
    for (const question of item.questions) {
      lines.push(`  question: ${question.id} (${question.blocking ? "blocking" : "non-blocking"}): ${clip(question.text, detail.questionMax)}`);
    }
  }
  if (openTotal > open.length) lines.push(`open-overflow: ${openTotal - open.length} more open tickets; call read_tickets`);
  lines.push(`ended-tickets: ${endedTotal} (newest ${ended.length} shown)`);
  for (const item of ended) {
    lines.push(`ticket ${item.displayId} (${item.status}) "${item.title}" updated=${isoOf(item.updatedAt)}`);
    if (item.model !== undefined) lines.push(`  model: ${item.model.provider}/${item.model.model}`);
    if (item.thinkingLevel !== undefined) lines.push(`  thinking: ${item.thinkingLevel}`);
    if (detail.latest && item.latest !== undefined) lines.push(`  outcome: ${item.latest}`);
  }
  if (endedTotal > ended.length) lines.push(`older-ended: ${endedTotal - ended.length}; call read_tickets`);
  if (cleared) lines.push(CLEARED_NOTE);
  else lines.push("digest:", ...digest, NOTE);
  return lines.join("\n");
}

/**
 * The summary text, at most `SUMMARY_MAX_CHARS`. When over, in this order: digest lines (oldest first), ended Tickets (oldest
 * first), `latest:` and `outcome:` lines, question text to 80 characters, then whole open-Ticket blocks (oldest first, from
 * the end of what `SUMMARY_OPEN_MAX` shows). Because only whole blocks go, the text always ends on a complete line: the
 * footer that sends Main to `read_tickets`, and the `open-overflow` line above it, count what was left out. A person's
 * `requested` instructions end it as one `kept on request:` line, and the snapshot above shrinks by that line's length.
 */
export function renderSummary(input: SummaryInput): string {
  if (input.requested === undefined) return renderBounded(input, SUMMARY_MAX_CHARS);
  // One line, so a reader of the snapshot (and the next compaction's digest) sees where the person's words begin and end.
  const note = `${KEPT_ON_REQUEST}${input.requested.replace(/\s+/g, " ").trim()}`;
  return `${renderBounded(input, SUMMARY_MAX_CHARS - note.length - 1)}\n${note}`;
}

export type ClearHeaderInput = Omit<SummaryInput, "digest" | "requested">;

/**
 * The text `/clear` starts Main's new context with (clear.ts): the snapshot a compaction writes, without the digest of what
 * was said, and with one line saying the earlier turns are gone. Bounded like a summary; ends re-read the open Tickets.
 */
export function renderClearHeader(input: ClearHeaderInput): string {
  return renderBounded({ ...input, digest: [] }, SUMMARY_MAX_CHARS, true);
}

/** The durable state a summary or a `/clear` header is built from: open Tickets, then the newest ended ones. */
export interface TicketStateSnapshot {
  readonly asOf: number;
  readonly open: readonly TicketSummary[];
  readonly openTotal: number;
  readonly ended: readonly TicketSummary[];
  readonly endedTotal: number;
}

function renderBounded(input: SummaryInput, max: number, cleared = false): string {
  const digest = input.digest.map((line) => clip(line, DIGEST_LINE_MAX));
  const bounded: SummaryInput = { ...input, digest };
  let digestShown = Math.min(digest.length, DIGEST_MAX);
  let endedShown = Math.min(input.ended.length, SUMMARY_ENDED_MAX);
  // Every open Ticket dropable but one: the header, the counts and the footer alone fit what `requested` can leave, so
  // the loop below always ends inside `max` and nothing is ever cut at a character offset.
  let openShown = Math.min(input.open.length, SUMMARY_OPEN_MAX);
  const draw = (latest: boolean, questionMax: number): string => render(bounded, { digest: digestShown, ended: endedShown, open: openShown, latest, questionMax }, cleared);
  let text = draw(true, 400);
  while (text.length > max && digestShown > 0) {
    digestShown -= 1;
    text = draw(true, 400);
  }
  while (text.length > max && endedShown > 0) {
    endedShown -= 1;
    text = draw(true, 400);
  }
  if (text.length > max) text = draw(false, 400);
  if (text.length > max) text = draw(false, QUESTION_TRIM);
  // Whole Ticket blocks last, oldest first, so what stays reads whole and `open-overflow` tells Main how many Tickets
  // and which tool still has them.
  while (text.length > max && openShown > 0) {
    openShown -= 1;
    text = draw(false, QUESTION_TRIM);
  }
  return text;
}

function textOf(message: Message): string {
  const content = message.content as string | { type: string; text?: string }[];
  return typeof content === "string" ? content : content.flatMap((part) => (part.type === "text" ? [part.text ?? ""] : [])).join("");
}

const firstLine = (text: string): string => clip(text.split("\n", 1)[0] ?? "", DIGEST_TEXT_MAX);

// Accept the old note marker when compacting stored history; new progress relays have no separate kind.
const NOTE_MARK = " (a note from the executor, not a heartbeat)";
const REPORT_HEAD = new RegExp(
  `^\\[report ticket (\\S+)\\] state: (\\w+)(?:${RegExp.escape(NOTE_MARK)})?; (?:reply in thread \\S+|answer in plain text in this conversation)\\n?`,
);

/**
 * The digest lines of a compacted range, oldest first, at most `DIGEST_MAX` (the newest). User messages that are Trigger,
 * Report or fault relays become one line each; the `· ` lines of an earlier summary are carried forward; the rest is ignored.
 */
export function digestOf(messages: readonly Message[]): string[] {
  const lines: string[] = [];
  for (const message of messages) {
    if (message.role !== "user") continue;
    const text = textOf(message);
    const trigger = /^\[trigger (\S+)\] from (.*) in thread (\S+)/.exec(text);
    if (trigger) {
      const body = text.includes("\n\n") ? text.slice(text.indexOf("\n\n") + 2) : "";
      lines.push(`· trigger ${trigger[1]} ${trigger[2]} @${trigger[3]}: ${firstLine(body)}`);
      continue;
    }
    const report = REPORT_HEAD.exec(text);
    if (report) {
      lines.push(`· report ${report[1]} ${report[2]}: ${firstLine(text.slice(report[0].length))}`);
      continue;
    }
    const fault = /^\[fault ticket (\S+)\]/.exec(text);
    if (fault) {
      lines.push(`· fault ${fault[1]}`);
      continue;
    }
    if (text.includes("<summary>")) for (const line of text.split("\n")) if (line.startsWith("· ")) lines.push(line);
  }
  return lines.slice(-DIGEST_MAX);
}

async function openTickets(rt: Runtime): Promise<{ items: TicketSummary[]; total: number }> {
  const items: TicketSummary[] = [];
  let total = 0;
  let cursor: string | undefined;
  while (items.length < SUMMARY_OPEN_MAX) {
    const page = await rt.api.read({
      kind: "tickets",
      where: { status: LIVE_STATUSES },
      limit: Math.min(LIST_MAX_LIMIT, SUMMARY_OPEN_MAX - items.length),
      ...(cursor === undefined ? {} : { cursor }),
    });
    items.push(...page.items);
    total = page.total;
    if (page.next === undefined) break;
    cursor = page.next;
  }
  return { items, total };
}

// Read by the `beforeCompact` hook and by `/clear`: one place, so the two headers can never disagree about the state.
export async function readTicketSnapshot(rt: Runtime): Promise<TicketStateSnapshot> {
  const open = await openTickets(rt);
  const ended = await rt.api.read({ kind: "tickets", where: { status: ENDED_STATUSES }, limit: SUMMARY_ENDED_MAX });
  return { asOf: rt.now(), open: open.items, openTotal: open.total, ended: ended.items, endedTotal: ended.total };
}

/**
 * The `beforeCompact` hook of the Main Session. It never fails the compaction: any error (a read, the render, a failpoint) is
 * reported through `onReport` and the hook returns `undefined`, so Durable summarises with the model.
 */
export function createCompactionHook(runtimeOf: () => Runtime): HookRegistration {
  return hook(CompactionTask, {
    async beforeCompact(compaction) {
      const rt = runtimeOf();
      try {
        await rt.failpoint("compaction.before-summary");
        const snapshot = await readTicketSnapshot(rt);
        const summary = renderSummary({
          asOf: snapshot.asOf,
          open: snapshot.open,
          openTotal: snapshot.openTotal,
          ended: snapshot.ended,
          endedTotal: snapshot.endedTotal,
          digest: digestOf(compaction.messages),
          ...(compaction.instructions === undefined ? {} : { requested: compaction.instructions }),
        });
        await rt.failpoint("compaction.after-summary");
        return { kind: "summary", summary };
      } catch (error) {
        rt.reportExtension(error);
        return undefined;
      }
    },
  });
}
