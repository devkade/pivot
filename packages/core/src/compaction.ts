// The Main Session's compaction summary (S8 contract, section 3.4). A `beforeCompact` hook in `pivot.core` places a
// deterministic summary built from DURABLE state (the `tickets` stage read), so the facts that must survive (Ticket ids,
// Threads, open questions) never depend on a model's summary. No model call; when the hook cannot build the summary it
// returns `undefined` and Durable summarises with the model.
import type { Message } from "@earendil-works/pi-ai";
import { CompactionTask, hook } from "@earendil-works/pi-durable";
import type { HookRegistration } from "@earendil-works/pi-durable";
import type { TicketStatus, TicketSummary } from "./api.ts";
import { NOTE_MARK } from "./messages.ts";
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
const NOTE = "note: a snapshot taken at compaction; find_tickets, read_ticket and read_health show the current truth.";

export interface SummaryInput {
  readonly asOf: number;
  readonly open: readonly TicketSummary[];
  readonly openTotal: number;
  readonly ended: readonly TicketSummary[];
  readonly endedTotal: number;
  readonly digest: readonly string[];
}

interface Detail {
  readonly digest: number;
  readonly ended: number;
  readonly latest: boolean;
  readonly questionMax: number;
}

function render(input: SummaryInput, detail: Detail): string {
  const open = input.open.slice(0, SUMMARY_OPEN_MAX);
  const openTotal = Math.max(input.openTotal, input.open.length);
  const ended = input.ended.slice(0, detail.ended);
  const endedTotal = Math.max(input.endedTotal, input.ended.length);
  const digest = detail.digest === 0 ? [] : input.digest.slice(-Math.min(DIGEST_MAX, detail.digest));
  const lines = [`pivot-state asof=${isoOf(input.asOf)}`, `open-tickets: ${openTotal}`];
  for (const item of open) {
    const attached = item.threads.filter((thread) => thread !== item.startThread);
    lines.push(
      `ticket ${item.displayId} (${item.status}) "${item.title}" start=${item.startThread}${attached.length > 0 ? ` attached=${attached.join(",")}` : ""} updated=${isoOf(item.updatedAt)}`,
    );
    if (detail.latest && item.latest !== undefined) lines.push(`  latest: ${item.latest}`);
    for (const question of item.questions) {
      lines.push(`  question: ${question.id} (${question.blocking ? "blocking" : "non-blocking"}): ${clip(question.text, detail.questionMax)}`);
    }
  }
  if (openTotal > open.length) lines.push(`open-overflow: ${openTotal - open.length} more open tickets; call find_tickets`);
  lines.push(`ended-tickets: ${endedTotal} (newest ${ended.length} shown)`);
  for (const item of ended) {
    lines.push(`ticket ${item.displayId} (${item.status}) "${item.title}" updated=${isoOf(item.updatedAt)}`);
    if (detail.latest && item.latest !== undefined) lines.push(`  outcome: ${item.latest}`);
  }
  if (endedTotal > ended.length) lines.push(`older-ended: ${endedTotal - ended.length}; call find_tickets`);
  lines.push("digest:", ...digest, NOTE);
  return lines.join("\n");
}

/**
 * The summary text, at most `SUMMARY_MAX_CHARS`. When over, in this order: digest lines (oldest first), ended Tickets (oldest
 * first), `latest:` and `outcome:` lines, question text to 80 characters. The `ticket` line of each of the first
 * `SUMMARY_OPEN_MAX` open Tickets is never dropped; only a text still too long after all of that is cut.
 */
export function renderSummary(input: SummaryInput): string {
  const digest = input.digest.map((line) => clip(line, DIGEST_LINE_MAX));
  const bounded: SummaryInput = { ...input, digest };
  let digestShown = Math.min(digest.length, DIGEST_MAX);
  let endedShown = Math.min(input.ended.length, SUMMARY_ENDED_MAX);
  let text = render(bounded, { digest: digestShown, ended: endedShown, latest: true, questionMax: 400 });
  while (text.length > SUMMARY_MAX_CHARS && digestShown > 0) {
    digestShown -= 1;
    text = render(bounded, { digest: digestShown, ended: endedShown, latest: true, questionMax: 400 });
  }
  while (text.length > SUMMARY_MAX_CHARS && endedShown > 0) {
    endedShown -= 1;
    text = render(bounded, { digest: 0, ended: endedShown, latest: true, questionMax: 400 });
  }
  if (text.length > SUMMARY_MAX_CHARS) text = render(bounded, { digest: 0, ended: 0, latest: false, questionMax: 400 });
  if (text.length > SUMMARY_MAX_CHARS) text = render(bounded, { digest: 0, ended: 0, latest: false, questionMax: QUESTION_TRIM });
  return text.length > SUMMARY_MAX_CHARS ? `${text.slice(0, SUMMARY_MAX_CHARS - 3)}...` : text;
}

function textOf(message: Message): string {
  const content = message.content as string | { type: string; text?: string }[];
  return typeof content === "string" ? content : content.flatMap((part) => (part.type === "text" ? [part.text ?? ""] : [])).join("");
}

const firstLine = (text: string): string => clip(text.split("\n", 1)[0] ?? "", DIGEST_TEXT_MAX);

// A Report relay's first line (report.ts): a news report carries NOTE_MARK between the state and the `;`.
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
        const open = await openTickets(rt);
        const ended = await rt.api.read({ kind: "tickets", where: { status: ENDED_STATUSES }, limit: SUMMARY_ENDED_MAX });
        const summary = renderSummary({
          asOf: rt.now(),
          open: open.items,
          openTotal: open.total,
          ended: ended.items,
          endedTotal: ended.total,
          digest: digestOf(compaction.messages),
        });
        await rt.failpoint("compaction.after-summary");
        return { summary };
      } catch (error) {
        rt.reportExtension(error);
        return undefined;
      }
    },
  });
}
