import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { FauxResponseFactory } from "@earendil-works/pi-ai/providers/faux";
import { CompactionEntry } from "@earendil-works/pi-durable";
import type { Storage } from "@earendil-works/pi-durable";
import type { Trigger } from "@pivot/extension-api";
import { type FakeMessenger, waitForValue } from "@pivot/extension-api/testing";
import type { CompactionRequestView, ConversationRef } from "../src/api.ts";
import { CLEARED_LINE } from "../src/compaction.ts";
import { ticketIdFrom } from "./ticket-alias-kit.ts";
import { ACK } from "./follow-kit.ts";
import { waitStatus } from "./attention-kit.ts";
import { deliverInput, periodsSettled, post, userTexts } from "./follow-kit.ts";
import { threadKey, type ThreadKey } from "@pivot/extension-api";
import { call, ctx, lastOf, observedTelemetry, parseTrigger, quiesce, say, SOURCE, startPivot, withTimeout, type Last, type ObservedTelemetry, type StartConfig, type Started } from "./kit.ts";
import { parseTicketList } from "./read-format.ts";
import { mainForReads, sharedParts, type Clock, type Kind, type MainReads, type SharedParts } from "./read-kit.ts";
import { assertMainNoDuplicates, crashAt, fell, shield, stopAndReopen } from "./recovery-kit.ts";
import type { ExecQ } from "./attention-kit.ts";

// Main's system prompt is main.md and every tool prompt, about four characters a token. A compaction fixture window the
// prompt alone fills compacts the same overflow again once its summary is in: the scenario these tests set up is one
// compaction per overflow (#729). The window is therefore the prompt's own size plus the kept recent context (400), the
// reserve (1,000) and room for a summary, rather than a constant a prompt edit can outgrow.
const PROMPTS = resolve(dirname(fileURLToPath(import.meta.url)), "../prompts");
const PROMPT_TOKENS = Math.ceil(
  [join(PROMPTS, "main.md"), ...readdirSync(join(PROMPTS, "tools")).sort().map((name) => join(PROMPTS, "tools", name))]
    .reduce((chars, path) => chars + readFileSync(path, "utf8").length, 0) / 4,
);
export const COMPACTING = {
  mainContextWindow: PROMPT_TOKENS + 6000,
  compaction: { enabled: true, reserveTokens: 1000, keepRecentTokens: 400, backgroundTokens: 0 },
} as const satisfies Pick<StartConfig, "mainContextWindow" | "compaction">;

// For a compaction a person asks for: automatic compaction off, and little kept verbatim, so a few fillers are enough.
export const ON_REQUEST = { compaction: { enabled: false, keepRecentTokens: 400 } } as const satisfies Pick<StartConfig, "compaction">;

/** Polls `read` until it holds; a requested compaction's settle commit ends no span, so `telemetry.waitFor` would not see it. */
export async function until<T>(read: () => Promise<T>, holds: (value: T) => boolean, what: string): Promise<T> {
  const held = await waitForValue(async () => {
    const value = await read();
    return holds(value) ? { value } : undefined;
  }, what);
  return held.value;
}

/** The newest requested compaction of `conversation`, once it is no longer running. */
export async function settledRequest(pivot: Pick<Started, "core">, conversation: ConversationRef = "main"): Promise<CompactionRequestView> {
  const status = await until(
    () => pivot.core.read({ kind: "compaction", conversation }),
    (value) => value?.last !== undefined && value.last.state !== "running",
    "the requested compaction to end",
  );
  assert.ok(status?.last);
  return status.last;
}

export const NOT_COMPACTING = { ...COMPACTING, compaction: { enabled: false } } as const satisfies Pick<StartConfig, "mainContextWindow" | "compaction">;

const FILLER_BODY = "lorem ipsum dolor sit amet consectetur ".repeat(21);

export const fillerText = (n: number): string => `filler ${n}: ${FILLER_BODY}`;

