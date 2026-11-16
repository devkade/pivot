import assert from "node:assert/strict";
import { createHost } from "@earendil-works/chord/next";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import { createModels } from "@earendil-works/pi-ai/models";
import { fauxProvider } from "@earendil-works/pi-ai/providers/faux";
import { registryReader } from "@earendil-works/pi-durable";
import type { Storage } from "@earendil-works/pi-durable";
import { MemoryStorage } from "@earendil-works/pi-durable/storage/memory";
import type { Assignment, ExecutorContext, ExecutorExtension, ExecutorRun } from "@pivot/extension-api";
import { DurableExtensions, definePivotExtensionFacet, PivotExtensions } from "@pivot/extension-api/chord";
import { createFakeMessenger, type FakeMessenger } from "@pivot/extension-api/testing";
import { createPivotCore } from "../src/index.ts";
import type { FailpointName, PivotProbe, PivotTestHooks, RunningPivot } from "../src/index.ts";
import { rep, type ReportArgs } from "./attention-kit.ts";
import {
  deliverInput,
  FAULT_APOLOGY,
  FOLLOW_MARKER,
  mainForFollowUps,
  newTicket,
  periodsSettled,
  post,
  postedTexts,
  reopenUntilFaulted,
  RESULT1,
  RESULT2,
  userTexts,
} from "./follow-kit.ts";
import {
  call,
  conversationOf,
  ctx,
  deferred,
  lastOf,
  observedTelemetry,
  parseTrigger,
  quiesce,
  say,
  shownAs,
  SOURCE,
  trackStop,
  withTimeout,
  type Last,
  type ObservedTelemetry,
  type Scripted,
  type Started,
} from "./kit.ts";
import { crashAt, fell, profileExecutor, shield, TICKET_ID, type Crash } from "./recovery-kit.ts";

export { RESULT1, RESULT2 };
export const RETRY_RESULT = "fixed after the retry";
export const FAILURE_TEXT = "the build broke";

export interface Hold {
  readonly reached: Promise<void>;
  release(): void;
  check(name: FailpointName, hit: number): Promise<void>;
}

export function holdAt(name: FailpointName, hit = 1): Hold {
  const reached = deferred();
  const gate = deferred();
  return {
    reached: reached.promise,
    release: () => gate.resolve(),
    async check(point, count) {
      if (point !== name || count !== hit) return;
      reached.resolve();
      await gate.promise;
    },
  };
}

export type StopHooks = Omit<PivotTestHooks, "onOpen">;

export const hooksOf = (...holds: readonly Hold[]): StopHooks => ({
  async failpoint(name, count) {
    for (const hold of holds) await hold.check(name, count);
  },
});

export type Plan = (last: Last, index: number) => AssistantMessage;

export const readyPlan: Plan = (last) =>
  last.role === "toolResult"
    ? say("finished")
    : last.text.includes(FOLLOW_MARKER)
      ? call("report", { state: "ready", text: RESULT2, evidence: "checked the follow-up" })
      : call("report", { state: "ready", text: RESULT1, evidence: "checked the first brief" });

export function reportsPlan(...drafts: readonly (ReportArgs | AssistantMessage)[]): Plan {
  let next = 0;
  return (last) => {
    if (last.role === "toolResult") return say("finished");
    const draft = drafts[Math.min(next++, drafts.length - 1)]!;
    return "role" in draft ? draft : rep(draft);
  };
}

export function failThenReady(): Plan {
  let failed = false;
  return (last) => {
    if (last.role === "toolResult") return say("finished");
    if (!failed) {
      failed = true;
      return rep({ state: "failed", text: FAILURE_TEXT });
    }
    return rep({ state: "ready", text: RETRY_RESULT, evidence: "checked after the retry" });
  };
}

export interface GatedExec extends Scripted {
  readonly requests: string[][];
  whenReturned(count: number): Promise<void>;
}

export interface GatedOptions {
  readonly gates?: Readonly<Record<number, Promise<void>>>;
  readonly from?: { readonly index: number; readonly until: Promise<void> };
  readonly plan?: Plan;
}

