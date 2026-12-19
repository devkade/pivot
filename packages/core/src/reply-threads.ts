import { LiveDoc, type ConversationId, type Cursor, type EntryRecord, type Tx } from "@earendil-works/pi-durable";
import { ThreadDoc, TicketThreadsDoc, type ThreadState, type TicketThreadsState } from "./docs.ts";
import { threadDocKeyOf } from "./ids.ts";

export const REPLY_NUDGE_ENTRY = "pivot.reply-nudge";

type LegacyRecords = {
  ticketThreads(ticketId: string): Promise<Readonly<TicketThreadsState> | undefined>;
  thread(threadKey: string): Promise<Readonly<ThreadState> | undefined>;
};

type RouteData = {
  startThread?: unknown;
  replyThreads?: unknown;
  threadKey?: unknown;
  threadKeys?: unknown;
  restrictReply?: unknown;
  ticketId?: unknown;
  state?: unknown;
  triggerRef?: unknown;
  text?: unknown;
  evidence?: unknown;
  hasChannel?: unknown;
};

/** A reference can send only this accepted text to this one destination. */
export type ReportRelay = { ref: string; thread: string; text: string };

/** Only durable Report entries and Core's own reminders can grant a relay. Never parse user-authored prose. */
export function relaysOf(entry: EntryRecord): ReportRelay[] {
  const data = entry.data as { relay?: ReportRelay; obligations?: { relay?: ReportRelay }[] } | undefined;
  if (entry.kind === "pivot.report" && data?.relay) return [data.relay];
  if (entry.kind === REPLY_NUDGE_ENTRY) return data?.obligations?.flatMap(o => o.relay ? [o.relay] : []) ?? [];
  return [];
}

type TicketReply = { triggerRef: string; startThread: string };

/** Destinations carried by a Report, fault, Trigger, or previously restricted run's nudge. */
export async function replyRoute(entry: EntryRecord, records: LegacyRecords): Promise<{ restricted: boolean; threads: string[] }> {
  const data = entry.data as RouteData | undefined;
  const strings = (value: unknown): string[] => Array.isArray(value) ? value.filter((item): item is string => typeof item === "string" && item !== "") : [];
  if (entry.kind === "pivot.report" || entry.kind === "pivot.fault") {
    if (Array.isArray(data?.replyThreads)) return { restricted: true, threads: strings(data.replyThreads) };
    if (typeof data?.startThread !== "string" || data.startThread === "") return { restricted: true, threads: [] };
    const legacy = entry.kind === "pivot.report" ? await legacyReportThreads(entry.model?.[0]?.content, data.startThread, data, records) : [];
    return { restricted: true, threads: [data.startThread, ...legacy] };
  }
  if (entry.kind === "pivot.trigger" && typeof data?.threadKey === "string") return { restricted: false, threads: [data.threadKey] };
  // The old nudge stored only its named destinations; it did not distinguish Trigger from Report retries.
  if (entry.kind === REPLY_NUDGE_ENTRY) return { restricted: data?.restrictReply !== false, threads: strings(data?.replyThreads ?? data?.threadKeys) };
  return { restricted: false, threads: [] };
}

export function triggerRefIn(entry: EntryRecord): string | undefined {
  const ref = (entry.data as RouteData | undefined)?.triggerRef;
  return entry.kind === "pivot.trigger" && typeof ref === "string" ? ref : undefined;
}

export function ticketReplyOf(entry: EntryRecord): TicketReply | undefined {
  if (entry.kind !== "pivot.ticket-created") return undefined;
  const data = entry.data as RouteData | undefined;
  const { triggerRef, startThread } = data ?? {};
  return data?.hasChannel === true && typeof triggerRef === "string" && typeof startThread === "string" && startThread !== "" ? { triggerRef, startThread } : undefined;
}

