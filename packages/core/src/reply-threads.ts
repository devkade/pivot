import { LiveDoc, type ConversationId, type Cursor, type EntryRecord, type Tx } from "@earendil-works/pi-durable";

export const REPLY_NUDGE_ENTRY = "pivot.reply-nudge";

/** Structured destinations carried by a Report, fault, Trigger, or previously restricted run's nudge. */
export function replyRoute(entry: EntryRecord): { restricted: boolean; threads: string[] } {
  const data = entry.data as { startThread?: unknown; replyThreads?: unknown; threadKey?: unknown; restrictReply?: unknown } | undefined;
  const strings = (value: unknown): string[] => Array.isArray(value) ? value.filter((item): item is string => typeof item === "string" && item !== "") : [];
  if (entry.kind === "pivot.report" || entry.kind === "pivot.fault") {
    const start = typeof data?.startThread === "string" ? [data.startThread] : [];
    return { restricted: true, threads: Array.isArray(data?.replyThreads) ? strings(data.replyThreads) : [...start, ...legacyReportThreads(entry.model?.[0]?.content)] };
  }
  if (entry.kind === "pivot.trigger" && typeof data?.threadKey === "string") return { restricted: false, threads: [data.threadKey] };
  if (entry.kind === REPLY_NUDGE_ENTRY) return { restricted: data?.restrictReply === true, threads: strings(data?.replyThreads) };
  return { restricted: false, threads: [] };
}

// The run's first placed entry is a durable boundary. Current entries carry structured routes.
// The bounded pages cover long tool turns without letting an earlier run's destinations into this one.
export async function cardThreadsOf(tx: Tx, conversationId: ConversationId): Promise<ReadonlySet<string> | undefined> {
  const first = (await tx.doc(LiveDoc, conversationId)).run?.first;
  if (first === undefined) return undefined;
  const allowed = new Set<string>();
  let restricted = false;
  const add = (entry: EntryRecord) => {
    const route = replyRoute(entry);
    restricted ||= route.restricted;
    for (const thread of route.threads) allowed.add(thread);
  };
  let cursor: Cursor | undefined;
  do {
    const page = await tx.scanEntries({ conversationId, minEntryId: first, order: "ascending" }, 40, cursor);
    cursor = page.next;
    for (const entry of page.items) add(entry);
  } while (cursor !== undefined);
  return restricted ? allowed : undefined;
}

// Old cards did not escape delimiters. Accept only unambiguous legacy keys, not fragments of an opaque key.
function legacyReportThreads(content: unknown): string[] {
  if (typeof content !== "string") return [];
  const line = content.slice(content.lastIndexOf("\n") + 1);
  const latest = /; latest message from ([^\s,;]+)$/.exec(line)?.[1];
  return line.startsWith("threads: start ") && latest !== undefined ? [latest] : [];
}

export function wrongThread(allowed: ReadonlySet<string> | undefined, thread: string): string | undefined {
  if (allowed === undefined || allowed.has(thread)) return undefined;
  if (allowed.size === 0) return "wrong_thread: the current report or fault has no reply destination. Nothing was sent.";
  return `wrong_thread: ${thread} is not a destination for this run; reply in ${[...allowed].join(" or ")}. Nothing was sent.`;
}