const untilAborted = (gate: Promise<void>, signal: AbortSignal | undefined): Promise<void> =>
  signal === undefined
    ? gate
    : Promise.race([
        gate,
        new Promise<void>((resolve) => {
          if (signal.aborted) resolve();
          else signal.addEventListener("abort", () => resolve(), { once: true });
        }),
      ]);

// A gate must not outlive an abort: Conversation.abort waits for the conversation to be idle, so a gate that ignored the
// signal would make a stop wait for the test to release it.
export function gatedExec(options: GatedOptions = {}): GatedExec {
  const calls: Last[] = [];
  const conversations: Last[][] = [];
  const requests: string[][] = [];
  const callWaiters: { count: number; resolve: () => void }[] = [];
  const returnWaiters: { count: number; resolve: () => void }[] = [];
  let returned = 0;
  const plan = options.plan ?? readyPlan;
  return {
    calls,
    conversations,
    requests,
    factory: async (context, streamOptions) => {
      const last = lastOf(context.messages);
      const index = calls.length;
      calls.push(last);
      conversations.push(conversationOf(context.messages));
      requests.push(userTexts(context.messages));
      for (const waiter of callWaiters) if (calls.length >= waiter.count) waiter.resolve();
      const gate = options.gates?.[index] ?? (options.from && index >= options.from.index ? options.from.until : undefined);
      if (gate) await untilAborted(gate, streamOptions?.signal);
      returned += 1;
      for (const waiter of returnWaiters) if (returned >= waiter.count) waiter.resolve();
      return plan(last, index);
    },
    whenCalls(count) {
      if (calls.length >= count) return Promise.resolve();
      return withTimeout(new Promise<void>((resolve) => callWaiters.push({ count, resolve })), `${count} Executor model call(s)`, 15_000);
    },
    whenReturned(count) {
      if (returned >= count) return Promise.resolve();
      return withTimeout(new Promise<void>((resolve) => returnWaiters.push({ count, resolve })), `${count} Executor answer(s)`, 15_000);
    },
  };
}

export const modelCalls = (exec: Scripted): number => exec.calls.length;

export interface StopExecutor extends ReturnType<typeof profileExecutor> {
  readonly stops: string[];
  // Every run the core handed back from a submission, in order; `outcome` settles when that run ends.
  readonly runs: ExecutorRun[];
  readonly submissions: string[];
  whenAssignment(predicate: (assignment: Assignment) => boolean): Promise<Assignment>;
  failStart(...errors: Error[]): void;
}

export function stopExecutor(): StopExecutor {
  const base = profileExecutor({ submit: true });
  const stops: string[] = [];
  const runs: ExecutorRun[] = [];
  const submissions: string[] = [];
  const waiters: { predicate: (assignment: Assignment) => boolean; resolve: (assignment: Assignment) => void }[] = [];
  let failures: Error[] = [];
  const tracked = (context: ExecutorContext): ExecutorContext => {
    const conversation = context.conversation;
    if (!conversation) return context;
    return {
      ...context,
      conversation: {
        async submit(input, key, options) {
          submissions.push(key);
          const run = await conversation.submit(input, key, options);
          runs.push(run);
          return run;
        },
      },
    };
  };
  const extension: ExecutorExtension = {
    ...base.extension,
    async start(assignment, context) {
      const failure = failures.shift();
      if (failure) throw failure;
      for (const waiter of waiters) if (waiter.predicate(assignment)) waiter.resolve(assignment);
      await base.extension.start(assignment, tracked(context));
    },
    async deliver(ticketId, input, context, delivery) {
      await base.extension.deliver(ticketId, input, tracked(context), delivery);
    },
    async stop(ticketId, context) {
      stops.push(ticketId);
      base.order.push("stop");
      await base.extension.stop(ticketId, context);
    },
  };
  return {
    ...base,
    extension,
    stops,
    runs,
    submissions,
    whenAssignment(predicate) {
      const known = base.starts.find(predicate);
      if (known) return Promise.resolve(known);
      return withTimeout(new Promise<Assignment>((resolve) => waiters.push({ predicate, resolve })), "a matching Assignment", 15_000);
    },
    failStart(...errors) {
      failures = [...errors];
    },
  };
}

