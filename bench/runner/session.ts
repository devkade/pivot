// One scripted session against Pivot, independent of how Pivot was started.
//
// The caller hands in a handle (the real host, or the core kit with scripted models), a script of messages and a
// counter of model requests; this file decides when each message is sent, records every Pivot event and every send as
// they happen, and reads each item's outcome from what Pivot committed. Nothing here starts Pivot or reads a model.
import { open } from "node:fs/promises";
import { entryId, threadKey, type SourceInstance, type Trigger } from "@pivot/extension-api";
import type { ConversationEntry, EntriesPage, PivotEvent, ReadQuery, ReadResult, TicketView } from "@pivot/core";
import { ticketIdOf } from "../../packages/core/src/ids.ts";

// The entry every message of a session is delivered under. It is not an extension: the runner calls `receive` itself,
// as a messenger would, and a messenger would use its own entry id.
export const SESSION_SOURCE: SourceInstance = { entry: entryId("bench-session") };

// The Ticket a `new` message creates with index 0 before Main can name one, so its work directory can be linked first.
export const ticketIdFor = (messageId: string, index = 0): string => ticketIdOf(SESSION_SOURCE, messageId, index);
export const ticketIdsFor = (messageId: string): readonly string[] => [0, 1, 2].map((index) => ticketIdFor(messageId, index));

// What the caller must supply: Pivot's one entry point for a source, its read side, its events, and Main's rendered
// conversation. The entries are what tells a message Main answered in text from one Main opened a Ticket for: a
// Ticket shows up as an event, an answer shows up only as the last entry of the run that card started.
export interface SessionPivot {
  receive(trigger: Trigger): Promise<unknown>;
  read<Q extends ReadQuery>(query: Q): Promise<ReadResult<Q>>;
  // Main's conversation, or a Ticket's Executor conversation (whose entries count the Executor's model requests).
  entries(query: { readonly conversation: "main" | { readonly ticketId: string }; readonly limit?: number; readonly before?: string }): Promise<EntriesPage>;
  // Main's conversation as it grows. An answer is committed as an entry, not as an event, so this is what wakes a
  // message waiting for one; an `after` naming the newest entry read so far replays nothing.
  watchEntries(input: { readonly conversation: "main"; readonly after?: string }, listener: (entries: readonly ConversationEntry[]) => void): Promise<{ stop(): Promise<void> }>;
  readonly events: { subscribe(listener: (event: PivotEvent) => void): () => void };
  // Stops a Ticket whose item ran out of budget, the way a person's stop does (`Core.stop`).
  stop(input: { readonly ticketId: string }): Promise<unknown>;
}

// Model requests in flight and completed, plus a notification on every change. The runner's own limit is a count of
// turns, so it never depends on wall time; the CLI wraps Models to feed this, the offline test wraps the scripted Main.
export interface TurnCounter {
  readonly turns: number;
  readonly inFlight: number;
  subscribe(listener: () => void): () => void;
}

export type MessageLabel = "new" | "deliver" | "answer" | "stop";

export type After =
  | { readonly start: true }
  | { readonly ticketOpened: string }
  | { readonly messageHandled: string }
  // Once the item's Executor has made `n` model requests: a point inside the work, as InterventionBench injects its
  // change after half of the steps the same task took alone.
  | { readonly executorTurns: { readonly item: string; readonly n: number } };

export interface SessionItem {
  readonly id: string;
  readonly workDir: string;
  // The item's own time budget, from its dataset: counted from the moment its Ticket opened. When it runs out the runner
  // stops the Ticket and the item ends `deadline` (cause `budget`), unless a result was already sealed.
  readonly budgetMs?: number;
  // The item's budget in Executor model requests, over every Ticket of the item (InterventionBench gives an AppWorld
  // task 40 steps). When it is spent the runner stops the item's Tickets, as for `budgetMs`.
  readonly budgetTurns?: number;
  // The most wall time the item's Tickets may spend inside `review` calls (default 30 minutes; null: no limit, for a
  // no-budget batch). Review time is not charged to `budgetMs`; this only stops a review that runs away. Past it the
  // runner stops the item, as for `budgetMs`.
  readonly reviewBudgetMs?: number | null;
}

