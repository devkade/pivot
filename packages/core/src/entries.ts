import type { Message } from "@earendil-works/pi-ai";
import { AssistantEntry, CompactionEntry, LiveDoc, ResetEntry, SystemEntry, ToolResultEntry, UserEntry } from "@earendil-works/pi-durable";
import type { Conversation, Cursor, EntryId, EntryQuery, EntryRecord, LiveState } from "@earendil-works/pi-durable";
import { formatTime, type BlockEvent, type ImageRef } from "@pivot/extension-api";
import type { ConversationActivity, ConversationEntry, ConversationRef, EntriesPage, EntriesQuery, EntryKind, EntryWatch, PartialAnswer, WatchEntriesInput } from "./api.ts";import { BlockStream, outputSnapshotOf } from "./block-stream.ts";
import { partialAnswerOf, samePartialAnswer } from "./partial-answer.ts";
import { conversationOf, validConversationRef } from "./conversations.ts";
import { CTX } from "./ctx.ts";
import { CoreError } from "./errors.ts";
import { reportOf } from "./report-entry.ts";
import { MainQuestionsDoc, type MainQuestionsState } from "./docs.ts";
import { questionEntryOf } from "./main-questions.ts";
import { decisionEntryOf } from "./decisions.ts";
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

/**
 * The images a stored entry names, if the value still reads as them. A page never fails over one entry: a record written
 * by another version, or tampered with, draws as a message with no images.
 */
function imageRefsOf(value: unknown): readonly ImageRef[] | undefined {
  if (!Array.isArray(value) || value.length === 0) return undefined;
  const refs: ImageRef[] = [];
  for (const item of value) {
    if (typeof item !== "object" || item === null) return undefined;
    const { ref, mimeType, base64Length, width, height } = item as Record<string, unknown>;
    if (typeof ref !== "string" || typeof mimeType !== "string" || typeof base64Length !== "number") return undefined;
    if (typeof width !== "number" || typeof height !== "number") return undefined;
    refs.push({ ref, mimeType, base64Length, width, height });
  }
  return refs;
}

/** The public fields shared by history and direct reads, without Main's relay message. */
export function reportEntryOf(entry: EntryRecord) {
  if (entry.kind !== "pivot.report" && entry.kind !== "pivot.status") return undefined;
  const { report } = reportOf(entry.data);
  if (!report) return undefined;
  return { id: String(entry.id), at: report.receivedAt ?? entry.model?.[0]?.timestamp ?? 0, report };
}

// Read at most one session snapshot per page or watch delivery.
async function rendererFor(rt: Runtime, entries: readonly EntryRecord[]) {
  const questions = entries.some(entry => entry.kind === "pivot.question") ? await rt.harness.snapshot(MainQuestionsDoc, CTX) : undefined;
  return (entry: EntryRecord) => renderEntry(entry, questions);
}