interface SummaryTicket {
  readonly ticketId: string;
  readonly status: string;
  readonly title: string;
  readonly start?: string;
  readonly attached: readonly string[];
  readonly updated: string;
  readonly latest?: string;
  readonly model?: string;
  readonly thinkingLevel?: string;
  readonly outcome?: string;
  readonly questions: readonly { readonly id: string; readonly blocking: boolean; readonly text: string }[];
}

interface ParsedSummary {
  readonly asOf: string;
  readonly openTotal: number;
  readonly open: readonly SummaryTicket[];
  readonly overflow?: number;
  readonly endedTotal: number;
  readonly endedShown: number;
  readonly ended: readonly SummaryTicket[];
  readonly older?: number;
  readonly digest: readonly string[];
}

const TICKET = /^ticket (\S+) \((\w+)\) "(.*)"(?: start=(\S+))?(?: attached=(\S+))? updated=(\S+)$/;
const SUMMARY_QUESTION = /^ {2}question: (\S+) \((blocking|non-blocking)\): (.*)$/;

// Unknown lines throw, so a change of the summary format fails loudly.
export function parseSummary(text: string): ParsedSummary {
  const open: SummaryTicket[] = [];
  const ended: SummaryTicket[] = [];
  const digest: string[] = [];
  let asOf = "";
  let openTotal = -1;
  let endedTotal = -1;
  let endedShown = -1;
  let overflow: number | undefined;
  let older: number | undefined;
  let section: "open" | "ended" | "digest" = "open";
  let current: { -readonly [K in keyof SummaryTicket]: SummaryTicket[K] } | undefined;
  const questions: { id: string; blocking: boolean; text: string }[] = [];
  const flush = (): void => {
    if (current === undefined) return;
    const done = { ...current, questions: [...questions] };
    questions.length = 0;
    (section === "ended" ? ended : open).push(done);
    current = undefined;
  };
  for (const line of text.split("\n")) {
    let match: RegExpExecArray | null;
    if ((match = /^pivot-state asof=(\S+)$/.exec(line))) asOf = match[1]!;
    else if ((match = /^open-tickets: (\d+)$/.exec(line))) openTotal = Number(match[1]);
    else if ((match = TICKET.exec(line))) {
      flush();
      current = {
        ticketId: ticketIdFrom(match[1]!),
        status: match[2]!,
        title: match[3]!,
        ...(match[4] === undefined ? {} : { start: match[4] }),
        attached: match[5] === undefined ? [] : match[5].split(","),
        updated: match[6]!,
        questions: [],
      };
    } else if ((match = /^ {2}latest: (.*)$/.exec(line))) current = { ...current!, latest: match[1]! };
    else if ((match = /^ {2}model: (.*)$/.exec(line))) current = { ...current!, model: match[1]! };
    else if ((match = /^ {2}thinking: (.*)$/.exec(line))) current = { ...current!, thinkingLevel: match[1]! };
    else if ((match = /^ {2}outcome: (.*)$/.exec(line))) current = { ...current!, outcome: match[1]! };
    else if ((match = SUMMARY_QUESTION.exec(line))) questions.push({ id: match[1]!, blocking: match[2] === "blocking", text: match[3]! });
    else if ((match = /^open-overflow: (\d+) more open tickets; call read_tickets$/.exec(line))) {
      flush();
      overflow = Number(match[1]);
    } else if ((match = /^ended-tickets: (\d+) \(newest (\d+) shown\)$/.exec(line))) {
      flush();
      section = "ended";
      endedTotal = Number(match[1]);
      endedShown = Number(match[2]);
    } else if ((match = /^older-ended: (\d+); call read_tickets$/.exec(line))) {
      flush();
      older = Number(match[1]);
    } else if (line === "digest:") {
      flush();
      section = "digest";
    } else if (line.startsWith("· ")) digest.push(line);
    // `/clear`'s header: one line saying the earlier turns are gone, and a note that says the same about the snapshot.
    else if (line === CLEARED_LINE) continue;
    else if (line.startsWith("note: ")) continue;
    else throw new Error(`parseSummary: unknown line ${JSON.stringify(line)}`);
  }
  flush();
  return {
    asOf,
    openTotal,
    open,
    ...(overflow === undefined ? {} : { overflow }),
    endedTotal,
    endedShown,
    ended,
    ...(older === undefined ? {} : { older }),
    digest,
  };
}

