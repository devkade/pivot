import type { Message } from "@earendil-works/pi-ai";
import { AssistantEntry, CompactionEntry, ResetEntry, SystemEntry, ToolResultEntry, UserEntry } from "@earendil-works/pi-durable";
import type { Conversation, ConversationId, EntryId, EntryRecord } from "@earendil-works/pi-durable";
import type { ConversationEntry, ConversationRef, EntriesPage, EntriesQuery, EntryKind, EntryWatch, WatchEntriesInput } from "./api.ts";
import { CTX } from "./ctx.ts";
import { CoreError } from "./errors.ts";
import type { Runtime } from "./runtime-context.ts";
import { findTicketIn, laneIn } from "./ticket-lookup.ts";

const ENTRY_TEXT_MAX = 8000;
export const ENTRY_ARGS_MAX = 4000;
const ENTRIES_LIMIT_DEFAULT = 50;
const ENTRIES_LIMIT_MAX = 200;
// The replay window of a watch: it holds the newest REPLAY_MIN entries at the start and grows to REPLAY_MAX before it drops old ones.
const REPLAY_MIN = 100;
const REPLAY_MAX = 1000;

const cut = (text: string, max: number): string => (text.length > max ? `${text.slice(0, max - 3)}...` : text);

const textOf = (message: Message | undefined): string => {
  if (message === undefined) return "";
  const content = message.content as string | { type: string; text?: string }[];
  return typeof content === "string" ? content : content.flatMap((part) => (part.type === "text" ? [part.text ?? ""] : [])).join("");
};

function userKind(text: string): EntryKind {
  if (text.startsWith("[report ticket ")) return "report";
  if (text.startsWith("[ticket ")) return "system";
  return "trigger";
}

/** One stored entry as rendered lines, oldest first. Bookkeeping entries render to nothing. */
function renderEntry(entry: EntryRecord): ConversationEntry[] {
  const message = entry.model?.[0];
  const at = (message as { timestamp?: number } | undefined)?.timestamp ?? 0;
  const id = String(entry.id);
  if (entry.kind === "pivot.trigger") {
    const raw = (entry.data as { text?: unknown } | undefined)?.text;
    return [{ id, at, kind: "trigger", text: cut(typeof raw === "string" ? raw : textOf(message), ENTRY_TEXT_MAX) }];
  }
  // An operator's message went to a Ticket's Executor, not to Main: Main's own conversation holds only the notice, so it
  // reads as a note rather than as something a person said in a thread (pivot.trigger, above).
  if (entry.kind === "pivot.operator-input") return [{ id, at, kind: "system", text: cut(textOf(message), ENTRY_TEXT_MAX) }];
  if (entry.kind === "pivot.report") return [{ id, at, kind: "report", text: cut(textOf(message), ENTRY_TEXT_MAX) }];
  if (entry.kind === "pivot.ticket-created" || entry.kind === "pivot.fault") return [{ id, at, kind: "system", text: cut(textOf(message), ENTRY_TEXT_MAX) }];
  if (UserEntry.is(entry)) {
    const text = textOf(message);
    return [{ id, at, kind: userKind(text), text: cut(text, ENTRY_TEXT_MAX) }];
  }
  if (AssistantEntry.is(entry)) {
    if (message?.role !== "assistant") return [];
    const lines: ConversationEntry[] = [];
    message.content.forEach((part, index) => {
      if (part.type === "text") {
        if (part.text.length > 0) lines.push({ id: `${id}.${index}`, at, kind: "assistant", text: cut(part.text, ENTRY_TEXT_MAX) });
      } else if (part.type === "thinking") {
        const text = part.redacted === true ? "(redacted)" : part.thinking;
        if (text.length > 0) lines.push({ id: `${id}.${index}`, at, kind: "thinking", text: cut(text, ENTRY_TEXT_MAX) });
      } else if (part.type === "toolCall") {
        lines.push({ id: `${id}.${index}`, at, kind: "tool_call", text: "", tool: part.name, callId: part.id, args: cut(JSON.stringify(part.arguments), ENTRY_ARGS_MAX) });
      }
    });
    return lines;
  }
  if (ToolResultEntry.is(entry)) {
    const result = message?.role === "toolResult" ? message : undefined;
    return [
      {
        id,
        at,
        kind: "tool_result",
        text: cut(textOf(message), ENTRY_TEXT_MAX),
        ...(result === undefined ? {} : { tool: result.toolName, callId: result.toolCallId }),
        ...(result?.isError === true ? { isError: true } : {}),
      },
    ];
  }
  if (CompactionEntry.is(entry)) return [{ id, at, kind: "system", text: cut(textOf(message), ENTRY_TEXT_MAX) }];
  if (ResetEntry.is(entry)) return [{ id, at, kind: "system", text: cut(textOf(message) || "context reset", ENTRY_TEXT_MAX) }];
  if (SystemEntry.is(entry)) return [{ id, at, kind: "system", text: "prompt or tools changed" }];
  if (message?.role === "user") {
    const text = textOf(message);
    return [{ id, at, kind: userKind(text), text: cut(text, ENTRY_TEXT_MAX) }];
  }
  return [];
}