export interface StopStart {
  readonly main: Scripted;
  readonly exec: Scripted;
  readonly executor: ExecutorExtension;
  readonly messenger?: FakeMessenger;
  readonly storage?: Storage;
  readonly telemetry?: ObservedTelemetry;
  readonly testHooks?: StopHooks;
  readonly restartLimit?: number;
  readonly resumeWaitMs?: number;
  readonly stopWaitMs?: number;
  readonly onReport?: (report: { readonly kind: string; readonly error: unknown }) => void;
}

const repeat = <T>(item: T, count = 200): T[] => Array.from({ length: count }, () => item);

// kit.ts's startPivot cannot pass `stopWaitMs` and kit.ts is not this lane's to change: this is the same wiring plus it.
export async function startStopPivot(config: StopStart): Promise<Started> {
  const messenger = config.messenger ?? createFakeMessenger();
  const models = createModels();
  const mainFaux = fauxProvider({ provider: "faux-main", api: "faux-main", models: [{ id: "main-1" }] });
  const execFaux = fauxProvider({ provider: "faux-exec", api: "faux-exec", models: [{ id: "exec-1" }] });
  models.setProvider(mainFaux.provider);
  models.setProvider(execFaux.provider);
  mainFaux.setResponses(repeat(config.main.factory));
  execFaux.setResponses(repeat(config.exec.factory));

  const probes: PivotProbe[] = [];
  const core = createPivotCore({
    models,
    mainModel: { provider: "faux-main", modelId: "main-1" },
    executorModel: { provider: "faux-exec", modelId: "exec-1" },
    executors: { test: { extension: config.executor.name } },
    defaultExecutor: "test",
    messengers: [messenger.name],
    ...(config.telemetry ? { telemetry: config.telemetry } : {}),
    ...(config.restartLimit === undefined ? {} : { restartLimit: config.restartLimit }),
    outboxSweepMs: 0,
    ...(config.resumeWaitMs === undefined ? {} : { resumeWaitMs: config.resumeWaitMs }),
    ...(config.stopWaitMs === undefined ? {} : { stopWaitMs: config.stopWaitMs }),
    ...(config.onReport ? { onReport: config.onReport as never } : {}),
    testHooks: { ...config.testHooks, onOpen: (probe) => void probes.push(probe) },
  });
  const hostErrors: unknown[] = [];
  const host = createHost({ onError: (error) => void hostErrors.push(error) });
  const report = await host.load(
    [
      { name: "@pivot/core", facet: core.facet },
      { name: "@pivot/test-messenger", facet: definePivotExtensionFacet(messenger as never, { entryId: (messenger as { name: string }).name }) },
      { name: "@pivot/test-executor", facet: definePivotExtensionFacet(config.executor, { entryId: config.executor.name }) },
    ],
    ctx,
  );
  if (report.failed.length > 0) throw new Error(`facets failed to load: ${JSON.stringify(report.failed)}`);
  await host.registry(PivotExtensions, ctx);
  const registry = registryReader(await host.registry(DurableExtensions, ctx), ctx);
  const storage = config.storage ?? new MemoryStorage();
  const running: RunningPivot = await core.open({ storage, registry });
  return {
    messenger,
    get probe(): PivotProbe {
      return probes[0]!;
    },
    running,
    core: running.core,
    mainFaux,
    execFaux,
    storage,
    hostErrors,
    stop: trackStop(async () => {
      await running.close();
      await host.close(ctx);
    }),
  } as unknown as Started;
}

export interface StopWorld {
  readonly pivot: Started;
  readonly main: Scripted;
  readonly exec: GatedExec;
  readonly executor: StopExecutor;
  readonly telemetry: ObservedTelemetry;
}

export interface WorldOptions extends GatedOptions {
  readonly holds?: readonly Hold[];
  readonly stopWaitMs?: number;
  readonly resumeWaitMs?: number;
  readonly restartLimit?: number;
  readonly onReport?: StopStart["onReport"];
}