const messageOf = (relay: string): string => relay.slice(relay.indexOf("\n\n") + 2);

export const SUMMARY_TEXT = "fixed model summary";

interface MainStatus extends MainReads {
  // Requests that carried no tool definitions (Durable's own summary request); each is answered with SUMMARY_TEXT.
  readonly summaryRequests: Last[];
  // The text of every read_tickets result an `OLD:` message made, and of the deliver result that followed.
  readonly oldFinds: string[];
  readonly oldDelivers: string[];
}

// Besides everything mainForReads does:
//   OLD:<words>   call read_tickets with the words, then deliver to the single match, then reply in the message's thread
function mainForStatus(): MainStatus {
  const inner = mainForReads();
  const calls: Last[] = [];
  const waiters: { count: number; resolve: () => void }[] = [];
  const oldFinds: string[] = [];
  const oldDelivers: string[] = [];
  const summaryRequests: Last[] = [];
  let old: { readonly ref: string; readonly thread: string; stage: "find" | "deliver" } | undefined;

  const factory: FauxResponseFactory = async (...args) => {
    const [context] = args;
    const last = lastOf(context.messages);
    calls.push(last);
    for (const waiter of waiters) if (calls.length >= waiter.count) waiter.resolve();
    if (!context.messages.some((message) => message.role === "system" && (message.toolsAdded?.length ?? 0) > 0)) {
      summaryRequests.push(last);
      return say(SUMMARY_TEXT);
    }
    if (old !== undefined && last.role === "toolResult") {
      if (old.stage === "find") {
        oldFinds.push(last.text);
        const items = parseTicketList(last.text).items;
        old.stage = "deliver";
        const first = items[0];
        if (items.length !== 1 || first === undefined) {
          const thread = old.thread;
          old = undefined;
          return call("reply", { threadKey: thread, text: `matches: ${items.length}` });
        }
        return call("deliver", { triggerRef: old.ref, ticketId: first.ticketId });
      }
      oldDelivers.push(last.text);
      const thread = old.thread;
      old = undefined;
      return call("reply", { threadKey: thread, text: ACK });
    }
    const trigger = last.role === "user" ? parseTrigger(last.text) : undefined;
    if (trigger) {
      const command = /^OLD:(.*)$/s.exec(messageOf(last.text));
      if (command) {
        old = { ref: trigger.ref, thread: trigger.thread, stage: "find" };
        return call("read_tickets", { text: command[1]!.trim() });
      }
    }
    return inner.factory(...args);
  };

  return {
    ...inner,
    calls,
    factory,
    oldFinds,
    oldDelivers,
    summaryRequests,
    whenCalls(count) {
      if (calls.length >= count) return Promise.resolve();
      return new Promise((resolve) => waiters.push({ count, resolve }));
    },
  };
}

// Trigger relays in the raw history of every conversation: a compaction never deletes any.
export async function rawRelayCount(storage: Storage): Promise<number> {
  let count = 0;
  const conversations = await storage.scanConversations({}, 200, undefined, ctx);
  for (const conversation of conversations.items) {
    let cursor: Awaited<ReturnType<Storage["scanEntries"]>>["next"];
    do {
      const page = await storage.scanEntries({ conversationId: conversation.id, order: "ascending" }, 200, cursor, ctx);
      for (const entry of page.items) {
        const message = entry.model?.[0];
        const content = message?.content as string | { type: string; text?: string }[] | undefined;
        const text = typeof content === "string" ? content : (content ?? []).map((part) => (part.type === "text" ? (part.text ?? "") : "")).join("");
        if (message?.role === "user" && text.startsWith("[trigger ")) count += 1;
      }
      cursor = page.next;
    } while (cursor !== undefined);
  }
  return count;
}

