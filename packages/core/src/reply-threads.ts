import { LiveDoc, type ConversationId, type Cursor, type Tx } from "@earendil-works/pi-durable";
import { REPLY_NUDGE_ENTRY } from "./reply-nudge.ts";

// The run's first placed entry is a durable boundary. Read typed routing metadata, never rendered card text.
// The bounded pages cover long tool turns without letting an earlier run's destinations into this one.
export async function cardThreadsOf(tx: Tx, conversationId: ConversationId): Promise<ReadonlySet<string> | undefined> {
  const first = (await tx.doc(LiveDoc, conversationId)).run?.first;
  if (first === undefined) return undefined;
  const allowed = new Set<string>();
  let restricted = false;
  const add = (thread: unknown) => {
    if (typeof thread === "string" && thread !== "") allowed.add(thread);
  };
  let cursor: Cursor | undefined;
  do {
    const page = await tx.scanEntries({ conversationId, minEntryId: first, order: "ascending" }, 40, cursor);
    cursor = page.next;
    for (const entry of page.items) {
      const data = entry.data as { startThread?: unknown; replyThreads?: unknown; threadKey?: unknown; threadKeys?: unknown; restrictReply?: unknown } | undefined;
      switch (entry.kind) {
        case "pivot.report":
        case "pivot.fault":
          restricted = true;
          if (Array.isArray(data?.replyThreads)) for (const thread of data.replyThreads) add(thread);
          else {
            add(data?.startThread);
            if (entry.kind === "pivot.report") for (const thread of legacyReportThreads(entry.model?.[0]?.content)) add(thread);
          }
          break;
        case "pivot.trigger":
          add(data?.threadKey);
          break;
        case REPLY_NUDGE_ENTRY:
          restricted ||= data?.restrictReply === true;
          if (Array.isArray(data?.threadKeys)) for (const thread of data.threadKeys) add(thread);
          break;
      }
    }
  } while (cursor !== undefined);
  return restricted ? allowed : undefined;
}

// Older queued Reports have no routing array, but their last line is always the core's footer, after the body and evidence.
function legacyReportThreads(content: unknown): string[] {
  if (typeof content !== "string") return [];
  const line = content.slice(content.lastIndexOf("\n") + 1);
  if (!line.startsWith("threads: start ")) return [];
  return line.split("; ").slice(1).flatMap((part) => /^(?:attached|latest message from) (.+)$/.exec(part)?.[1]?.split(", ") ?? []);
}

export function wrongThread(allowed: ReadonlySet<string> | undefined, thread: string): string | undefined {
  if (allowed === undefined || allowed.has(thread)) return undefined;
  if (allowed.size === 0) return "wrong_thread: the current report or fault has no reply destination. Nothing was sent.";
  return `wrong_thread: ${thread} is not a destination for this run; reply in ${[...allowed].join(" or ")}. Nothing was sent.`;
}