export const DEFAULT_REVIEW_BUDGET_MS = 1_800_000;
const reviewCapOf = (item: SessionItem): number => (item.reviewBudgetMs === null ? Number.POSITIVE_INFINITY : (item.reviewBudgetMs ?? DEFAULT_REVIEW_BUDGET_MS));
// How often a waiter looks again while a review is open: a review's end is an entry, not an event.
const REVIEW_POLL_MS = 1_000;
// How often a waiter looks for a review that started unseen, while a Ticket works with nothing else waking it.
const SCAN_POLL_MS = 30_000;

export interface SessionMessage {
  readonly id: string;
  // The item this message is about. A `new` message opens this item's Ticket; `deliver` and `stop` act on it.
  readonly item?: string;
  // A literal thread key, or `item:<id>` for the item's Ticket's own start thread (known only after it opened).
  readonly thread: string;
  readonly text: string;
  readonly label: MessageLabel;
  // Sent only once every listed event has happened. Absent: at the start of the session.
  readonly after?: After | readonly After[];
  // false: the next message is sent without waiting for this one to be handled (a burst of jobs). Default true.
  readonly waitHandled?: boolean;
}

export interface SessionScript {
  readonly items: readonly SessionItem[];
  readonly messages: readonly SessionMessage[];
  // The session's backstops, written by the bundle generator from its items' budgets; the CLI's flags override them.
  readonly limits?: { readonly wallMs?: number; readonly turnLimit?: number | null };
}

export type MessageAction = "created" | "delivered" | "answered" | "stopped" | "filtered" | "unhandled";

export interface MessageResult {
  readonly id: string;
  readonly label: MessageLabel;
  readonly action: MessageAction;
  readonly ticketId?: string;
  // Tickets this message opened: more than one for a `new` message is a duplicate.
  readonly tickets: number;
  // How a delivered message landed: `delivered` (into work under way) or `resumed` (it reopened a finished Ticket).
  readonly via?: "delivered" | "resumed" | "ticket";
  readonly correct: boolean;
}

// The spec's `How an item ends` table, plus `stopped` (a person ended it) and `answered` (Main replied and no Ticket
// was opened for the item).
export type ItemOutcome = "ready" | "dropped" | "failed" | "blocked" | "answered" | "stopped" | "deadline";

// Why an item ended `deadline`: its own budget ran out (`budget`), the session's backstop ended first (`session`), or
// no Ticket was ever opened for it and Main did not answer (`no-ticket`).
export type DeadlineCause = "budget" | "session" | "no-ticket";

export interface ItemResult {
  readonly id: string;
  readonly ticketId?: string;
  // Every Ticket opened for the item, first one first: a later one comes from a message Main opened a new Ticket for.
  readonly tickets?: readonly string[];
  readonly outcome: ItemOutcome;
  readonly deadlineCause?: DeadlineCause;
  readonly budgetMs?: number;
  readonly budgetTurns?: number;
  // Executor model requests over the item's Tickets, when the session counted them (a turn budget or gate needed it).
  readonly executorTurns?: number;
  // From the first Ticket's opening to the last end (or to the session's end, when one never ended).
  readonly workMs?: number;
  // Wall time the item's Tickets spent inside `review` calls, an unfinished one included. It is part of `workMs` and
  // outside `budgetMs`.
  readonly reviewMs?: number;
}

export interface SessionResult {
  readonly messages: readonly MessageResult[];
  readonly items: readonly ItemResult[];
  readonly turns: number;
  // `settled`: every message was handled and every Ticket stopped working. `deadline`: the turn limit (or the wall
  // clock, when the caller set one) ended the session first.
  readonly finished: "settled" | "deadline";
}

export interface RunSessionInput {
  readonly pivot: SessionPivot;
  readonly script: SessionScript;
  readonly turns: TurnCounter;
  // Every Pivot event and every send, one JSON object per line, appended as they happen.
  readonly eventsPath?: string;
  // Model requests before the session stops itself and calls the rest `deadline`. A cost backstop, not a measurement
  // condition: an item's limit is its own budget.
  readonly turnLimit?: number;
  // The session's backstop for everything still open; Harbor's agent timeout is longer.
  readonly wallClockMs?: number;
  // Called before each message is received: the CLI links the Ticket's work directory here.
  readonly beforeSend?: (message: SessionMessage) => Promise<void> | void;
  // With a channel, Main's answer is a send to the message's Thread (a receipt): its conversation entries are not read,
  // since a text part next to a tool call (Main starting the work itself) looked like a final answer there.
  readonly answersThroughChannel?: boolean;
}