export async function rawCompactionCount(storage: Storage): Promise<number> {
  let count = 0;
  const conversations = await storage.scanConversations({}, 200, undefined, ctx);
  for (const conversation of conversations.items) {
    let cursor: Awaited<ReturnType<Storage["scanEntries"]>>["next"];
    do {
      const page = await storage.scanEntries({ conversationId: conversation.id, order: "ascending" }, 200, cursor, ctx);
      count += page.items.filter((entry) => CompactionEntry.is(entry)).length;
      cursor = page.next;
    } while (cursor !== undefined);
  }
  return count;
}

function holdingExec(inner: ExecQ, shouldHold: (users: readonly string[]) => boolean, release: Promise<void>): ExecQ {
  const factory: FauxResponseFactory = async (...args) => {
    const [context, options] = args;
    if (shouldHold(userTexts(context.messages))) {
      const signal = options?.signal;
      const aborted = new Promise<void>((resolve) => {
        if (signal === undefined || signal.aborted) resolve();
        else signal.addEventListener("abort", () => resolve(), { once: true });
      });
      await Promise.race([aborted, release]);
      return say("held");
    }
    return inner.factory(...args);
  };
  return { ...inner, factory };
}

export interface CompactionParts extends SharedParts {
  readonly main: MainStatus;
}

// Everything that survives a reopen: the fakes, the storage and the clock. `hold` makes the matching Executor requests
// (given the user messages of the request) wait until the conversation is aborted.
export function compactionParts(hold?: (users: readonly string[]) => boolean): CompactionParts {
  const base = sharedParts();
  const exec = hold === undefined ? base.exec : holdingExec(base.exec, hold, base.released.promise);
  return { ...base, exec, main: mainForStatus() } as CompactionParts;
}

interface CompactionOptions extends Pick<StartConfig, "testHooks" | "restartLimit" | "onReport" | "onEvent" | "mainContextWindow" | "execContextWindow" | "compaction"> {
  readonly parts?: CompactionParts;
  // Wraps the shared storage (a crash point arms it); the default only ignores close.
  readonly wrap?: (base: Storage) => Storage;
}

export interface CompactionWorld {
  readonly pivot: Started;
  readonly messenger: FakeMessenger;
  readonly main: MainStatus;
  readonly exec: ExecQ;
  readonly executor: SharedParts["executor"];
  readonly telemetry: ObservedTelemetry;
  readonly clock: Clock;
  readonly parts: CompactionParts;
  release(): void;
  // A new Ticket whose Executor plays `kind`; resolves once the Ticket reads as that kind.
  ticket(brief: string, kind?: Kind): Promise<{ readonly ticketId: string; readonly startThread: string; readonly trigger: Trigger }>;
  say(thread: string, text: string): ReturnType<typeof post>;
  // Posts an addressed message in the channel and waits for Main to finish its turn.
  post(text: string): Promise<Trigger>;
  // Posts `count` filler messages in the channel, awaiting Main after each.
  fill(count: number): Promise<void>;
  // Posts fillers until the Main Session holds `count` compaction entries (at most `max` posts); resolves with the posts made.
  driveUntilCompactions(count: number, max?: number): Promise<number>;
  deliver(ticketId: string, thread: string, text: string): Promise<Trigger>;
  // Closes this open (Pivot and host).
  stop(): Promise<void>;
  // Opens the next one over the same shared parts (`reopened()`, a restarted messenger), for `recovery-kit`'s
  // `stopAndReopen` (does not stop this open itself; the caller's `pivot.stop()` already did).
  reopen(): Promise<CompactionWorld>;
}