export async function withStop(options: WorldOptions, body: (world: StopWorld) => Promise<void>): Promise<void> {
  const main = mainForFollowUps();
  const exec = gatedExec(options);
  const executor = stopExecutor();
  const telemetry = observedTelemetry();
  const pivot = await startStopPivot({
    main,
    exec,
    executor: executor.extension,
    telemetry,
    ...(options.holds ? { testHooks: hooksOf(...options.holds) } : {}),
    ...(options.stopWaitMs === undefined ? {} : { stopWaitMs: options.stopWaitMs }),
    ...(options.resumeWaitMs === undefined ? {} : { resumeWaitMs: options.resumeWaitMs }),
    ...(options.restartLimit === undefined ? {} : { restartLimit: options.restartLimit }),
    ...(options.onReport ? { onReport: options.onReport } : {}),
  });
  try {
    await body({ pivot, main, exec, executor, telemetry });
  } finally {
    await pivot.stop();
  }
}

export const lastPeriod = async (pivot: Started, ticketId: string) => (await pivot.probe.periods(ticketId)).at(-1);

export function periodIs(world: Pick<StopWorld, "pivot" | "telemetry">, ticketId: string, status: "open" | "completed" | "stopped" | "faulted" | "dropped") {
  return world.telemetry.waitFor(async () => (await lastPeriod(world.pivot, ticketId))?.status === status, `the newest period of ${ticketId} to be ${status}`);
}

export function latestReportIs(world: Pick<StopWorld, "pivot" | "telemetry">, ticketId: string, state: string) {
  return world.telemetry.waitFor(
    async () => (await world.pivot.core.read({ kind: "ticket", ticketId }))?.latestReport?.state === state,
    `the latest Report of ${ticketId} to be ${state}`,
  );
}

export async function conversationCount(storage: Storage): Promise<number> {
  const page = await storage.scanConversations({}, 100, undefined, ctx);
  return page.items.length;
}

export async function openTicket(world: Pick<StopWorld, "pivot" | "executor" | "telemetry">, sends = 1) {
  const opened = await newTicket(world.pivot, () => world.executor.whenStarted(1));
  await world.telemetry.waitEnded("pivot.outbox.send", sends);
  return opened;
}

export async function createOnly(pivot: Started, text = "start work") {
  const trigger = await pivot.messenger.emit({ text, addressed: false });
  const { ticketId, startThread } = await pivot.core.createTicket({ source: SOURCE, triggerId: trigger.triggerId, brief: "work" });
  return { ticketId, startThread, trigger };
}

export async function resume(pivot: Started, ticketId: string, startThread: string, text = "one more thing") {
  const trigger = await post(pivot, startThread, text);
  const delivered = await pivot.core.deliver(deliverInput(ticketId, trigger));
  if (delivered.result !== "resumed") throw new Error(`expected a Resume, got ${delivered.result}`);
  return trigger;
}

// The Ticket completes (period 1 sealed, its result posted), then a follow-up resumes it; returns once the Resume
// Assignment's first model call (index `at`) is waiting at the world's gate.
export async function resumedTicket(world: StopWorld, at = 2) {
  const { ticketId, startThread } = await openTicket(world);
  await world.telemetry.waitFor(periodsSettled(world.pivot, ticketId, 1), "the first period to end and seal");
  await world.telemetry.waitEnded("pivot.outbox.send", 2);
  const trigger = await resume(world.pivot, ticketId, startThread);
  await world.exec.whenCalls(at + 1);
  return { ticketId, startThread, trigger };
}

export type CrashVariant = "open" | "resume" | "failed" | "faulted";

export interface Crashed {
  readonly storage: Storage;
  readonly main: Scripted;
  readonly exec: GatedExec;
  readonly executor: StopExecutor;
  readonly ticketId: string;
  readonly startThread: string;
  readonly callsBeforeCrash: number;
  readonly startsBeforeCrash: number;
  readonly stopsBeforeCrash: number;
  readonly deliveriesBeforeCrash: number;
  release(): void;
  reopen(crash?: Crash): Promise<StopRecovered>;
}