/** One stored entry as rendered lines, oldest first. Bookkeeping entries render to nothing. */
function renderEntry(entry: EntryRecord, questions?: MainQuestionsState): ConversationEntry[] {
  const message = entry.model?.[0];
  const at = (message as { timestamp?: number } | undefined)?.timestamp ?? 0;
  const id = String(entry.id);
  if (entry.kind === "pivot.trigger" || entry.kind === "pivot.delivery") {
    const data = entry.data as { text?: unknown; images?: unknown; triggerRef?: unknown } | undefined;
    const ref = typeof data?.triggerRef === "string" ? { triggerRef: data.triggerRef } : {};
    const text = typeof data?.text === "string" ? data.text : textOf(message);
    const images = imageRefsOf(data?.images);
    return [{ id, at, kind: "trigger", text, ...ref, ...(images === undefined ? {} : { images }) }];
  }
  // The user's message went straight to a Ticket's Executor, not to Main: Main's own conversation holds only the notice, so it
  // reads as a note rather than as something a person said in a thread (pivot.trigger, above).
  if (entry.kind === "pivot.user-input") return [{ id, at, kind: "system", text: textOf(message) }];
  if (entry.kind === "pivot.status" || entry.kind === "pivot.report") {
    const fields = reportEntryOf(entry);
    if (entry.kind === "pivot.status") return fields ? [{ ...fields, kind: "report", text: fields.report.text }] : [];
    return [{ id, at, kind: "report", text: textOf(message), ...fields }];
  }
  if (entry.kind === "pivot.ticket-created" || entry.kind === "pivot.fault") return [{ id, at, kind: "system", text: textOf(message) }];
  // A provider notice the core wrote without a model call (#543): fixed, sanitized wording shown in Console Main even
  // when Main's own run failed or no messenger is configured. `at` rides in data because a display-only write has no model.
  if (entry.kind === "pivot.provider-notice") {
    const data = entry.data as { text?: unknown; at?: unknown } | undefined;
    const text = typeof data?.text === "string" ? data.text : textOf(message);
    const atValue = typeof data?.at === "number" ? data.at : at;
    return text === "" ? [] : [{ id, at: atValue, kind: "notice", text }];
  }
  // One of Main's own questions to the person (#306), asked or closed: the Console folds these into the open list it
  // shows, and the record itself lives in MainQuestionsDoc, so a compaction or `/clear` never takes it away.
  if (entry.kind === "pivot.question") {
    const question = questionEntryOf(entry.data, questions);
    if (question === undefined) return [];
    return [{ id, at: question.askedAt ?? question.at ?? at, kind: "question", text: question.text ?? "", question }];
  }
  // One snapshot of a pending decision or approval (#693): the Console folds the latest one per record into its ledger
  // row, and the record itself lives in DecisionsDoc, outside Main's context.
  if (entry.kind === "pivot.decision") {
    const decision = decisionEntryOf(entry.data);
    if (decision === undefined) return [];
    return [{ id, at: decision.at, kind: "decision", text: "", decision }];
  }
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
  // A reset starts the context over: `/clear` writes one, and the page draws it as the divider a person looks for. The
  // header its message carries is model-facing, so it is not served as a transcript line.
  if (ResetEntry.is(entry)) return [{ id, at, kind: "reset", text: "" }];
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
  const render = await rendererFor(rt, page.items);
  return {
    items: page.items.flatMap((entry) => render(entry).reverse()),
    ...(page.next !== undefined && oldest !== undefined ? { next: String(oldest.id) } : {}),
  };
}

/** How far `read_entry` looks on each side of the entry it was asked for, at most. */
export const ENTRY_WINDOW_MAX = 5;

/** One stored entry of a conversation, as the console draws it. */
export interface WindowEntry {
  /** The stored entry's own id, as the console's rows carry it. */
  readonly id: string;
  /** What the console draws for it, oldest part first; empty when it draws nothing. */
  readonly lines: readonly ConversationEntry[];
}

export interface EntryWindow {
  /** False when this conversation holds no stored entry with the id it was asked for. */
  readonly found: boolean;
  /** The entries around the one asked for, oldest first, including it when it exists. */
  readonly entries: readonly WindowEntry[];
}

// One entry of a conversation by its id, with up to `around` entries on each side. Ids are global to the Pivot session, so
// an id that belongs to another conversation (a Ticket's Executor) is a gap here and reads as not found, and the entries on
// each side are counted, not the ids: a gap in the ids on one side never shortens the window. A compaction marker or a
// reset never removes what came before it: the range scans the raw history, not the context.
export async function readEntryWindow(rt: Runtime, conversationRef: ConversationRef, entryId: number, around: number): Promise<EntryWindow> {
  const conversation = await conversationOf(rt, conversationRef, "read_entry");
  if (conversation === undefined) return { found: false, entries: [] };
  const older = await entriesAround(conversation, { maxEntryId: entryId as EntryId }, around + 1);
  if (older[0]?.id !== entryId) return { found: false, entries: [] };
  const newer = around === 0 ? [] : await entriesAround(conversation, { minEntryId: (entryId + 1) as EntryId, order: "ascending" }, around);
  const window = [...older.reverse(), ...newer];
  const render = await rendererFor(rt, window);
  return { found: true, entries: window.map((entry) => ({ id: String(entry.id), lines: render(entry) })) };
}

// `limit` entries of a range, following the page cursor. A scan may hand back less than it was asked for while more
// entries remain (a range is read fork-aware, and entries ids are global), so a single page could report an existing
// entry as unknown or cut a window short.
async function entriesAround(conversation: Conversation, query: Omit<EntryQuery, "conversationId">, limit: number): Promise<EntryRecord[]> {
  const items: EntryRecord[] = [];
  let cursor: Cursor | undefined;
  do {
    const page = await conversation.entries(query, limit - items.length, cursor, CTX);
    items.push(...page.items);
    cursor = page.next;
  } while (cursor !== undefined && items.length < limit);
  return items;
}

