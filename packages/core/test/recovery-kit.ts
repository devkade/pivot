import assert from "node:assert/strict";
import type { Storage } from "@earendil-works/pi-durable";
import { MemoryStorage } from "@earendil-works/pi-durable/storage/memory";
import { inputText, threadKey, type Assignment, type ExecutorAgentProfile, type ExecutorConversation, type ExecutorExtension } from "@pivot/extension-api";
import { createFakeMessenger, type FakeMessenger } from "@pivot/extension-api/testing";
import type { FailpointName, PivotTestHooks } from "../src/index.ts";
import { ticketIdOf } from "../src/ids.ts";
import {
  call,
  ctx,
  deferred,
  observedTelemetry,
  openedIn,
  parseReport,
  parseTrigger,
  quiesce,
  say,
  scripted,
  SOURCE,
  startPivot,
  type ObservedTelemetry,
  type Scripted,
  type Started,
  withTimeout,
} from "./kit.ts";

export const RESULT_TEXT = "hello.txt written";
// What Main says in a new Ticket's Thread. Its wording is the model's own, so tests never assert on it beyond being the
// first post of the Thread (packages/core/prompts/main.md).
export const MAIN_START = "started on it";
export const TEST_OPTIONS = { timeout: 60_000 };

export interface Crash {
  readonly hooks: Omit<PivotTestHooks, "onOpen">;
  readonly hit: Promise<void>;
  wrap(base: Storage): Storage;
}