// The run's first placed entry is a durable boundary. Current entries carry structured routes.
// The bounded pages cover long tool turns without letting an earlier run's destinations into this one.
export async function cardThreadsOf(tx: Tx, conversationId: ConversationId, relays?: ReportRelay[], requireDestination = false): Promise<ReadonlySet<string> | undefined> {
  const first = (await tx.doc(LiveDoc, conversationId)).run?.first;
  if (first === undefined) return requireDestination ? new Set() : undefined;
  const allowed = new Set<string>();
  let restricted = false;
  const records: LegacyRecords = {
    ticketThreads: (ticketId) => tx.doc(TicketThreadsDoc, ticketId, null),
    thread: (threadKey) => tx.doc(ThreadDoc, threadDocKeyOf(threadKey), null),
  };
  let cursor: Cursor | undefined;
  do {
    const page = await tx.scanEntries({ conversationId, minEntryId: first, order: "ascending" }, 40, cursor);
    cursor = page.next;
    for (const entry of page.items) {
      relays?.push(...relaysOf(entry));
      const route = await replyRoute(entry, records);
      restricted ||= route.restricted;
      for (const thread of route.threads) allowed.add(thread);
      const ticket = ticketReplyOf(entry);
      if (ticket !== undefined) allowed.add(ticket.startThread);
    }
  } while (cursor !== undefined);
  return restricted || requireDestination ? allowed : undefined;
}

const ATTACHED = "; attached ";
const LATEST = "; latest message from ";
const SEPARATOR = ", ";

// Main's old Report writer did not escape keys or delimiters. The Start Thread anchors the footer; its values
// are never trimmed or tokenized on whitespace. Attachments are appended, so a queued card can name an older
// prefix of the Ticket's attachment list, but cannot name new attachments absent from the card.
async function legacyReportThreads(content: unknown, start: string, data: RouteData, records: LegacyRecords): Promise<string[]> {
  if (typeof content !== "string") return [];
  const prefix = `\nthreads: start ${start}`;
  // The old writer records unescaped report text and evidence ahead of the footer.
  const replyHeader = /^[^\n]*; reply in thread /.exec(content);
  const bodyAt = replyHeader && content.startsWith(`${start}\n`, replyHeader[0].length)
    ? replyHeader[0].length + start.length + 1
    : content.indexOf("\n") + 1;
  const textLength = typeof data.text === "string" ? data.text.length : 0;
  const evidenceLength = typeof data.evidence === "string" ? "\nevidence: ".length + data.evidence.length : 0;
  const at = content.indexOf(prefix, bodyAt + textLength + evidenceLength);
  if (at === -1 || content.indexOf(prefix, at + prefix.length) !== -1) return [];
  const tail = content.slice(at + prefix.length);
  const includeLatest = data.state !== "progress";
  if (tail.startsWith(LATEST)) return includeLatest && tail.length > LATEST.length ? [tail.slice(LATEST.length)] : [];
  if (!tail.startsWith(ATTACHED)) return [];
  const body = tail.slice(ATTACHED.length);
  if (body === "") return [];
  if (!body.includes(SEPARATOR) && !body.includes(LATEST)) return [body];
  if (typeof data.ticketId !== "string") return [];
  const ticket = await records.ticketThreads(data.ticketId);
  if (ticket?.threads[0]?.threadKey !== start) return [];
  return corroboratedThreads(body, ticket, records, includeLatest);
}

async function corroboratedThreads(body: string, ticket: Readonly<TicketThreadsState>, records: LegacyRecords, includeLatest: boolean): Promise<string[]> {
  const attached: string[] = [];
  let suffix = body;
  let latest: string | undefined;
  for (const { threadKey, kind } of ticket.threads) {
    if (kind !== "attached") continue;
    if (!suffix.startsWith(threadKey)) break;
    suffix = suffix.slice(threadKey.length);
    attached.push(threadKey);
    if (suffix === "") return attached;
    if (suffix.startsWith(LATEST)) {
      latest = suffix.slice(LATEST.length);
      break;
    }
    if (!suffix.startsWith(SEPARATOR)) break;
    suffix = suffix.slice(SEPARATOR.length);
  }
  if (latest === undefined || latest === "" || (await records.thread(latest))?.threadKey !== latest) return [];
  return includeLatest ? [...attached, latest] : attached;
}

export function wrongThread(allowed: ReadonlySet<string> | undefined, thread: string): string | undefined {
  if (allowed === undefined || allowed.has(thread)) return undefined;
  if (allowed.size === 0) return "wrong_thread: the current report or fault has no reply destination. Nothing was sent.";
  return `wrong_thread: ${thread} is not a destination for this run; reply in ${[...allowed].join(" or ")}. Nothing was sent.`;
}