interface ItemState {
  readonly item: SessionItem;
  // The first Ticket opened for the item; `tickets` holds it and every later one.
  ticketId?: string;
  tickets: string[];
  answered: boolean;
  openedAt?: number;
  finishedAt?: number;
  executorTurns: number;
  // The budget ran out and the runner stopped the item's Tickets: a stop that took makes the item `deadline (budget)`.
  // `stopDone` once every stop call returned.
  budgetExpired: boolean;
  stopDone: boolean;
}

// The `review` calls of one Ticket's conversation, as far as the newest entry read. `openSince` is the start of a call with
// no result yet.
interface ReviewSpans {
  newest?: string;
  closedMs: number;
  openSince?: number;
}

interface MessageState {
  readonly message: SessionMessage;
  ticketId?: string;
  action?: MessageAction;
  handled: boolean;
  sawMainSession: boolean;
  // The Thread the message was posted in: a reply Main sends there through a channel is its answer.
  sentThread?: string;
  created: Set<string>;
  via?: "delivered" | "resumed" | "ticket";
}

// Bounded writes in send order: `events.jsonl` is a log a person reads after the run, so a line per event is enough.
async function openJournal(path: string | undefined) {
  if (path === undefined) return { record: (_event: PivotEvent): void => {}, send: (): void => {}, note: (_value: object): void => {}, close: async (): Promise<void> => {} };
  const handle = await open(path, "a");
  let tail: Promise<void> = Promise.resolve();
  let failure: unknown;
  const append = (value: unknown): void => {
    tail = tail.then(async () => {
      try {
        await handle.write(`${JSON.stringify(value)}\n`);
      } catch (error) {
        failure ??= error;
      }
    });
  };
  return {
    record(event: PivotEvent): void {
      append({ at: Date.now(), kind: "event", event });
    },
    // A runner decision a reader of the log needs: a budget stop, and whether the core took it.
    note(value: object): void {
      append({ at: Date.now(), kind: "note", ...value });
    },
    send(message: SessionMessage, trigger: Trigger): void {
      append({ at: Date.now(), kind: "send", message: message.id, triggerId: trigger.triggerId, thread: trigger.threadKeys[0], label: message.label, text: message.text });
    },
    async close(): Promise<void> {
      await tail;
      await handle.close();
      if (failure !== undefined) throw failure;
    },
  };
}