// A closed session closes its Storage; MemoryStorage cannot be reopened, so every core runs over a proxy that ignores close.
function guard(base: Storage, failing: () => boolean): Storage {
  return new Proxy(base, {
    get(target, property) {
      if (property === "close") return async () => {};
      if (property === "commit") {
        return (batches: never, receive: never, context: never) => {
          if (failing()) throw new Error("storage lost (injected crash)");
          return target.commit(batches, receive, context);
        };
      }
      const value = Reflect.get(target, property, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  }) as Storage;
}

export const shield = (base: Storage): Storage => guard(base, () => false);

interface ArmedCrash {
  readonly storage: Storage;
  // Every commit rejects from the moment this is called: the same injected crash as `crashAt`, but armed by the
  // caller's own signal (an extension's effect landing) instead of a named failpoint.
  readonly arm: () => void;
}

export function armedBy(base: Storage): ArmedCrash {
  let armed = false;
  return { storage: guard(base, () => armed), arm: () => (armed = true) };
}

// As `fell`, but the crash point is the caller's own `arm()` call, signalled through `armed`, not a failpoint hit.
export async function fellArmed(first: Started, armed: Promise<void>): Promise<void> {
  await withTimeout(armed, "the crash to arm", 15_000);
  await first.core
    .receive({
      source: SOURCE,
      triggerId: "poke",
      threadKeys: [threadKey("fake:poke")],
      author: { id: "poke" },
      text: "",
      addressed: false,
      receivedAt: 0,
      raw: {},
    })
    .catch(() => undefined);
  const end = await withTimeout(first.running.closed, "the crashed session to end", 15_000);
  assert.equal(end.kind, "failed", "the injected crash ended the session");
  await first.stop();
}

// At the named point the hook arms the storage so every later commit rejects, then throws, so the path ends there and
// nothing after it runs, as after a kill. (A hook that froze the path would keep a Durable invocation from ever joining,
// and the failed session could not end.)
export function crashAt(name: FailpointName, hit = 1): Crash {
  const reached = deferred();
  let armed = false;
  return {
    hit: reached.promise,
    hooks: {
      async failpoint(point, count) {
        if (point !== name || count !== hit) return;
        armed = true;
        reached.resolve();
        throw new Error(`crash at ${name} (injected)`);
      },
    },
    wrap: (base) => guard(base, () => armed),
  };
}

// Waits for the crash point, makes the session fail (a write is a commit, and every commit rejects now), then stops it.
export async function fell(first: Started, crash: Crash): Promise<void> {
  await withTimeout(crash.hit, "the crash point", 15_000);
  await first.core
    .receive({
      source: SOURCE,
      triggerId: "poke",
      threadKeys: [threadKey("fake:poke")],
      author: { id: "poke" },
      text: "",
      addressed: false,
      receivedAt: 0,
      raw: {},
    })
    .catch(() => undefined);
  const end = await withTimeout(first.running.closed, "the crashed session to end", 15_000);
  assert.equal(end.kind, "failed", "the injected crash ended the session");
  await first.stop();
}

interface DeliveryCall {
  readonly ticketId: string;
  readonly input: string;
  readonly key: string;
}

// `extensions`: the Durable extension names its agentProfile asks for (default none), as a host's agent entries would.
// `thinkingLevel`: the Executor's own level in its profile (`executors.builtin.thinking` for the built-in one), which
// outranks the level the host configures for Executors.
export function profileExecutor(options: { readonly submit: boolean; readonly extensions?: readonly string[]; readonly thinkingLevel?: NonNullable<ExecutorAgentProfile["thinkingLevel"]> }) {
  const conversations: ExecutorConversation[] = [];
  const starts: Assignment[] = [];
  const deliveries: DeliveryCall[] = [];
  const order: string[] = [];
  // Whether the conversation was sealed at the moment of each `starts[i]`, read through `setSealedCheck` (a follow
  // story sets it once its pivot is open, since the check needs a live probe); default false when no check is set.
  const sealedAtStart: boolean[] = [];
  let sealedCheck: (() => Promise<boolean>) | undefined;
  const waiters: { readonly count: number; readonly resolve: () => void }[] = [];
  const deliveryWaiters: { readonly count: number; readonly resolve: () => void }[] = [];
  let failures: Error[] = [];
  const whenStarted = (count: number): Promise<void> =>
    conversations.length >= count
      ? Promise.resolve()
      : withTimeout(new Promise<void>((resolve) => waiters.push({ count, resolve })), `extension.start call ${count}`, 15_000);
  const whenDelivered = (count: number): Promise<void> =>
    deliveries.length >= count
      ? Promise.resolve()
      : withTimeout(new Promise<void>((resolve) => deliveryWaiters.push({ count, resolve })), `extension.deliver call ${count}`, 15_000);
  const extension: ExecutorExtension = {
    kind: "executor",
    name: "profile-executor",
    description: "A test executor.",
    agentProfile: () => ({ ...(options.thinkingLevel === undefined ? {} : { thinkingLevel: options.thinkingLevel }), extensions: [...(options.extensions ?? [])], prompt: "Do the work, check it, report ready.", workDir: "/tmp/pivot-core-test" }),
    async start(assignment, context) {
      const conversation = context.conversation;
      assert.ok(conversation, "an executor with an agentProfile gets a conversation");
      sealedAtStart.push(sealedCheck ? await sealedCheck() : false);
      conversations.push(conversation);
      starts.push(assignment);
      order.push(`start:${assignment.number}`);
      for (const waiter of waiters) if (conversations.length >= waiter.count) waiter.resolve();
      if (options.submit) await conversation.submit(assignment.images?.length ? [{ type: "text", text: assignment.brief }, ...assignment.images] : assignment.brief, `assign:${assignment.number}`);
    },
    async deliver(ticketId, input, context, delivery) {
      const failure = failures.shift();
      if (failure) throw failure;
      deliveries.push({ ticketId, input: inputText(input), key: delivery.key });
      order.push(`deliver:${delivery.key}`);
      for (const waiter of deliveryWaiters) if (deliveries.length >= waiter.count) waiter.resolve();
      if (options.submit) {
        assert.ok(context.conversation, "an executor with an agentProfile gets a conversation");
        await context.conversation.submit(input, `deliver:${delivery.key}`, { whenBusy: "steer" });
      }
    },
    async stop() {},
  };
  return {
    extension,
    conversations,
    starts,
    deliveries,
    order,
    sealedAtStart,
    // A follow story sets this once its pivot is open: the check `start` reads to fill `sealedAtStart`.
    setSealedCheck(check: () => Promise<boolean>) {
      sealedCheck = check;
    },
    whenStarted,
    whenDelivered,
    // The next calls to `deliver` throw these errors, in order.
    failDeliver(...errors: Error[]) {
      failures = [...errors];
    },
  };
}

// The S1a story's one brief: shared so assertRecovered can compute the exact acknowledgement text it expects.
export const BRIEF = "write hello.txt containing hi";

// Main's own path: create the Ticket, then answer in the Thread create_ticket named. Nothing is posted there by the core,
// so this reply is the first message a person sees (packages/core/src/create-ticket.ts).
export function mainThatRelays(): Scripted {
  let openedThread: string | undefined;
  return scripted((last) => {
    const created = openedIn(last);
    if (created !== undefined) {
      if (openedThread === created.thread) return say("ok");
      openedThread = created.thread;
      return call("reply", { threadKey: created.thread, text: MAIN_START });
    }
    const trigger = parseTrigger(last.text);
    if (trigger) return call("create_ticket", { triggerRef: trigger.ref, brief: BRIEF });
    const report = parseReport(last.text);
    if (report) return call("reply", { threadKey: report.thread, text: report.body });
    return say("ok");
  });
}

export function execThatReports(): Scripted {
  return scripted((last) =>
    last.role === "toolResult"
      ? say("finished")
      : call("report", { state: "ready", text: RESULT_TEXT, evidence: "cat hello.txt printed hi" }),
  );
}

export const TICKET_ID = ticketIdOf(SOURCE, "msg-1", 0);

export interface Recovered {
  readonly pivot: Started;
  readonly messenger: FakeMessenger;
  readonly telemetry: ObservedTelemetry;
  readonly storage: Storage;
  readonly conversations: ExecutorConversation[];
  readonly main: Scripted;
  readonly exec: Scripted;
  // `conversations.length` as of the moment this open started: a caller that did not track it (an older literal
  // built by hand) leaves assertRecovered's per-open start bound at its loosest, conversations.length <= 1 total.
  readonly startsBeforeCrash?: number;
  reopen(): Promise<Recovered>;
}

// The stage reads "completed" as soon as the ready result is recorded; the seal follows with the terminal commit.
export async function ticketTerminal(storage: Storage): Promise<boolean> {
  const page = await storage.scanTasks({ kind: "pivot.ticket" }, 20, undefined, ctx);
  return page.items.length > 0 && page.items.every((task) => task.state.status === "terminal");
}

export function isSettled(pivot: Started, messenger: FakeMessenger, storage: Storage, ticketId: string = TICKET_ID) {
  return async (): Promise<boolean> => {
    if (!(await ticketTerminal(storage))) return false;
    const view = await pivot.core.read({ kind: "ticket", ticketId });
    if (view?.stage !== "completed") return false;
    const opened = messenger.openedThreads[0];
    if (!opened) return false;
    const posts = messenger.posts(opened.threadKey);
    if (!posts.some((post) => post.text === RESULT_TEXT) || !posts.some((post) => post.text === MAIN_START)) return false;
    return (await pivot.probe.pendingReceipts()).length === 0;
  };
}

// The story of the S1a flow, crashed at point, then reopened over the same storage with the same fakes.
export async function crashAndReopen(point: FailpointName, hit = 1): Promise<Recovered> {
  const main = mainThatRelays();
  const exec = execThatReports();
  const { extension, conversations } = profileExecutor({ submit: true });
  const messenger = createFakeMessenger();
  const base = new MemoryStorage();
  if (
    point.startsWith("deliver.") ||
    point.startsWith("stop.") ||
    point.startsWith("retry.") ||
    point.startsWith("compaction.") ||
    point.startsWith("compact.") ||
    point.startsWith("job.") ||
    point.startsWith("loop-stop.") ||
    point === "report.after-attention-commit"
  ) {
    // The S1a story never delivers, asks, stops, retries, runs a job or loops, so no crash can happen there: it runs to its end and is
    // closed cleanly. The deliver points are crashed in follow-recovery.test.ts, the attention point in attention-recovery.test.ts,
    // the stop and retry points in stop-recovery.test.ts, the compaction points in compaction-recovery.test.ts, the requested compaction's
    // in manual-compaction-recovery.test.ts, the job point
    // in jobs.test.ts, the loop stop's points in 140-loop-stop.test.ts.
    const telemetry = observedTelemetry();
    const first = await startPivot({ main, exec, executor: extension, messenger, storage: shield(base), telemetry });
    void messenger.emit({ text: "please write hello.txt" }).catch(() => undefined);
    await telemetry.waitFor(isSettled(first, messenger, base), "the story to settle without a crash");
    await first.stop();
  } else {
    const crash = crashAt(point, hit);
    const first = await startPivot({ main, exec, executor: extension, messenger, storage: crash.wrap(base), testHooks: crash.hooks });
    void messenger.emit({ text: "please write hello.txt" }).catch(() => undefined);
    await fell(first, crash);
  }

  const open = async (platform: FakeMessenger, before: number): Promise<Recovered> => {
    const telemetry = observedTelemetry();
    const pivot = await startPivot({ main, exec, executor: extension, messenger: platform, storage: shield(base), telemetry });
    return {
      pivot,
      messenger: platform,
      telemetry,
      storage: base,
      conversations,
      main,
      exec,
      startsBeforeCrash: before,
      reopen: () => open(platform.restart(), conversations.length),
    };
  };
  return open(messenger.restart(), conversations.length);
}

// Invariants I1 to I5 and I7 after Recovery settled: one Ticket, one thread, one ack, one result, final Receipts,
// sealed; plus e2e's assertInvariants checks this story's own kills never asserted: nothing in the home channel (e2e
// "the bot posted only inside Ticket threads"), no Trigger or Report reaching one Main call twice, and extension.start
// bounded to one call per open for this open's own Assignment (e2e's per-process "extension.start ran N times").
export async function assertRecovered(recovered: Recovered): Promise<void> {
  const { pivot, messenger, main } = recovered;
  await recovered.telemetry.waitFor(isSettled(pivot, messenger, recovered.storage), "the Ticket to complete with its ack and result sent");

  assert.equal(messenger.openedThreads.length, 1, "one thread per start message (I1)");
  const thread = messenger.openedThreads[0]!.threadKey;
  assertExactPosts(recovered, thread, [MAIN_START, RESULT_TEXT]);
  assertMainNoDuplicates(main);

  const inThisOpen = recovered.conversations.length - (recovered.startsBeforeCrash ?? 0);
  assert.ok(inThisOpen <= 1, `extension.start ran ${inThisOpen} times in this open`);

  const view = await pivot.core.read({ kind: "ticket", ticketId: TICKET_ID });
  assert.equal(view?.stage, "completed");
  assert.equal(view?.assignments, 1);
  assert.equal(view?.outcome?.text, RESULT_TEXT);
  assert.deepEqual(await pivot.core.read({ kind: "open-tickets" }), []);
  for (const post of messenger.posts(thread)) {
    assert.equal((await pivot.core.read({ kind: "receipt", messageId: post.messageId! }))?.status, "sent", "Receipts end sent (I7)");
  }
  assert.deepEqual(await pivot.probe.pendingReceipts(), []);

  const calls = pivot.execFaux.state.callCount;
  const late = await pivot.probe.submitLate(TICKET_ID, "one more thing");
  assert.deepEqual(late, { status: "unanswered", reported: false, reason: "no_model" }, "a sealed Executor conversation stays sealed (I4)");
  assert.equal(pivot.execFaux.state.callCount, calls, "the sealed conversation made no model call");
}

export interface OpenSnapshot {
  // Every thread the fake platform knows (every opened Thread plus the home channel), bot text only, in order.
  readonly posts: Record<string, readonly string[]>;
  readonly reads: { readonly ticket: unknown; readonly periods: unknown; readonly openTickets: unknown; readonly pendingReceipts: unknown };
  // Cumulative, caller-named counts (Scripted.calls.length, an executor array's length): a quiet reopen must move none of them.
  readonly counters: Readonly<Record<string, number>>;
}

export async function snapshotOf(pivot: Started, messenger: FakeMessenger, ticketId: string, counters: () => Record<string, number>): Promise<OpenSnapshot> {
  const threads = [messenger.channel, ...messenger.openedThreads.map((thread) => thread.threadKey)];
  const posts: Record<string, readonly string[]> = {};
  for (const thread of threads) posts[thread] = messenger.posts(thread).map((post) => post.text);
  return {
    posts,
    reads: {
      ticket: await pivot.core.read({ kind: "ticket", ticketId }),
      periods: await pivot.probe.periods(ticketId),
      openTickets: await pivot.core.read({ kind: "open-tickets" }),
      pendingReceipts: await pivot.probe.pendingReceipts(),
    },
    counters: counters(),
  };
}

// The shape `stopAndReopen` and `assertQuietReopen` need from a story's own Recovered-like record: a follow story's
// `FollowRecovered` has more fields, but is still exactly this to these two functions.
interface Reopenable {
  readonly pivot: Started;
  readonly messenger: FakeMessenger;
}

// `recovered.reopen()` alone throws on a live open ("Task N is already terminal"): it opens the same storage without
// stopping the previous open first.
export async function stopAndReopen<T extends Reopenable & { reopen(): Promise<T> }>(recovered: T): Promise<T> {
  await recovered.pivot.stop();
  return recovered.reopen();
}

// Opt-in, not part of `assertRecovered`: after Recovery has settled, one more clean open must change no platform post,
// no core read, and move none of the caller's counters. Returns the reopened record so the caller stops it.
export async function assertQuietReopen<T extends Reopenable & { reopen(): Promise<T> }>(
  recovered: T,
  counters: () => Record<string, number>,
  ticketId: string = TICKET_ID,
): Promise<T> {
  await quiesce(recovered.pivot, recovered.messenger);
  const before = await snapshotOf(recovered.pivot, recovered.messenger, ticketId, counters);
  const reopened = await stopAndReopen(recovered);
  await quiesce(reopened.pivot, reopened.messenger);
  const after = await snapshotOf(reopened.pivot, reopened.messenger, ticketId, counters);
  assert.deepEqual(after.posts, before.posts, "a quiet reopen posted or changed a platform message");
  assert.deepEqual(after.reads, before.reads, "a quiet reopen changed a core read");
  for (const name of Object.keys(before.counters)) {
    assert.equal(after.counters[name], before.counters[name], `a quiet reopen moved counter "${name}"`);
  }
  return reopened;
}

// e2e's assertSettled: no Trigger reaches one Main call twice. Report cards are not checked here: two Assignments can
// render byte-identical cards, and any other key (such as the message timestamp) also differs for a replayed card, so it
// would never fail. A replayed Report shows up in the exact posts and relay counts instead.
export function assertMainNoDuplicates(main: Scripted): void {
  for (const [index, conversation] of main.conversations.entries()) {
    const refs = conversation.flatMap((message) => {
      const trigger = parseTrigger(message.text);
      return trigger ? [trigger.ref] : [];
    });
    assert.equal(new Set(refs).size, refs.length, `Main call ${index} saw a Trigger reached twice: ${JSON.stringify(refs)}`);
  }
}

// e2e's assertSettled: "the bot posted only inside threads".
export function homeChannelEmpty(messenger: FakeMessenger): void {
  assert.deepEqual(messenger.posts(messenger.channel).map((post) => post.text), [], "a bot message reached the home channel");
}

// Exact, order-sensitive per-thread bot texts, nothing in the home channel: mirrors e2e's assertStop/assertRetry
// ("no other bot message; thread holds ...") and assertSettled's home-channel check. Each caller keeps its own
// expected list; this is only the comparison, shared so every story reads the same failure the same way.
export function assertExactPosts(world: { readonly pivot: Started; readonly messenger: FakeMessenger }, thread: string, expected: readonly string[]): void {
  const texts = world.messenger.posts(threadKey(thread)).map((post) => post.text);
  assert.deepEqual(texts, expected, `thread ${thread} holds ${JSON.stringify(texts)}`);
  homeChannelEmpty(world.messenger);
}