export interface StopRecovered extends Crashed {
  readonly pivot: Started;
  readonly messenger: FakeMessenger;
  readonly telemetry: ObservedTelemetry;
}

export interface CrashPlay {
  readonly point: FailpointName;
  readonly hit: number;
  readonly variant: CrashVariant;
  readonly verb: "stop" | "retry";
}

export const FAULT_LIMIT = 2;

export interface FaultedTicket {
  readonly main: Scripted;
  readonly exec: GatedExec;
  readonly executor: StopExecutor;
  readonly base: Storage;
  readonly ticketId: string;
  readonly startThread: string;
  open(crash?: Crash): Promise<{ readonly pivot: Started; readonly telemetry: ObservedTelemetry; readonly messenger: FakeMessenger }>;
}

// A Ticket whose only period faulted: the process was killed at settle.before-seal until the restart limit. With
// `retried`, its Executor first reported failed and the Ticket was retried once inside the period, so the counter holds 2.
// `hold` holds the model call of the next retried run.
export async function faultedTicket(options: { readonly retried?: boolean; readonly hold?: Promise<void> } = {}): Promise<FaultedTicket> {
  const main = mainForFollowUps();
  const nextRun = options.retried ? 4 : 2;
  const exec = gatedExec({
    plan: options.retried ? failThenReady() : readyPlan,
    ...(options.hold ? { from: { index: nextRun, until: options.hold } } : {}),
  });
  const executor = stopExecutor();
  const base = new MemoryStorage();
  let messenger = createFakeMessenger();
  const crash = crashAt("settle.before-seal");
  const telemetry = observedTelemetry();
  const first = await startStopPivot({
    main,
    exec,
    executor: executor.extension,
    messenger,
    storage: crash.wrap(base),
    testHooks: crash.hooks,
    restartLimit: FAULT_LIMIT,
    telemetry,
  });
  const ticketId = TICKET_ID;
  void messenger.emit({ text: "NEW: write hello.txt" }).catch(() => undefined);
  if (options.retried) {
    await telemetry.waitFor(async () => (await first.core.read({ kind: "ticket", ticketId }))?.latestReport?.state === "failed", "the failed Report");
    await first.core.retry({ ticketId });
  }
  await fell(first, crash);
  messenger = await reopenUntilFaulted({ main, exec, executor, base, messenger, restartLimit: FAULT_LIMIT, kills: 1, faults: 1 });
  const startThread = messenger.openedThreads[0]!.threadKey;
  return {
    main,
    exec,
    executor,
    base,
    ticketId,
    startThread,
    async open(next) {
      messenger = messenger.restart();
      const reopened = observedTelemetry();
      const pivot = await startStopPivot({
        main,
        exec,
        executor: executor.extension,
        messenger,
        storage: next ? next.wrap(base) : shield(base),
        ...(next ? { testHooks: next.hooks } : {}),
        restartLimit: FAULT_LIMIT,
        telemetry: reopened,
      });
      return { pivot, telemetry: reopened, messenger };
    },
  };
}

