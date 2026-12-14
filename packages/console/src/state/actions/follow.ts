// A conversation followed live: every (re)open first merges the newest history page, then follows after its newest id.
// EventSource gives up for good on a non-200 (Pivot down: 503), and a reopened follow may join a shared one that skips
// the gap, so a failed follow is opened again after RETRY_MS.

import { conversationParam, mainInSight, viewKey, viewOfKey } from "../store.ts";
import { answerWords } from "../status.ts";
import type { ConversationState, Entry, Page, StreamingAnswer, StreamingEvent, View } from "../types.ts";
import { setConnected } from "./connection.ts";
import { message, type Context, type Holder } from "./context.ts";
import { refreshAccess, refreshTickets } from "./lists.ts";
import { conversationIn, conversationsOf, roleOfView, sortedEntries, ticketOf } from "./selectors.ts";

const RETRY_MS = 2000;
// History pages one reconnect reads back before it leaves the rest as the next older range: 25 pages of 20 entries covers a
// disconnect of 500 entries, and each page is one request.
const GAP_PAGES_MAX = 25;

function clearSendDestination(ctx: Context, view: View): void {
  const key = viewKey(view);
  for (const [source, conversation] of ctx.state.conversations) {
    if (conversation.sentTo === undefined || viewKey(conversation.sentTo) !== key) continue;
    conversation.sentTo = undefined;
    ctx.store.emit("conversation", source);
  }
}

/** New hosts identify a message even when Steering overtakes identical Queue text. Older hosts sent just the words. */
function carries(entry: Entry, input: { id: string; text: string }): boolean {
  if (entry.triggerRef !== undefined) return entry.triggerRef === `user:${input.id}`;
  if (entry.kind !== "user" && entry.kind !== "trigger") return false;
  const text = entry.text;
  return text === input.text || text?.endsWith(`\n\n${input.text}`) === true;
}

/** Checks for an entry that arrived ahead of its acknowledgement. */
export function tookWords(conversation: ConversationState, input: { id: string; text: string }, held: ReadonlySet<string>): boolean {
  for (const entry of conversation.entries.values()) {
    if (held.has(entry.id)) continue;
    if (carries(entry, input)) return true;
  }
  return false;
}

/** A replayed entry must never clear a second row. */
function takePending(conversation: ConversationState, entries: readonly Entry[]): boolean {
  const pending = conversation.pending;
  if (pending === undefined || pending.length === 0) return false;
  const taken = new Set<string>();
  for (const entry of entries) {
    if (conversation.entries.has(entry.id)) continue;
    const hit = pending.find((each) => !taken.has(each.id) && carries(entry, each));
    if (hit !== undefined) {
      taken.add(hit.id);
      hit.onTaken?.();
    }
  }
  if (taken.size === 0) return false;
  const left = pending.filter((each) => !taken.has(each.id));
  if (left.length === 0) delete conversation.pending;
  else conversation.pending = left;
  return true;
}

export function addEntries(ctx: Context, view: View, entries: readonly Entry[], live = false): void {
  const conversation = conversationIn(ctx.state, view);
  conversation.loaded = true;
  conversation.error = undefined;
  // A message this page sent is no longer waiting once the conversation holds it, whichever path brought it in (a live
  // entry, or the history a reconnect read back).
  takePending(conversation, entries);
  for (const entry of entries) {
    conversation.entries.set(entry.id, { ...entry, role: roleOfView(view) });
    if (view.kind === "main") ctx.state.reports?.receive(entry);
  }
  // A live answer replaces the provisional row even if the clear frame is lost with the connection. A history page may
  // sit before the answer being written, so loading older messages must not take it away.
  if (live && entries.some((entry) => entry.kind === "assistant" || entry.kind === "tool_call")) conversation.partial = undefined;
  const working = conversation.working;
  if (working?.id === undefined && (working?.kind === "sending" || working?.kind === "waiting") && entries.some((entry) => entry.kind === "assistant" && (live || entry.at >= working.since))) {
    conversation.working = undefined;
    clearSendDestination(ctx, view);
  }
  ctx.store.emit("conversation", viewKey(view));
}

function onPartial(ctx: Context, view: View, partial: StreamingAnswer | undefined): void {
  conversationIn(ctx.state, view).partial = partial;
  ctx.state.lastEventAt = ctx.now();
  ctx.store.emit("conversation", viewKey(view));
}