function waitName(name: string, retry: { from?: number; at?: number } | undefined, timeZone?: string): string {
  // Older snapshots may predate the start of the backoff. Never restart the clock on reconnect.
  if (retry?.from === undefined || retry.at === undefined) return name;
  const clock = (ms: number) => formatTime(ms, timeZone).slice(11, 19);
  return `${name} (${clock(retry.from)}–${clock(retry.at)})`;
}

export function conversationActivityOf(live: LiveState | undefined, timeZone?: string): ConversationActivity | undefined {
  if (live?.run === undefined) return undefined;
  const id = String(live.run.taskId);
  const tool = live.tools?.find((slot) => slot.status !== "done" && slot.status !== "pending");
  if (live.run.afterRun !== undefined) return { kind: "waiting", id, name: "후처리" };
  const compaction = live.compactions?.find((task) => task.blocking);
  if (compaction) return { kind: "waiting", id, name: waitName("대화 압축", compaction.retry, timeZone) };
  if (live.generation?.retry) return { kind: "waiting", id, name: waitName("모델 재시도", live.generation.retry, timeZone) };
  if (tool !== undefined) return { kind: tool.status === "waiting" || tool.status === "sleeping" ? "waiting" : "tool", id: String(tool.taskId ?? tool.callId), name: tool.name };
  return { kind: "model", id };
}

export async function watchEntries(
  rt: Runtime,
  input: WatchEntriesInput,
  listener: (entries: readonly ConversationEntry[]) => void,
  partialListener?: (partial: PartialAnswer | undefined) => void,
  blockListener?: (events: readonly BlockEvent[]) => void,
  activityListener?: (activity: ConversationActivity | undefined) => void,
): Promise<EntryWatch> {
  const ref = validConversationRef(input.conversation, "entries");
  const after = input.after === undefined ? undefined : entryIdOf(input.after, "after");
  const conversation = await conversationOf(rt, ref, "entries");
  if (conversation === undefined) throw new CoreError("unavailable", "entries: the Ticket's Executor conversation does not exist yet");
  const handle = await conversation.watch(CTX, after === undefined ? { min: REPLAY_MIN, max: REPLAY_MAX } : { from: (after + 1) as EntryId, min: REPLAY_MIN, max: REPLAY_MAX });

  let last = after ?? (handle.value.entries.at(-1)?.id ?? 0);
  const blocks = blockListener === undefined ? undefined : new BlockStream(ref === "main" ? "main" : ref.ticketId);
  const deliver = async (entries: readonly EntryRecord[]) => {
    const fresh = entries.filter((entry) => entry.id > last);
    if (fresh.length === 0) return;
    last = Math.max(...fresh.map((entry) => entry.id));
    const lines = fresh.flatMap(await rendererFor(rt, fresh));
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
  let lastActivity: string | undefined;
  const deliverActivity = (live: LiveState | undefined): void => {
    if (activityListener === undefined) return;
    const activity = conversationActivityOf(live, rt.timeZone);
    // A fast failed run can start and end between watch deliveries. Its terminal task still changes the idle frame.
    const signature = JSON.stringify([activity ?? null, live?.runFailure?.taskId]);
    if (signature === lastActivity) return;
    lastActivity = signature;
    try {
      activityListener(activity);
    } catch (error) {
      rt.reportExtension(error);
    }
  };
  let lastPartial: PartialAnswer | undefined;
  let partialSent = false;
  let firstDocs = true;
  const deliverPartial = (docs: Readonly<Record<string, unknown>>): void => {
    // Durable wrote this document with LiveDoc's type; the view carries documents by their kind only.
    const live = docs[LiveDoc.definition.kind] as LiveState | undefined;
    deliverActivity(live);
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
  if (after !== undefined) await deliver(handle.value.entries);
  // A reconnect shows the answer already in flight; no earlier partial states are replayed.
  deliverPartial(handle.value.docs);
  handle.start(async (call) => {
    if (call.kind === "value") {
      await deliver(call.value.entries);
      deliverPartial(call.value.docs);
    }
  });
  return {
    closed: handle.closed.then(() => undefined),
    stop: () => handle.stop().then(() => undefined),
  };
}