// Plays a Ticket into `variant`, calls `verb` with the process dying at `point`, and returns the crashed world; `reopen`
// opens it again over the same storage and fakes:
//   open     the first run is held at a model call (every model call is, until release())
//   resume   the Ticket completed, a follow-up resumed it, and the Resume run is held at a model call
//   failed   the Executor reported failed; the retried run is held until release()
//   faulted  the only period faulted by restart limit; a retried run goes through
export async function playCrash(play: CrashPlay): Promise<Crashed> {
  const hold = deferred();
  const crash = crashAt(play.point, play.hit);
  let main: Scripted;
  let exec: GatedExec;
  let executor: StopExecutor;
  let base: Storage;
  let ticketId: string;
  let startThread: string;
  let first: Started;
  let platform: FakeMessenger;

  if (play.variant === "faulted") {
    const story = await faultedTicket();
    ({ main, exec, executor, base, ticketId, startThread } = story);
    const opened = await story.open(crash);
    first = opened.pivot;
    platform = opened.messenger;
  } else {
    main = mainForFollowUps();
    exec = gatedExec(
      play.variant === "open"
        ? { from: { index: 0, until: hold.promise } }
        : play.variant === "resume"
          ? { from: { index: 2, until: hold.promise } }
          : { plan: failThenReady(), from: { index: 2, until: hold.promise } },
    );
    executor = stopExecutor();
    base = new MemoryStorage();
    platform = createFakeMessenger();
    const telemetry = observedTelemetry();
    first = await startStopPivot({ main, exec, executor: executor.extension, messenger: platform, storage: crash.wrap(base), testHooks: crash.hooks, telemetry });
    const world: StopWorld = { pivot: first, main, exec, executor, telemetry };
    if (play.variant === "resume") ({ ticketId, startThread } = await resumedTicket(world));
    else {
      ({ ticketId, startThread } = await openTicket(world));
      if (play.variant === "open") await exec.whenCalls(1);
      else await latestReportIs(world, ticketId, "failed");
    }
  }
  void (play.verb === "stop" ? first.core.stop({ ticketId }) : first.core.retry({ ticketId })).catch(() => undefined);
  await fell(first, crash);

  const crashed = {
    storage: base,
    main,
    exec,
    executor,
    ticketId,
    startThread,
    callsBeforeCrash: exec.calls.length,
    startsBeforeCrash: executor.starts.length,
    stopsBeforeCrash: executor.stops.length,
    deliveriesBeforeCrash: executor.deliveries.length,
    release: () => hold.resolve(),
  };
  let next = platform;
  const reopen = async (again?: Crash): Promise<StopRecovered> => {
    next = next.restart();
    const telemetry = observedTelemetry();
    const pivot = await startStopPivot({
      main,
      exec,
      executor: executor.extension,
      messenger: next,
      storage: again ? again.wrap(base) : shield(base),
      ...(again ? { testHooks: again.hooks } : {}),
      ...(play.variant === "faulted" ? { restartLimit: FAULT_LIMIT } : {}),
      telemetry,
    });
    return { ...crashed, reopen, pivot, messenger: next, telemetry };
  };
  return { ...crashed, reopen };
}

// The ack a Ticket gets at creation, posted by the core itself, not by Main: `messages.ts`'s `ackText(displayId, title)`
// with `title` the brief's first line. `openTicket` and `resumedTicket` create with the fixed brief "work";
// `faultedTicket` creates through Main's create_ticket tool with the Trigger's own text as the brief.
export const ackFor = (ticketId: string, title = "work"): string => `On it: ${title} (ticket ${shownAs(ticketId, title)})`;

// e2e's assertSettled: "the bot posted only inside threads".
export function homeChannelEmpty(messenger: FakeMessenger): void {
  assert.deepEqual(messenger.posts(messenger.channel), [], "a bot message reached the home channel");
}

// Exact per-thread bot texts, nothing in the home channel: mirrors e2e's assertStop/assertRetry ("no other bot
// message; thread holds ...") and assertSettled's home-channel check.
//
// A resumed period's follow-up (`resume()` calls `core.deliver` directly) also reaches Main's ordinary relay, whose
// plain-text turn (matching no FOLLOW:/LINK:/ASK/NEW:/QUICK: prefix) is the "ok" every Trigger card's own rule auto-
// posts once Main ends its turn with text, not a tool call. Whether that background call finishes before a kill
// point this early races the crash itself, so it is not part of the stop story this checks: at most one stray "ok"
// is tolerated when `expected` does not already ask for one, and every other text still has to match exactly.
export function assertExactPosts(world: { readonly pivot: Started; readonly messenger: FakeMessenger }, thread: string, expected: readonly string[]): void {
  const texts = postedTexts(world.pivot, thread);
  const withoutStray = expected.includes("ok") ? texts : texts.filter((text) => text !== "ok");
  assert.ok(texts.length - withoutStray.length <= 1, `more than one stray "ok"; thread holds ${JSON.stringify(texts)}`);
  assert.deepEqual(withoutStray, expected, `thread ${thread} holds ${JSON.stringify(texts)}`);
  homeChannelEmpty(world.messenger);
}

