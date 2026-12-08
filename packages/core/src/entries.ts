import type { Message } from "@earendil-works/pi-ai";
import { AssistantEntry, CompactionEntry, LiveDoc, ResetEntry, SystemEntry, ToolResultEntry, UserEntry } from "@earendil-works/pi-durable";
import type { EntryId, EntryRecord, LiveState } from "@earendil-works/pi-durable";
import type { BlockEvent } from "@pivot/extension-api";
import type { ConversationEntry, EntriesPage, EntriesQuery, EntryKind, EntryWatch, PartialAnswer, WatchEntriesInput } from "./api.ts";
import { BlockStream, outputSnapshotOf } from "./block-stream.ts";
import { partialAnswerOf, samePartialAnswer } from "./partial-answer.ts";
import { conversationOf, validConversationRef } from "./conversations.ts";
import { CTX } from "./ctx.ts";
import { CoreError } from "./errors.ts";
import { readInterviewSurface } from "./interview-surface.ts";
import { readReportPicture } from "./report-picture.ts";
import { lowerReportSurface, readReportSurface, surfaceJson } from "./report-surface.ts";
import type { Runtime } from "./runtime-context.ts";

const ENTRIES_LIMIT_DEFAULT = 50;
const ENTRIES_LIMIT_MAX = 200;
// The replay window of a watch: it holds the newest REPLAY_MIN entries at the start and grows to REPLAY_MAX before it drops old ones.
const REPLAY_MIN = 100;
const REPLAY_MAX = 1000;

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

// What the Executor reported, from the entry's own fields: Main's input text adds relay lines (status, title, threads)
// that are meant for Main, not for the person reading the Report.
function reportOf(data: unknown): Pick<ConversationEntry, "report"> {
  const { state, text, evidence, ticketId, picture, surface, interview, seq, at } = (data ?? {}) as {
    state?: unknown;
    text?: unknown;
    evidence?: unknown;
    ticketId?: unknown;
    picture?: unknown;
    surface?: unknown;
    interview?: unknown;
    seq?: unknown;
    at?: unknown;
  };
  if (typeof state !== "string" || typeof text !== "string") return {};
  const drawn = readReportPicture(picture);
  const stored = readReportSurface(surface);
  const asked = readInterviewSurface(interview);
  // A Report written before surfaces existed has only text, evidence and picture. Lower it here, at the read, so the page
  // has one way to draw a Report. A lowering failure keeps the summary and drops the structured parts, as before.
  const lowered = stored === undefined && typeof ticketId === "string" && ticketId !== ""
    ? (() => {
        try {
          return surfaceJson(lowerReportSurface({
            ticketId,
            seq: typeof seq === "number" ? seq : 0,
            state,
            text,
            evidence: typeof evidence === "string" && evidence !== "" ? evidence : null,
            parts: undefined,
            picture: drawn,
            at: typeof at === "number" ? at : 0,
          }));
        } catch {
          return undefined;
        }
      })()
    : undefined;
  return {
    report: {
      state,
      text,
      ...(typeof evidence === "string" && evidence !== "" ? { evidence } : {}),
      ...(typeof ticketId === "string" && ticketId !== "" ? { ticketId } : {}),
      ...(drawn === undefined ? {} : { picture: drawn }),
      ...(stored === undefined && lowered === undefined ? {} : { surface: stored ?? readReportSurface(lowered) }),
      ...(asked === undefined ? {} : { interview: asked }),
    },
  };
}