export async function startCompaction(options: CompactionOptions): Promise<CompactionWorld> {
  const parts = options.parts ?? compactionParts();
  const { clock, kinds, main, exec, executor } = parts;
  const telemetry = observedTelemetry();
  const pivot = await startPivot({
    main,
    exec,
    executor: executor.extension,
    messenger: parts.messenger,
    storage: (options.wrap ?? shield)(parts.storage),
    telemetry,
    now: clock.now,
    ...(options.testHooks ? { testHooks: options.testHooks } : {}),
    ...(options.restartLimit === undefined ? {} : { restartLimit: options.restartLimit }),
    ...(options.onReport ? { onReport: options.onReport } : {}),
    ...(options.onEvent ? { onEvent: options.onEvent } : {}),
    ...(options.mainContextWindow === undefined ? {} : { mainContextWindow: options.mainContextWindow }),
    ...(options.execContextWindow === undefined ? {} : { execContextWindow: options.execContextWindow }),
    ...(options.compaction === undefined ? {} : { compaction: options.compaction }),
  });
  let posted = 0;
  const world: CompactionWorld = {
    pivot,
    messenger: pivot.messenger,
    main,
    exec,
    executor,
    telemetry,
    clock,
    parts,
    release: () => parts.released.resolve(),
    reopen: () => startCompaction({ ...options, parts: reopened(parts) }),
    async ticket(brief, kind = "completed") {
      kinds.set(brief, kind);
      clock.advance(1000);
      const trigger = await pivot.messenger.emit({ text: `start ${brief}`, addressed: false });
      const target = executor.conversations.length + 1;
      const { ticketId, startThread } = await pivot.core.createTicket({ source: SOURCE, triggerId: trigger.triggerId, brief });
      await executor.whenStarted(target);
      if (kind === "attention" || kind === "blocked" || kind === "idle" || kind === "working") {
        await waitStatus(pivot, telemetry, ticketId, kind);
      } else if (kind === "stopped") {
        await pivot.core.stop({ ticketId });
        await waitStatus(pivot, telemetry, ticketId, "stopped");
      } else {
        await telemetry.waitFor(periodsSettled(pivot, ticketId, 1), `Ticket ${ticketId} to end and seal`);
      }
      await withTimeout(pivot.probe.mainIdle(), "Main to finish the Report relays");
      return { ticketId, startThread, trigger };
    },
    say: (thread, text) => post(pivot, thread, text),
    async post(text) {
      clock.advance(10);
      const trigger = await pivot.messenger.emit({ text, addressed: true });
      await withTimeout(pivot.probe.mainIdle(), "Main to answer a message");
      return trigger;
    },
    async fill(count) {
      for (let index = 0; index < count; index += 1) {
        posted += 1;
        await world.post(fillerText(posted));
      }
    },
    async driveUntilCompactions(count, max = 200) {
      let made = 0;
      while ((await pivot.probe.mainCompactions()) < count) {
        assert.ok(made < max, `${count} compactions within ${max} posts (reached ${await pivot.probe.mainCompactions()})`);
        await world.fill(1);
        made += 1;
      }
      return made;
    },
    async deliver(ticketId, thread, text) {
      const trigger = await post(pivot, thread, text);
      await pivot.core.deliver(deliverInput(ticketId, trigger));
      return trigger;
    },
    stop: () => pivot.stop(),
  };
  return world;
}

export async function withCompaction(options: CompactionOptions, body: (world: CompactionWorld) => Promise<void>): Promise<void> {
  const world = await startCompaction(options);
  try {
    await body(world);
  } finally {
    await world.stop();
  }
}

// The same shared parts over a restarted messenger, as every reopen of the recovery kits does.
export const reopened = (parts: CompactionParts): CompactionParts => ({ ...parts, messenger: parts.messenger.restart() });