/** Applies one block event; a block's open creates or replaces its place in the provisional row. */
function onBlock(ctx: Context, view: View, event: StreamingEvent): void {
  const conversation = conversationIn(ctx.state, view);
  if (event.type === "generation.end") {
    if (conversation.partial?.gen !== event.gen) return;
    conversation.partial = undefined;
    ctx.state.lastEventAt = ctx.now();
    ctx.store.emit("conversation", viewKey(view));
    return;
  }
  const current = conversation.partial?.gen === event.gen ? conversation.partial : undefined;
  if (event.type === "block.open") {
    const row: StreamingAnswer = current ?? { gen: event.gen, since: event.at, blocks: [] };
    const block = { id: event.id, index: event.index, kind: event.kind, text: "", closed: false };
    const at = row.blocks.findIndex((each) => each.id === event.id);
    conversation.partial = { ...row, blocks: at < 0 ? [...row.blocks, block] : row.blocks.map((each, index) => (index === at ? block : each)) };
  } else {
    if (current === undefined) return;
    const found = current.blocks.some((block) => block.id === event.id);
    if (!found) return;
    conversation.partial = {
      ...current,
      blocks: current.blocks.map((block) => {
        if (block.id !== event.id) return block;
        if (event.type === "block.delta") return { ...block, text: block.text + event.text };
        return { ...block, closed: true, ...(event.text === undefined ? {} : { text: event.text }) };
      }),
    };
  }
  ctx.state.lastEventAt = ctx.now();
  ctx.store.emit("conversation", viewKey(view));
}

/** Drops a provisional row whose stream is gone, so it does not stay on screen until the next event. */
function clearPartial(ctx: Context, view: View): void {
  const conversation = conversationIn(ctx.state, view);
  if (conversation.partial === undefined) return;
  conversation.partial = undefined;
  ctx.store.emit("conversation", viewKey(view));
}

/**
 * Says Main's newest answer in the page's live region, and counts it on Main's entries when Main was out of sight. It is
 * never a toast: a popup in the middle of the page was what a person reading a Ticket did not want. Looking at Main (or
 * opening it) clears the count, which frame.ts does.
 */
function sayMain(ctx: Context, text: string): void {
  ctx.state.mainNews = { text, at: ctx.now() };
  if (!mainInSight(ctx.state)) ctx.state.mainUnread += 1;
  ctx.store.emit("main-news");
}

/**
 * Merges the history a (re)open needs; false when the follow was closed meanwhile or the read failed (and is retried).
 * A disconnect can outrun one page: the newest page then starts after what the page already holds, and the entries between
 * belong to no cursor it kept, so it reads back until a page meets an entry already held (`GAP_PAGES_MAX` of them, after
 * which the gap becomes the next older range instead).
 */
async function mergeHistory(ctx: Context, view: View, holder: Holder, retry: () => void): Promise<boolean> {
  const read = (before?: string): Promise<Page<Entry>> =>
    ctx.client.request<Page<Entry>>(`/api/history?conversation=${encodeURIComponent(conversationParam(view))}${before === undefined ? "" : `&before=${encodeURIComponent(before)}`}`);
  try {
    const held = new Set(conversationIn(ctx.state, view).entries.keys());
    let page = await read();
    if (holder.closed) return false;
    const items = [...page.items];
    const newestNext = page.next;
    let walked = 0;
    while (held.size > 0 && page.next !== undefined && walked < GAP_PAGES_MAX && !page.items.some((entry) => held.has(entry.id))) {
      page = await read(page.next);
      if (holder.closed) return false;
      items.push(...page.items);
      walked += 1;
    }
    // Where the paging stands is set before the entries are told, so a part that reads both sees them together.
    const conversation = conversationIn(ctx.state, view);
    // What was read reaches the beginning: nothing is older, whatever the page held before.
    if (page.next === undefined) {
      conversation.exhausted = true;
      conversation.oldest = undefined;
    } else if (held.size > 0 && !page.items.some((entry) => held.has(entry.id))) {
      // The walk stopped short of what the page already held: the newest page's cursor is the nearest unread range, so Load
      // older walks the gap rather than past it, and the conversation is no longer whole whatever it was before.
      conversation.exhausted = false;
      conversation.oldest = newestNext;
    } else if (conversation.oldest === undefined) {
      // The two ranges meet, so the older cursor stays where it was; a page reopened first says where paging back starts.
      conversation.oldest = newestNext;
    }
    addEntries(ctx, view, items);
    return true;
  } catch (error) {
    if (holder.closed) return false;
    conversationIn(ctx.state, view).error = message(error);
    setConnected(ctx, false, message(error));
    ctx.store.emit("conversation", viewKey(view));
    retry();
    return false;
  }
}

function onEntries(ctx: Context, view: View, entries: readonly Entry[]): void {
  ctx.state.lastEventAt = ctx.now();
  addEntries(ctx, view, entries, true);
  // The finished answers are said once, as the stream brings them, in one line for the batch (a later one would
  // overwrite an earlier); a history page read on (re)open is never said. A Ticket's answer is not said at all: it is in
  // its conversation, and the Inbox holds the Report that carried it.
  const name = view.kind === "main" ? "Main" : ticketOf(ctx.state, view)?.title || (view.kind === "ticket" ? view.id : "");
  const said = answerWords(name, entries.filter((entry) => entry.kind === "assistant").map((entry) => entry.text ?? ""));
  if (said !== undefined && view.kind === "main") sayMain(ctx, said);
  if (view.kind === "main" && entries.length > 0) void refreshTickets(ctx);
}