/** One stored entry as rendered lines, oldest first. Bookkeeping entries render to nothing. */
function renderEntry(entry: EntryRecord): ConversationEntry[] {
  const message = entry.model?.[0];
  const at = (message as { timestamp?: number } | undefined)?.timestamp ?? 0;
  const id = String(entry.id);
  if (entry.kind === "pivot.trigger") {
    const raw = (entry.data as { text?: unknown } | undefined)?.text;
    return [{ id, at, kind: "trigger", text: typeof raw === "string" ? raw : textOf(message) }];
  }
  // The user's message went straight to a Ticket's Executor, not to Main: Main's own conversation holds only the notice, so it
  // reads as a note rather than as something a person said in a thread (pivot.trigger, above).
  if (entry.kind === "pivot.user-input") return [{ id, at, kind: "system", text: textOf(message) }];
  if (entry.kind === "pivot.report") return [{ id, at, kind: "report", text: textOf(message), ...reportOf(entry.data) }];
  if (entry.kind === "pivot.ticket-created" || entry.kind === "pivot.fault") return [{ id, at, kind: "system", text: textOf(message) }];
  if (UserEntry.is(entry)) {
    const text = textOf(message);
    return [{ id, at, kind: userKind(text), text }];
  }
  if (AssistantEntry.is(entry)) {
    if (message?.role !== "assistant") return [];
    // Which model answered and what the turn cost: detail only the console reads, since no model prompt is built from a
    // rendered entry.
    const model = `${message.provider}/${message.model}`;
    const usage = {
      input: message.usage.input,
      output: message.usage.output,
      cacheRead: message.usage.cacheRead,
      cacheWrite: message.usage.cacheWrite,
      totalTokens: message.usage.totalTokens,
      cost: message.usage.cost.total,
    };
    const turn = { model, ...(message.thinkingLevel === undefined ? {} : { thinkingLevel: message.thinkingLevel }), usage };
    const lines: ConversationEntry[] = [];
    message.content.forEach((part, index) => {
      if (part.type === "text") {
        if (part.text.length > 0) lines.push({ id: `${id}.${index}`, at, kind: "assistant", text: part.text, ...turn });
      } else if (part.type === "thinking") {
        const text = part.redacted === true ? "(redacted)" : part.thinking;
        // A whitespace-only part is a provider artefact, not something that was thought: emitting it draws an empty
        // `thinking` line and makes a count of thoughts wrong. The page applies the same rule for an older core.
        if (text.trim().length > 0) lines.push({ id: `${id}.${index}`, at, kind: "thinking", text, model });
      } else if (part.type === "toolCall") {
        lines.push({ id: `${id}.${index}`, at, kind: "tool_call", text: "", tool: part.name, callId: part.id, args: JSON.stringify(part.arguments) });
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
        text: textOf(message),
        ...(result === undefined ? {} : { tool: result.toolName, callId: result.toolCallId }),
        ...(result?.isError === true ? { isError: true } : {}),
      },
    ];
  }
  if (CompactionEntry.is(entry)) return [{ id, at, kind: "system", text: textOf(message) }];
  if (ResetEntry.is(entry)) return [{ id, at, kind: "system", text: textOf(message) || "context reset" }];
  if (SystemEntry.is(entry)) return [{ id, at, kind: "system", text: "prompt or tools changed" }];
  if (message?.role === "user") {
    const text = textOf(message);
    return [{ id, at, kind: userKind(text), text }];
  }
  return [];
}

// An entry id as the cursor and `after` carry it: the stored entry's id, with an optional `.part` suffix.
function entryIdOf(value: string, what: string): number {
  if (!/^\d+(\.\d+)?$/.test(value)) throw new CoreError("invalid_input", `entries: ${what} is not an entry id`);
  return Number(value.split(".")[0]);
}

export async function readEntries(rt: Runtime, query: EntriesQuery): Promise<EntriesPage> {
  const ref = validConversationRef(query.conversation, "entries");
  const limit = query.limit ?? ENTRIES_LIMIT_DEFAULT;
  if (!Number.isInteger(limit) || limit < 1 || limit > ENTRIES_LIMIT_MAX) {
    throw new CoreError("invalid_input", `entries: limit must be an integer from 1 to ${ENTRIES_LIMIT_MAX}`);
  }
  const before = query.before === undefined ? undefined : entryIdOf(query.before, "before");
  const conversation = await conversationOf(rt, ref, "entries");
  if (conversation === undefined) return { items: [] };
  const page = await conversation.entries(before === undefined ? {} : { maxEntryId: (before - 1) as EntryId }, limit, undefined, CTX);
  const oldest = page.items.at(-1);
  return {
    items: page.items.flatMap((entry) => renderEntry(entry).reverse()),
    ...(page.next !== undefined && oldest !== undefined ? { next: String(oldest.id) } : {}),
  };
}

export async function watchEntries(
  rt: Runtime,
  input: WatchEntriesInput,
  listener: (entries: readonly ConversationEntry[]) => void,
  partialListener?: (partial: PartialAnswer | undefined) => void,
  blockListener?: (events: readonly BlockEvent[]) => void,
): Promise<EntryWatch> {
  const ref = validConversationRef(input.conversation, "entries");
  const after = input.after === undefined ? undefined : entryIdOf(input.after, "after");
  const conversation = await conversationOf(rt, ref, "entries");
  if (conversation === undefined) throw new CoreError("unavailable", "entries: the Ticket's Executor conversation does not exist yet");
  const handle = await conversation.watch(CTX, after === undefined ? { min: REPLAY_MIN, max: REPLAY_MAX } : { from: (after + 1) as EntryId, min: REPLAY_MIN, max: REPLAY_MAX });

  let last = after ?? (handle.value.entries.at(-1)?.id ?? 0);
  const blocks = blockListener === undefined ? undefined : new BlockStream(ref === "main" ? "main" : ref.ticketId);
  const deliver = (entries: readonly EntryRecord[]): void => {
    const fresh = entries.filter((entry) => entry.id > last);
    if (fresh.length === 0) return;
    last = Math.max(...fresh.map((entry) => entry.id));
    const lines = fresh.flatMap(renderEntry);
    if (lines.length === 0) return;
    // The committed output replaces the generation's provisional blocks; hold its ids until that generation ends.
    blocks?.commit(lines.flatMap((line) => (line.kind === "assistant" || line.kind === "tool_call" || line.kind === "thinking" ? [line.id] : [])));
    try {
      listener(lines);
    } catch (error) {
      // a listener that throws must not end the watch
      rt.reportExtension(error);
    }
  };
  let lastPartial: PartialAnswer | undefined;
  let partialSent = false;
  let firstDocs = true;
  const deliverPartial = (docs: Readonly<Record<string, unknown>>): void => {
    // Durable wrote this document with LiveDoc's type; the view carries documents by their kind only.
    const live = docs[LiveDoc.definition.kind] as LiveState | undefined;
    if (blocks !== undefined) {
      const events = firstDocs ? blocks.initial(outputSnapshotOf(live)) : blocks.update(outputSnapshotOf(live));
      firstDocs = false;
      if (events.length > 0) {
        try {
          blockListener?.(events);
        } catch (error) {
          // a listener that throws must not end the watch
          rt.reportExtension(error);
        }
      }
    }
    if (partialListener === undefined) return;
    const partial = partialAnswerOf(live);
    // Nothing to clear before the first text; after it, `undefined` is how the row goes away.
    if (partial === undefined && !partialSent) return;
    if (partialSent && samePartialAnswer(lastPartial, partial)) return;
    partialSent = true;
    lastPartial = partial;
    try {
      partialListener(partial);
    } catch (error) {
      // a listener that throws must not end the watch
      rt.reportExtension(error);
    }
  };
  if (after !== undefined) deliver(handle.value.entries);
  // A reconnect shows the answer already in flight; no earlier partial states are replayed.
  deliverPartial(handle.value.docs);
  handle.start(async (call) => {
    if (call.kind === "value") {
      deliver(call.value.entries);
      deliverPartial(call.value.docs);
    }
  });
  return {
    closed: handle.closed.then(() => undefined),
    stop: () => handle.stop().then(() => undefined),
  };
}