// A Ticket whose only period faulted: the process was killed at settle.before-seal until the restart limit. Returns the
// parts of the last open (stopped) to carry on with.
export async function faultTicket(
  parts: CompactionParts,
  brief: string,
  restartLimit: number,
): Promise<{ readonly ticketId: string; readonly startThread: string; readonly parts: CompactionParts }> {
  parts.kinds.set(brief, "completed");
  const firstCrash = crashAt("settle.before-seal");
  const first = await startCompaction({ parts, restartLimit, testHooks: firstCrash.hooks, wrap: firstCrash.wrap });
  const trigger = await first.pivot.messenger.emit({ text: `start ${brief}`, addressed: false });
  const { ticketId, startThread } = await first.pivot.core.createTicket({ source: SOURCE, triggerId: trigger.triggerId, brief });
  await fell(first.pivot, firstCrash);
  let current = parts;
  for (let kills = 1; ; kills += 1) {
    assert.ok(kills <= restartLimit + 3, "the Ticket faulted within the bound");
    current = reopened(current);
    const crash = crashAt("settle.before-seal");
    const opened = await startCompaction({ parts: current, restartLimit, testHooks: crash.hooks, wrap: crash.wrap }).then(
      (world) => ({ world }),
      (error: unknown) => ({ error }),
    );
    if ("error" in opened) {
      await crash.hit;
      continue;
    }
    const { world } = opened;
    const faulted = async (): Promise<boolean> => (await world.pivot.core.read({ kind: "ticket", ticketId }))?.status === "faulted";
    const outcome = await Promise.race([
      crash.hit.then(() => "crashed" as const),
      world.telemetry.waitFor(faulted, "the Ticket to fault").then(() => "faulted" as const),
    ]);
    if (outcome === "crashed") {
      await fell(world.pivot, crash);
      continue;
    }
    await withTimeout(world.pivot.probe.mainIdle(), "Main to hear of the fault");
    await world.stop();
    return { ticketId, startThread, parts: current };
  }
}

// The command OLD:invoice plays against mainForStatus: read_tickets "invoice" then deliver to the single match, the way
// CR1/CR2 mirror K1/K2's post-crash story (e2e's assertCompactStory).
const OLD_COMMAND = "OLD:invoice";

// Every channel the fake platform knows (the home channel plus every opened Ticket thread), the way recovery-kit's
// OpenSnapshot does: a thread a test never named is covered too.
function knownThreads(pivot: Started): readonly ThreadKey[] {
  return [pivot.messenger.channel, ...pivot.messenger.openedThreads.map((thread) => thread.threadKey)];
}

// How many posts each known channel already holds; `since` on `assertNoDuplicatePosts` reads only what came after.
export function postCounts(world: CompactionWorld): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const thread of knownThreads(world.pivot)) counts[thread] = world.pivot.messenger.posts(thread).length;
  return counts;
}

// G3/K5 for the compaction story: no bot message posted twice in any channel the fake platform knows (the Trigger
// and Report card check is `recovery-kit`'s `assertMainNoDuplicates`, shared with follow, stop and attention).
// `since` (from `postCounts`, taken before the driving fillers that build up the Main Session run) excludes them:
// that loop answers each identical filler with the same plain "ok" by design, posted because the message was
// addressed, not because anything was duplicated; the story this check owns starts after it.
export function assertNoDuplicatePosts(world: CompactionWorld, since: Readonly<Record<string, number>> = {}): void {
  for (const thread of knownThreads(world.pivot)) {
    const texts = world.pivot.messenger
      .posts(thread)
      .slice(since[thread] ?? 0)
      .map((post) => post.text);
    assert.equal(new Set(texts).size, texts.length, `the bot posted twice in ${thread} since the snapshot`);
  }
  assertMainNoDuplicates(world.main);
}