// e2e's `follow.periods[ticketId]?.map((p) => [p.reason, p.hasPrev, p.status])`: the full period shape, not only the
// newest period's status.
export async function assertPeriods(world: { readonly pivot: Started }, ticketId: string, expected: readonly (readonly [string, boolean, string])[]): Promise<void> {
  const periods = await world.pivot.probe.periods(ticketId);
  assert.deepEqual(
    periods.map((period) => [period.reason, period.hasPrev, period.status]),
    expected,
    "periods of the Ticket",
  );
}

// e2e's assertSettled: "a Trigger reached Main twice in one conversation" (`new Set(e.triggers).size === e.triggers.length`
// over `main.call` events). `Scripted.conversations` (Phase 0) now records every message of every call, so a
// duplicate mid-conversation is visible, where `Scripted.calls`'s last-message-only view would miss it (review
// finding 3). A Report card is not checked the same way: its relayed text carries no reportSeq, so two genuinely
// different Reports (the original Assignment's and a retry's) can render identical text through a canned faux
// script and a text-only dedupe would call that a false duplicate; e2e does not check Report cards for this reason.
export function assertMainNoDuplicateCards(main: Scripted): void {
  for (const [index, conversation] of main.conversations.entries()) {
    const refs = conversation.flatMap((message) => {
      const trigger = parseTrigger(message.text);
      return trigger ? [trigger.ref] : [];
    });
    assert.equal(new Set(refs).size, refs.length, `Main call ${index} saw a Trigger reached twice: ${JSON.stringify(refs)}`);
  }
}

// Cumulative, caller-named counts a quiet reopen must move by zero (review finding 2: per-open faux call counts
// restart at 0, so only cumulative sources, including extension starts and stops, are comparable across opens).
export function stopCounters(recovered: Pick<StopRecovered, "main" | "exec" | "executor">): Record<string, number> {
  return {
    mainCalls: recovered.main.calls.length,
    execCalls: recovered.exec.calls.length,
    starts: recovered.executor.starts.length,
    stops: recovered.executor.stops.length,
    deliveries: recovered.executor.deliveries.length,
  };
}

interface StopSnapshot {
  readonly posts: Record<string, readonly string[]>;
  readonly reads: unknown;
  readonly counters: Record<string, number>;
}

async function snapshotOfStop(recovered: StopRecovered): Promise<StopSnapshot> {
  const threads = [recovered.messenger.channel, ...recovered.messenger.openedThreads.map((thread) => thread.threadKey)];
  const posts: Record<string, readonly string[]> = {};
  for (const thread of threads) posts[thread] = postedTexts(recovered.pivot, thread);
  return {
    posts,
    reads: {
      ticket: await recovered.pivot.core.read({ kind: "ticket", ticketId: recovered.ticketId }),
      periods: await recovered.pivot.probe.periods(recovered.ticketId),
      openTickets: await recovered.pivot.core.read({ kind: "open-tickets" }),
      pendingReceipts: await recovered.pivot.probe.pendingReceipts(),
    },
    counters: stopCounters(recovered),
  };
}

// Opt-in after a QX story settled: one more clean open must change no platform post, no core read, and move none of
// the cumulative counters, extension starts and stops included. Local to this kit: recovery-kit.ts's
// `assertQuietReopen` takes a `Recovered`, a different shape than `StopRecovered`, and that shared file is off limits
// here; move the two into one helper later if a third kit needs the same shape.
export async function assertQuietStopReopen(recovered: StopRecovered): Promise<StopRecovered> {
  await quiesce(recovered.pivot, recovered.messenger);
  const before = await snapshotOfStop(recovered);
  await recovered.pivot.stop();
  const reopened = await recovered.reopen();
  await quiesce(reopened.pivot, reopened.messenger);
  const after = await snapshotOfStop(reopened);
  assert.deepEqual(after.posts, before.posts, "a quiet reopen posted or changed a platform message");
  assert.deepEqual(after.reads, before.reads, "a quiet reopen changed a core read");
  for (const name of Object.keys(before.counters)) {
    assert.equal(after.counters[name], before.counters[name], `a quiet reopen moved counter "${name}"`);
  }
  return reopened;
}