export async function runSession(input: RunSessionInput): Promise<SessionResult> {
  const { script, pivot, turns } = input;
  // Without a channel an answer is read from Main's conversation by position, which holds only one message at a time.
  if (!input.answersThroughChannel && script.messages.some((message) => message.waitHandled === false)) {
    throw new Error("a message with waitHandled false needs answersThroughChannel: answers are matched by their receipts");
  }

  const turnLimit = input.turnLimit ?? Number.POSITIVE_INFINITY;
  const wallEnd = input.wallClockMs === undefined ? undefined : Date.now() + input.wallClockMs;
  const journal = await openJournal(input.eventsPath);

  const items = new Map<string, ItemState>();
  for (const item of script.items) items.set(item.id, { item, tickets: [], answered: false, executorTurns: 0, budgetExpired: false, stopDone: false });
  const records: MessageState[] = script.messages.map((message) => ({
    message,
    handled: false,
    sawMainSession: false,
    created: new Set<string>(),
  }));
  const failed = new Set<string>();
  const stopped = new Set<string>();
  // Tickets whose work ended (any outcome) and has not been resumed since.
  const finished = new Set<string>();
  // Tickets the runner stopped because their item's budget ran out: their `stopped` event is not a person's stop.
  const budgetStopped = new Set<string>();

  // Level-triggered waiting: every event and every counter change wakes the current waiter, which re-checks its
  // own condition. `dirty` closes the window where a notification arrives while an async condition is being read.
  let dirty = false;
  const wake = new Set<() => void>();
  const notify = (): void => {
    dirty = true;
    const waiting = [...wake];
    wake.clear();
    for (const resolve of waiting) resolve();
  };
  // Review calls per Ticket, read from its conversation and kept until a new entry arrives there.
  const reviews = new Map<string, ReviewSpans>();
  // When a Ticket's work ended and has not been resumed: an unfinished review is counted up to there, not to now.
  const ticketEnds = new Map<string, number>();
  const reviewMsOf = (state: ItemState, now: number): number => {
    let total = 0;
    for (const ticketId of state.tickets) {
      const spans = reviews.get(ticketId);
      if (spans === undefined) continue;
      total += spans.closedMs;
      if (spans.openSince !== undefined) total += Math.max(0, Math.min(now, ticketEnds.get(ticketId) ?? now) - spans.openSince);
    }
    return total;
  };
  const reviewOpen = (state: ItemState): boolean => state.tickets.some((ticketId) => reviews.get(ticketId)?.openSince !== undefined && !ticketEnds.has(ticketId));
  // When a waiter must look again, from what is known now. The effective end of an item's budget is
  // `openedAt + budgetMs + review time`; while a review is open that time grows as fast as the clock, so the budget cannot
  // run out and the waiter wakes for the review's own limit and to poll for its end instead.
  const wakeTimes = (): number[] => {
    const now = Date.now();
    const times: number[] = [];
    for (const state of items.values()) {
      if (state.stopDone || state.openedAt === undefined) continue;
      const inReview = reviewOpen(state);
      const exempt = reviewMsOf(state, now);
      if (state.item.budgetMs !== undefined && !inReview) times.push(state.openedAt + state.item.budgetMs + exempt);
      if (inReview) {
        const cap = reviewCapOf(state.item);
        if (Number.isFinite(cap)) times.push(now + Math.max(0, cap - exempt));
        times.push(now + REVIEW_POLL_MS);
      } else if (state.tickets.some((ticketId) => !ticketEnds.has(ticketId))) {
        times.push(now + SCAN_POLL_MS);
      }
    }
    return times;
  };
  const waitRaw = (): Promise<void> => {
    if (dirty) {
      dirty = false;
      return Promise.resolve();
    }
    const { promise, resolve } = Promise.withResolvers<void>();
    // A Ticket that stops working without a model request would otherwise hang: the wall clock wakes the waiter, and so
    // does the end of the earliest running budget.
    const ends = [wallEnd, ...wakeTimes()].filter((end): end is number => end !== undefined);
    const timer = ends.length === 0 ? undefined : setTimeout(finish, Math.max(0, Math.min(...ends) - Date.now()));
    function finish(): void {
      clearTimeout(timer);
      wake.delete(finish);
      resolve();
    }
    wake.add(finish);
    return promise;
  };
  // The Executor's model requests in one Ticket's conversation: one stored assistant entry per request, rendered as
  // `<entry>` or `<entry>.<part>` for its text, thinking and tool calls.
  const executorRequests = async (ticketId: string): Promise<number> => {
    const requests = new Set<string>();
    let before: string | undefined;
    do {
      let page: EntriesPage;
      try {
        page = await pivot.entries({ conversation: { ticketId }, limit: 200, ...(before === undefined ? {} : { before }) });
      } catch {
        // No Executor conversation yet: no request made.
        return requests.size;
      }
      for (const entry of page.items) {
        if (entry.kind === "assistant" || entry.kind === "thinking" || entry.kind === "tool_call") requests.add(entry.id.split(".")[0] ?? entry.id);
      }
      before = page.next;
    } while (before !== undefined);
    return requests.size;
  };
  // Reads one Ticket's `review` calls again when its newest entry is not the one last read: each call is paired with its
  // result by `callId`.
  const refreshReviews = async (ticketId: string): Promise<void> => {
    const known = reviews.get(ticketId);
    let newest: string | undefined;
    try {
      newest = (await pivot.entries({ conversation: { ticketId }, limit: 1 })).items[0]?.id;
    } catch {
      return;
    }
    if (known !== undefined && known.newest === newest) return;
    const starts = new Map<string, number>();
    const ends = new Map<string, number>();
    let before: string | undefined;
    do {
      let page: EntriesPage;
      try {
        page = await pivot.entries({ conversation: { ticketId }, limit: 200, ...(before === undefined ? {} : { before }) });
      } catch {
        return;
      }
      for (const entry of page.items) {
        if (entry.tool !== "review" || entry.callId === undefined) continue;
        if (entry.kind === "tool_call") starts.set(entry.callId, entry.at);
        else if (entry.kind === "tool_result") ends.set(entry.callId, entry.at);
      }
      before = page.next;
    } while (before !== undefined);
    const spans: ReviewSpans = { ...(newest === undefined ? {} : { newest }), closedMs: 0 };
    for (const [callId, start] of starts) {
      const end = ends.get(callId);
      if (end === undefined) spans.openSince = Math.min(spans.openSince ?? start, start);
      else spans.closedMs += Math.max(0, end - start);
    }
    reviews.set(ticketId, spans);
  };
  const refreshReviewsOf = async (state: ItemState): Promise<void> => {
    for (const ticketId of state.tickets) if (!failed.has(ticketId) && !stopped.has(ticketId)) await refreshReviews(ticketId);
  };
  const gatesOf = (message: SessionMessage): readonly After[] => ([] as After[]).concat(message.after ?? []);
  // Counting reads every Ticket's conversation on each wake, so it runs only when a turn budget or a turn gate needs it.
  const countsTurns = script.items.some((item) => item.budgetTurns !== undefined) || script.messages.some((message) => gatesOf(message).some((gate) => "executorTurns" in gate));
  const refreshTurns = async (): Promise<void> => {
    if (!countsTurns) return;
    for (const state of items.values()) {
      let total = 0;
      for (const ticketId of state.tickets) total += await executorRequests(ticketId);
      state.executorTurns = total;
    }
  };
  // Every wake also stops the Tickets of an item whose budget, in time or in Executor requests, ran out. A stop the
  // core could not finish yet (`unavailable`) is repeated on a later wake (any event); a Ticket that already ended keeps
  // its result (`already_ended`), and only a stop that took makes the item `deadline (budget)`.
  const enforceBudgets = async (): Promise<void> => {
    for (const state of items.values()) {
      if (state.openedAt === undefined || state.stopDone) continue;
      await refreshReviewsOf(state);
      const now = Date.now();
      // Time inside `review` calls is the bench's cost, not the item's work: it is taken off the elapsed time.
      const reviewMs = reviewMsOf(state, now);
      const overReview = reviewMs >= reviewCapOf(state.item);
      const overTime = state.item.budgetMs !== undefined && now - state.openedAt - reviewMs >= state.item.budgetMs;
      const overTurns = state.item.budgetTurns !== undefined && state.executorTurns >= state.item.budgetTurns;
      if (!overReview && !overTime && !overTurns) continue;
      const live = state.tickets.filter((ticketId) => !failed.has(ticketId) && !stopped.has(ticketId));
      if (overReview) journal.note({ reviewBudgetStop: state.item.id, tickets: live, reviewMs, reviewBudgetMs: reviewCapOf(state.item) });
      journal.note({
        budgetStop: state.item.id,
        tickets: live,
        reason: overReview ? "review" : overTime ? "time" : "turns",
        budgetMs: state.item.budgetMs,
        budgetTurns: state.item.budgetTurns,
        executorTurns: state.executorTurns,
        reviewMs,
      });
      let done = true;
      for (const ticketId of live) {
        budgetStopped.add(ticketId);
        try {
          const result = (await pivot.stop({ ticketId })) as { readonly result?: string } | undefined;
          if (result?.result === "stopped") state.budgetExpired = true;
          journal.note({ budgetStopped: ticketId, result });
        } catch (error) {
          // Retried on a later wake; the wall clock still bounds the session.
          done = false;
          journal.note({ budgetStopFailed: ticketId, error: error instanceof Error ? error.message : String(error) });
        }
      }
      state.stopDone = done;
    }
  };
  const waitChange = async (): Promise<void> => {
    await waitRaw();
    await refreshTurns();
    await enforceBudgets();
  };
  const expired = (): boolean => turns.turns >= turnLimit || (wallEnd !== undefined && Date.now() >= wallEnd);
  const waitUntil = async (predicate: () => boolean): Promise<boolean> => {
    while (!predicate()) {
      if (expired()) return predicate();
      await waitChange();
    }
    return true;
  };

  function itemOf(record: MessageState): ItemState | undefined {
    return record.message.item === undefined ? undefined : items.get(record.message.item);
  }

  // True when the run this message started ended with an answer and no Ticket: the last entry of that run in Main's
  // conversation is an assistant text. Entries are newest first; the newest Trigger entry is this message's card (one
  // message is sent at a time), and the next Report card after it ends this run's segment.
  async function mainAnswered(record: MessageState): Promise<boolean> {
    if (record.handled || !record.sawMainSession || turns.inFlight > 0) return false;
    const { items: conversation } = await pivot.entries({ conversation: "main", limit: 200 });
    const own = conversation.findIndex((entry) => entry.kind === "trigger");
    if (own < 0) return false;
    let boundary = -1;
    for (let i = own - 1; i >= 0; i--) {
      const entry: ConversationEntry | undefined = conversation[i];
      if (entry?.kind === "trigger" || entry?.kind === "report") {
        boundary = i;
        break;
      }
    }
    // Newest first: the first entry of our segment that is a tool round means the run is still working; an assistant
    // text with nothing but notes above it is its last word.
    for (let i = own - 1; i > boundary; i--) {
      const entry: ConversationEntry | undefined = conversation[i];
      if (entry === undefined) break;
      if (entry.kind === "tool_call" || entry.kind === "tool_result") return false;
      if (entry.kind === "assistant") return true;
    }
    return false;
  }

  const startThreads = new Map<string, string>();

  function itemOfTicket(ticketId: string): ItemState | undefined {
    for (const state of items.values()) if (state.tickets.includes(ticketId)) return state;
    return undefined;
  }

  function apply(event: PivotEvent): void {
    if (event.kind === "ticket-finished") {
      const owner = itemOfTicket(event.ticketId);
      // The item's work ends with its last Ticket's end.
      if (owner !== undefined) owner.finishedAt = Date.now();
      ticketEnds.set(event.ticketId, Date.now());
      finished.add(event.ticketId);
      if (event.outcome === "failed") failed.add(event.ticketId);
      if (event.outcome !== "stopped") return;
      stopped.add(event.ticketId);
      // The runner's own budget stop is not a person's: it answers no `stop` message.
      if (budgetStopped.has(event.ticketId)) return;
      for (const record of records) {
        if (record.handled || record.message.label !== "stop") continue;
        if (!(itemOf(record)?.tickets.includes(event.ticketId) ?? false)) continue;
        record.action = "stopped";
        record.ticketId = event.ticketId;
        record.handled = true;
      }
      return;
    }
    if (event.kind === "ticket-opened") {
      startThreads.set(event.ticketId, event.startThread);
      // An item's budget runs from its Ticket's opening.
      const owner = itemOfTicket(event.ticketId);
      if (owner !== undefined && owner.openedAt === undefined) owner.openedAt = Date.now();
      return;
    }
    // With a channel Main answers with a `reply` call to the message's Thread; the core posts nothing on Main's behalf.
    // "ack:" sends are the core's own start notices. A reply can come before Main's create or deliver in the same run;
    // that later disposition overrides this one, and `settled` waits for Main's run to end, so the override is seen
    // before the session ends.
    if (event.kind === "receipt") {
      if (event.result !== "sent" || event.messageId.startsWith("ack:")) return;
      // A `reply` call names only a Thread. With several messages waiting in it (a burst), it answers none of them for
      // certain, so it is counted only when exactly one waits there.
      const waiting = records.filter((candidate) => !candidate.handled && candidate.sawMainSession && candidate.sentThread === event.threadKey);
      const record = waiting.length === 1 ? waiting[0] : undefined;
      if (record === undefined) return;
      record.action = "answered";
      record.handled = true;
      const item = itemOf(record);
      if (record.message.label !== "stop" && item !== undefined && item.ticketId === undefined) item.answered = true;
      return;
    }
    if (event.kind !== "disposition") return;
    if (event.source.entry !== SESSION_SOURCE.entry) return;
    // Every Ticket a message opens is counted, a second one included: that is how a duplicate shows. It also belongs to
    // the message's item, whose work, budget and outcome then span all of them.
    if (event.outcome === "started") {
      for (const candidate of records) {
        if (candidate.message.id !== event.triggerId) continue;
        const item = itemOf(candidate);
        for (const id of event.ticketIds) {
          candidate.created.add(id);
          if (item === undefined || item.tickets.includes(id)) continue;
          item.tickets.push(id);
          item.ticketId ??= id;
        }
      }
    }
    // A Ticket action wins over a reply seen first: Main often tells the person what it is doing ("reopened …") before
    // its create or deliver commits, and that reply's receipt reaches us first.
    const record = records.find(
      (candidate) => candidate.message.id === event.triggerId && (!candidate.handled || (candidate.action === "answered" && event.outcome !== "main-session")),
    );
    if (record === undefined) return;
    switch (event.outcome) {
      case "filtered":
        record.action = "filtered";
        record.handled = true;
        break;
      case "started": {
        const ticketId = event.ticketIds[0];
        if (ticketId === undefined) return;
        record.action = "created";
        record.ticketId = ticketId;
        record.handled = true;
        // The item's Tickets were recorded above, with every Ticket this trigger opened.
        break;
      }
      case "delivered":
      case "resumed":
      case "ticket": {
        const ticketId = event.ticketIds[0];
        if (ticketId === undefined) return;
        record.action = "delivered";
        record.via = event.outcome;
        if (event.outcome === "resumed") {
          finished.delete(ticketId);
          ticketEnds.delete(ticketId);
        }
        record.ticketId = ticketId;
        record.handled = true;
        break;
      }
      case "main-session":
        // Main's turn is still running: a later `started`/`delivered` may still come, else Main answers in text.
        record.sawMainSession = true;
        break;
    }
  }

  const offEvents = pivot.events.subscribe((event) => {
    journal.record(event);
    apply(event);
    notify();
  });
  const offTurns = turns.subscribe(notify);
  const newest = await pivot.entries({ conversation: "main", limit: 1 });
  const watch = await pivot.watchEntries({ conversation: "main", ...(newest.items[0] === undefined ? {} : { after: newest.items[0].id }) }, () => notify());

  const threadFor = (message: SessionMessage): string => {
    if (!message.thread.startsWith("item:")) return message.thread;
    const item = items.get(message.thread.slice("item:".length));
    if (item?.ticketId === undefined) throw new Error(`message "${message.id}" names item "${message.thread.slice("item:".length)}" before its Ticket exists`);
    // A Ticket's start Thread is the one its `ticket-opened` event names: a messenger opens its own (a fake one names it
    // `fake:thread:<trigger>`); without one the core makes `<entry>:t-<ticketId>` (`create-ticket.ts`).
    return startThreads.get(item.ticketId) ?? `${SESSION_SOURCE.entry}:t-${item.ticketId}`;
  };

  const gateHolds = (gate: After): boolean => {
    if ("start" in gate) return true;
    if ("ticketOpened" in gate) return items.get(gate.ticketOpened)?.ticketId !== undefined;
    if ("executorTurns" in gate) {
      // The change is sent once the Executor made `n` requests, or at once if the work already ended before it got
      // there: a person who changes the request does not know it is done, and the change then reopens the Ticket.
      const state = items.get(gate.executorTurns.item);
      if (state === undefined) return false;
      const ended = state.tickets.length > 0 && state.tickets.every((ticketId) => finished.has(ticketId));
      return state.executorTurns >= gate.executorTurns.n || ended;
    }
    return records.some((record) => record.message.id === gate.messageHandled && record.handled);
  };

  let receivedAt = Date.now();
  try {
    for (const record of records) {
      const gates = gatesOf(record.message);
      let ready = true;
      for (const gate of gates) ready = (await waitUntil(() => gateHolds(gate))) && ready;
      if (!ready) break;
      await input.beforeSend?.(record.message);
      const trigger: Trigger = {
        source: SESSION_SOURCE,
        triggerId: record.message.id,
        threadKeys: [threadKey(threadFor(record.message))],
        author: { id: "person" },
        text: record.message.text,
        addressed: true,
        receivedAt: receivedAt++,
        raw: {},
      };
      record.sentThread = trigger.threadKeys[0];
      journal.send(record.message, trigger);
      await pivot.receive(trigger);
      // A burst sends the next job at once; its handling is waited for with everything else before the session settles.
      if (record.message.waitHandled === false) continue;
      while (!record.handled && !expired()) {
        if (!input.answersThroughChannel && (await mainAnswered(record))) {
          // Main answered in text instead of opening or delivering a Ticket. A `stop` Main answered without stopping is
          // a misroute: the label decides `correct`, and the item keeps whatever its own Ticket says.
          record.action = "answered";
          record.handled = true;
          const item = itemOf(record);
          if (record.message.label !== "stop" && item !== undefined && item.ticketId === undefined) item.answered = true;
          break;
        }
        await waitChange();
      }
      if (!record.handled) break;
    }

    // Every message handled and every Ticket no longer working: nothing can change an outcome now.
    let done: boolean;
    while (true) {
      dirty = false;
      done = await settled();
      if (done || expired()) break;
      await waitChange();
    }

    const endedAt = Date.now();
    return {
      messages: records.map((record) => messageResult(record, items)),
      items: await itemResults(endedAt),
      turns: turns.turns,
      finished: done ? "settled" : "deadline",
    };
  } finally {
    offEvents();
    offTurns();
    await watch.stop();
    await journal.close();
  }

  async function settled(): Promise<boolean> {
    if (turns.inFlight > 0) return false;
    if (records.some((record) => !record.handled)) return false;
    for (const item of items.values()) {
      for (const ticketId of item.tickets) {
        // A failed or stopped Ticket keeps `working` until a retry: its outcome is already final.
        if (failed.has(ticketId) || stopped.has(ticketId)) continue;
        const view = await pivot.read({ kind: "ticket", ticketId });
        if (view !== undefined && view.status === "working") return false;
      }
    }
    return mainAtRest();
  }

  // Main's run has ended: no request in flight, and the newest entry of its conversation is the model's last word (text,
  // or a thinking-only turn that stays silent). A tool call or result means a tool is running or the next request is
  // about to start, and no request is in flight then; a Trigger or Report card means a run Main has yet to make. Without
  // this, a reply sent before `create_ticket` in the same run ended the session before the Ticket existed.
  async function mainAtRest(): Promise<boolean> {
    if (turns.inFlight > 0) return false;
    const { items: newest } = await pivot.entries({ conversation: "main", limit: 20 });
    const last = newest.find((entry) => entry.kind !== "system");
    return last === undefined || last.kind === "assistant" || last.kind === "thinking";
  }

  async function itemResults(endedAt: number): Promise<ItemResult[]> {
    const results: ItemResult[] = [];
    for (const state of items.values()) {
      for (const ticketId of state.tickets) await refreshReviews(ticketId);
      const outcome = await outcomeOf(state);
      const cause: DeadlineCause | undefined =
        outcome !== "deadline" ? undefined : state.ticketId === undefined ? "no-ticket" : state.budgetExpired ? "budget" : "session";
      results.push({
        id: state.item.id,
        ...(state.ticketId === undefined ? {} : { ticketId: state.ticketId, tickets: [...state.tickets] }),
        outcome,
        ...(cause === undefined ? {} : { deadlineCause: cause }),
        ...(state.item.budgetMs === undefined ? {} : { budgetMs: state.item.budgetMs }),
        ...(state.item.budgetTurns === undefined ? {} : { budgetTurns: state.item.budgetTurns }),
        ...(countsTurns ? { executorTurns: state.executorTurns } : {}),
        ...(state.openedAt === undefined ? {} : { workMs: (state.finishedAt ?? endedAt) - state.openedAt, reviewMs: reviewMsOf(state, endedAt) }),
      });
    }
    return results;
  }

  // An item ends as its last Ticket ended: a later Ticket carries the work a message added to it.
  async function outcomeOf(state: ItemState): Promise<ItemOutcome> {
    const ticketId = state.tickets.at(-1);
    if (ticketId === undefined) return state.answered ? "answered" : "deadline";
    const view: TicketView | undefined = await pivot.read({ kind: "ticket", ticketId });
    if (view === undefined) return "deadline";
    const sealed = view.outcome?.state;
    if (sealed === "ready") return "ready";
    if (sealed === "dropped") return "dropped";
    if (failed.has(ticketId)) return "failed";
    // The runner's own stop at the end of the budget: the item ran out of time, a person stopped nothing.
    if (state.budgetExpired) return "deadline";
    if (stopped.has(ticketId) || view.stage === "stopped") return "stopped";
    // Waiting on the person: a blocked report, or an open question (`attention`) or nothing to do (`idle`) with the
    // Executor stopped. The work is neither claimed done nor cut by a limit.
    if (view.status === "blocked" || view.status === "attention" || view.status === "idle" || view.latestReport?.state === "blocked") return "blocked";
    return "deadline";
  }
}

function messageResult(record: MessageState, items: Map<string, ItemState>): MessageResult {
  const item = record.message.item === undefined ? undefined : items.get(record.message.item);
  const action = record.action ?? "unhandled";
  const base = {
    id: record.message.id,
    label: record.message.label,
    action,
    ...(record.ticketId === undefined ? {} : { ticketId: record.ticketId }),
    tickets: record.created.size,
    ...(record.via === undefined ? {} : { via: record.via }),
  };
  switch (record.message.label) {
    case "new":
      // The Ticket a `new` message should open is index 0 of its trigger: the one whose work directory was linked.
      return { ...base, correct: action === "created" && record.ticketId === ticketIdFor(record.message.id, 0) };
    case "deliver":
      return { ...base, correct: action === "delivered" && (item === undefined || record.ticketId === item.ticketId) };
    case "answer":
      return { ...base, correct: action === "answered" };
    case "stop":
      return { ...base, correct: action === "stopped" && (item === undefined || (record.ticketId !== undefined && item.tickets.includes(record.ticketId))) };
  }
}