// K1/K2's post-crash story for CR1/CR2, run once `assertIntact` has already made the one STATUS? call: OLD:invoice
// resumes the completed Ticket exactly once (a second Assignment, by the live deliver tool, not `core.deliver`), C's
// thread shows exactly two ready reports (the default Executor script reports ready with text built from the
// conversation's own first user message, which differs between the brief and the resume text, so the two reports
// are never identical), the earlier STATUS? reply reached the platform exactly once, and the board reads ok.
export async function assertResumedStory(world: CompactionWorld, ticketC: string, threadC: string): Promise<void> {
  const { pivot, main, executor } = world;
  const startsBefore = executor.starts.length;
  const periodsBefore = (await pivot.probe.periods(ticketC)).length;
  await world.post(OLD_COMMAND);
  await quiesce(pivot, pivot.messenger);
  assert.equal(executor.starts.length, startsBefore + 1, "OLD:invoice resumed C with exactly one new Assignment");
  const resumed = executor.starts.at(-1);
  assert.equal(resumed?.number, 2, "the resume is C's second Assignment");
  assert.equal((await pivot.probe.periods(ticketC)).length, periodsBefore + 1, "exactly one new period for the resume");
  assert.equal(main.oldDelivers.length, 1, "the deliver tool for OLD:invoice ran exactly once");
  const cTexts = pivot.messenger.posts(threadKey(threadC)).map((post) => post.text);
  assert.equal(cTexts.filter((text) => text.startsWith("RESULT:")).length, 2, "C's thread holds exactly two ready messages");
  const channelTexts = pivot.messenger.posts(pivot.messenger.channel).map((post) => post.text);
  assert.equal(channelTexts.filter((text) => text.startsWith("ids:")).length, 1, "the STATUS? reply reached the platform once");
  const health = (await pivot.core.read({ kind: "health" })).find((entry) => entry.key === "core/main-compaction");
  assert.equal(health?.status, "ok", "the compaction board reads ok after the resume");
}

// Opt-in quiet reopen for the compaction world, over `recovery-kit`'s `stopAndReopen` (the stop-then-reopen
// mechanics every kit's quiet reopen shares): quiesce, snapshot every known thread's posts, every named Ticket's
// read and the global reads, reopen over the same shared parts, quiesce again, and require the second snapshot to
// equal the first. The snapshot's own shape stays local: it covers several named Ticket reads, not `recovery-kit`'s
// one `ticketId`, and carries no `periods` field, so it cannot be `recovery-kit`'s `OpenSnapshot`.
// `main`, `exec` and `executor` are the same objects across the reopen (`reopened()` only restarts the messenger),
// so their counters are already cumulative; `mainFaux`/`execFaux` call counts are not (they restart per open) and
// are not used here.
export async function assertQuietCompactionReopen(world: CompactionWorld, ticketIds: readonly string[], _options: CompactionOptions): Promise<CompactionWorld> {
  // `starts.length` is a raw call count: an open (never-settled) Assignment is re-invoked with the same number on
  // every reopen, the at-least-once contract this design's own lesson names. Count distinct (ticketId, number) pairs
  // instead, so a quiet reopen of A and B (still blocked and working) does not look like new work.
  const distinctStarts = () => new Set(world.executor.starts.map((assignment) => `${assignment.ticketId}\u0000${assignment.number}`)).size;
  const countersOf = (): Record<string, number> => ({ mainCalls: world.main.calls.length, execCalls: world.exec.calls.length, starts: distinctStarts() });
  const snapshot = async (pivot: Started) => {
    const posts: Record<string, readonly string[]> = {};
    for (const thread of knownThreads(pivot)) posts[thread] = pivot.messenger.posts(thread).map((post) => post.text);
    const reads: Record<string, unknown> = { openTickets: await pivot.core.read({ kind: "open-tickets" }), pendingReceipts: await pivot.probe.pendingReceipts() };
    for (const ticketId of ticketIds) reads[`ticket:${ticketId}`] = await pivot.core.read({ kind: "ticket", ticketId });
    return { posts, reads, counters: countersOf() };
  };
  await quiesce(world.pivot, world.pivot.messenger);
  const before = await snapshot(world.pivot);
  const reopenedWorld = await stopAndReopen(world);
  try {
    await quiesce(reopenedWorld.pivot, reopenedWorld.pivot.messenger);
    const after = await snapshot(reopenedWorld.pivot);
    assert.deepEqual(after.posts, before.posts, "a quiet reopen posted or changed a platform message");
    assert.deepEqual(after.reads, before.reads, "a quiet reopen changed a core read");
    for (const name of Object.keys(before.counters)) {
      assert.equal(after.counters[name], before.counters[name], `a quiet reopen moved counter "${name}"`);
    }
  } catch (error) {
    await reopenedWorld.stop();
    throw error;
  }
  return reopenedWorld;
}