function validRef(ref: unknown): ConversationRef {
  if (ref === "main") return ref;
  if (typeof ref === "object" && ref !== null && typeof (ref as { ticketId?: unknown }).ticketId === "string" && (ref as { ticketId: string }).ticketId.length > 0) {
    return { ticketId: (ref as { ticketId: string }).ticketId };
  }
  throw new CoreError("invalid_input", 'entries: conversation must be "main" or {ticketId}');
}

// An entry id as the cursor and `after` carry it: the stored entry's id, with an optional `.part` suffix.
function entryIdOf(value: string, what: string): number {
  if (!/^\d+(\.\d+)?$/.test(value)) throw new CoreError("invalid_input", `entries: ${what} is not an entry id`);
  return Number(value.split(".")[0]);
}

// undefined: the Ticket's Executor conversation does not exist (yet).
async function conversationOf(rt: Runtime, ref: ConversationRef): Promise<Conversation | undefined> {
  if (ref === "main") return rt.root;
  const lane = await rt.harness.commit(async (tx) => {
    const record = await findTicketIn(tx, ref.ticketId);
    if (!record) return "unknown" as const;
    return laneIn(tx, record);
  }, CTX);
  if (lane === "unknown") throw new CoreError("unknown_ticket", `entries: no Ticket ${ref.ticketId}`);
  if (lane === null) return undefined;
  return rt.harness.conversation(lane as ConversationId, CTX);
}

export async function readEntries(rt: Runtime, query: EntriesQuery): Promise<EntriesPage> {
  const ref = validRef(query.conversation);
  const limit = query.limit ?? ENTRIES_LIMIT_DEFAULT;
  if (!Number.isInteger(limit) || limit < 1 || limit > ENTRIES_LIMIT_MAX) {
    throw new CoreError("invalid_input", `entries: limit must be an integer from 1 to ${ENTRIES_LIMIT_MAX}`);
  }
  const before = query.before === undefined ? undefined : entryIdOf(query.before, "before");
  const conversation = await conversationOf(rt, ref);
  if (conversation === undefined) return { items: [] };
  const page = await conversation.entries(before === undefined ? {} : { maxEntryId: (before - 1) as EntryId }, limit, undefined, CTX);
  const oldest = page.items.at(-1);
  return {
    items: page.items.flatMap((entry) => renderEntry(entry).reverse()),
    ...(page.next !== undefined && oldest !== undefined ? { next: String(oldest.id) } : {}),
  };
}

export async function watchEntries(rt: Runtime, input: WatchEntriesInput, listener: (entries: readonly ConversationEntry[]) => void): Promise<EntryWatch> {
  const ref = validRef(input.conversation);
  const after = input.after === undefined ? undefined : entryIdOf(input.after, "after");
  const conversation = await conversationOf(rt, ref);
  if (conversation === undefined) throw new CoreError("unavailable", "entries: the Ticket's Executor conversation does not exist yet");
  const handle = await conversation.watch(CTX, after === undefined ? { min: REPLAY_MIN, max: REPLAY_MAX } : { from: (after + 1) as EntryId, min: REPLAY_MIN, max: REPLAY_MAX });

  let last = after ?? (handle.value.entries.at(-1)?.id ?? 0);
  const deliver = (entries: readonly EntryRecord[]): void => {
    const fresh = entries.filter((entry) => entry.id > last);
    if (fresh.length === 0) return;
    last = Math.max(...fresh.map((entry) => entry.id));
    const lines = fresh.flatMap(renderEntry);
    if (lines.length === 0) return;
    try {
      listener(lines);
    } catch (error) {
      // a listener that throws must not end the watch
      rt.reportExtension(error);
    }
  };
  if (after !== undefined) deliver(handle.value.entries);
  handle.start(async (call) => {
    if (call.kind === "value") deliver(call.value.entries);
  });
  return {
    closed: handle.closed.then(() => undefined),
    stop: () => handle.stop().then(() => undefined),
  };
}