async function openOnce(ctx: Context, view: View, holder: Holder): Promise<void> {
  if (holder.closed) return;
  const beforeOpen = conversationIn(ctx.state, view).working;
  const retry = (): void => void ctx.setTimeout(() => void openOnce(ctx, view, holder), RETRY_MS);
  clearPartial(ctx, view);
  if (!holder.liveOnly && !(await mergeHistory(ctx, view, holder, retry))) return;
  // Telling the parts about the merged entries can release the last watcher, and its queued close runs before this
  // continuation: a stream opened now would have no owner left to close it.
  if (holder.closed) return;
  // Catch-up advances the cursor past Ticket changes the live stream will never repeat.
  if (view.kind === "main" && holder.stream) {
    void refreshTickets(ctx);
    // The replacement host can have different live catalogs even when the page build is unchanged.
    void refreshAccess(ctx);
  }
  const newest = sortedEntries(conversationIn(ctx.state, view)).at(-1)?.id;
  let initialActivity = true;
  holder.stream = ctx.client.follow(conversationParam(view), newest, {
    onOpen: () => {
      setConnected(ctx, true);
      // Without a history cursor, changes between the initial list and subscription need a fresh list.
      if (holder.liveOnly) void refreshTickets(ctx);
    },
    onEntries: (entries) => onEntries(ctx, view, entries),
    onPartial: (partial) => onPartial(ctx, view, partial),
    onActivity: (activity) => {
      const conversation = conversationIn(ctx.state, view);
      const previous = conversation.working;
      const initial = initialActivity;
      initialActivity = false;
      // An opening idle snapshot can predate either a pending POST or newly accepted input.
      const sameSend = previous === beforeOpen || (beforeOpen?.kind === "sending" && previous?.kind === "waiting" && beforeOpen.since === previous.since);
      if (activity === undefined && previous?.id === undefined && ((initial && (previous?.kind === "sending" || (!sameSend && previous?.kind === "waiting"))) || previous?.kind === "error")) return;
      conversation.working = activity === undefined ? undefined : { ...activity, since: previous?.id === activity.id ? previous.since : ctx.now() };
      if (activity === undefined) clearSendDestination(ctx, view);
      ctx.store.emit("conversation", viewKey(view));
    },
    onBlock: (event) => onBlock(ctx, view, event),
    // Leaving a view closes its follow, and the browser reports that as an error: it is not a lost connection.
    onError: () => {
      if (holder.closed) return;
      clearPartial(ctx, view);
      const conversation = conversationIn(ctx.state, view);
      if (conversation.working !== undefined && conversation.working.kind !== "error") {
        conversation.working = { kind: "disconnected", since: ctx.now() };
        ctx.store.emit("conversation", viewKey(view));
      }
      setConnected(ctx, false);
      holder.liveOnly = false;
      retry();
    },
  });
}

function openFollow(ctx: Context, view: View, liveOnly = false): Holder {
  const holder: Holder = {
    liveOnly,
    stream: undefined,
    closed: false,
    close() {
      this.closed = true;
      this.stream?.close();
    },
  };
  void openOnce(ctx, view, holder);
  return holder;
}

/** Follows one conversation until the returned release is called; a second follower of it shares the stream. */
export function followOne(ctx: Context, view: View, liveOnly = false): () => void {
  const key = viewKey(view);
  const current = ctx.follows.get(key);
  if (current) {
    current.count += 1;
    // A direct Report link listens for Ticket changes. Only opening Main needs its transcript.
    if (current.holder.liveOnly && !liveOnly) {
      current.holder.close();
      current.holder = openFollow(ctx, view);
    }
  } else ctx.follows.set(key, { count: 1, holder: openFollow(ctx, view, liveOnly) });
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const entry = ctx.follows.get(key);
    if (!entry) return;
    entry.count -= 1;
    // A shell swap releases and takes the same conversation in one turn: closing waits for the turn to end, so the
    // swap keeps the open stream instead of reopening it.
    queueMicrotask(() => {
      if (entry.count > 0 || ctx.follows.get(key) !== entry) return;
      ctx.follows.delete(key);
      entry.holder.close();
      const conversation = conversationIn(ctx.state, view);
      if (conversation.working?.kind !== "error") {
        conversation.working = undefined;
        clearSendDestination(ctx, view);
        ctx.store.emit("conversation", key);
      }
    });
  };
}

/** Follows the conversations `view` shows until the returned release is called. */
export function watch(ctx: Context, view: View): () => void {
  const releases = conversationsOf(ctx.state, view).map((each) => followOne(ctx, each));
  return () => {
    for (const release of releases) release();
  };
}

/** Retry now: every follow reopens at once instead of after its delay. */
export function reopenFollows(ctx: Context): void {
  for (const [key, entry] of ctx.follows) {
    entry.holder.close();
    const view = viewOfKey(key);
    if (view !== undefined) entry.holder = openFollow(ctx, view);
  }
}
