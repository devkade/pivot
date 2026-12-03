import assert from "node:assert/strict";
import type { Message } from "@earendil-works/pi-ai";
import { fauxAssistantMessage } from "@earendil-works/pi-ai/providers/faux";
import type { Storage } from "@earendil-works/pi-durable";
import { MemoryStorage } from "@earendil-works/pi-durable/storage/memory";
import type { Assignment, ExecutorContext, ExecutorConversation, ExecutorExtension, ThreadKey } from "@pivot/extension-api";
import { createFakeMessenger, type FakeMessenger } from "@pivot/extension-api/testing";
import type { FailpointName, PivotTestHooks } from "../src/index.ts";
import { ticketIdOf } from "../src/ids.ts";
import {
  call,
  conversationOf,
  ctx,
  deferred,
  observedTelemetry,
  parseReport,
  openedIn,
  parseTrigger,
  say,
  scripted,
  SOURCE,
  startPivot,
  withTimeout,
  type Last,
  type ObservedTelemetry,
  type Scripted,
  type Started,
} from "./kit.ts";
import { fell, shield, type Crash } from "./recovery-kit.ts";
import { ticketIdFrom } from "../src/slug.ts";

export const TEST_OPTIONS = { timeout: 90_000 };

export const askOf = (relayText: string): string => relayText.slice(relayText.indexOf("\n\n") + 2);

export interface MainOptions {
  // A Trigger whose person's text contains "hold" waits for this before Main answers it.
  readonly hold?: { readonly promise: Promise<void> };
}

// A Trigger "quick ..." or "hold ..." gets a direct reply; any other text becomes a ticket whose brief is that text.
// What Main says in each new Ticket's thread: the core posts nothing there at creation (create-ticket.ts).
export const MAIN_START = "started on it";

export function mainForAsks(options: MainOptions = {}): Scripted {
  const answered = new Set<string>();
  return scripted(async (last) => {
    const opened = openedIn(last);
    if (opened !== undefined) {
      if (answered.has(opened.thread)) return say("");
      answered.add(opened.thread);
      return call("reply", { threadKey: opened.thread, text: MAIN_START });
    }
    if (last.role === "toolResult") return say("");
    const trigger = parseTrigger(last.text);
    if (trigger) {
      const ask = askOf(last.text);
      if (ask.includes("hold")) await options.hold?.promise;
      if (ask.includes("quick") || ask.includes("hold")) return call("reply", { threadKey: trigger.thread, text: `quick:${ask}` });
      return call("create_ticket", { triggerRef: trigger.ref, brief: ask });
    }
    const report = parseReport(last.text);
    if (report) return call("reply", { threadKey: report.thread, text: report.body });
    const fault = /^\[fault ticket (\S+)\] reply in thread (\S+)/.exec(last.text);
    if (fault) return call("reply", { threadKey: fault[2]!, text: `FAULT:${ticketIdFrom(fault[1]!)}` });
    // A turn that only opened a Ticket ends silent: core never posts the closing text, and these scenarios count
    // the replies they script.
    return say("");
  });
}

const textOf = (message: Message): string => {
  const content = message.content as string | { type: string; text?: string }[];
  return typeof content === "string" ? content : content.flatMap((part) => (part.type === "text" ? [part.text ?? ""] : [])).join("");
};

export const resultOf = (name: string): string => `RESULT:${name}`;

export interface ExecByBrief extends Scripted {
  release(name: string): void;
  releaseAll(): void;
  whenAllFirstCalls(names: readonly string[]): Promise<void>;
  callsOf(name: string): number;
}

// One shared faux provider serves every Executor conversation, so the reply is routed on the conversation's brief
// ("do <name>"). Per name, the first model call waits for release(name), then reports ready with RESULT:<name>.
export function execByBrief(names: readonly string[]): ExecByBrief {
  const entries = new Map(names.map((name) => [name, { calls: 0, gate: deferred(), waiters: [] as (() => void)[] }]));
  const calls: Last[] = [];
  const conversations: Last[][] = [];
  const waiters: { count: number; resolve: () => void }[] = [];
  const entryOf = (name: string) => {
    const entry = entries.get(name);
    if (!entry) throw new Error(`execByBrief: no plan for "${name}"`);
    return entry;
  };
  return {
    calls,
    conversations,
    factory: async (context, streamOptions) => {
      const messages = context.messages;
      const brief = messages.find((message) => message.role === "user");
      const name = /do (\S+)/.exec(brief ? textOf(brief) : "")?.[1] ?? "";
      const entry = entryOf(name);
      const last = messages.findLast((message) => (message.role as string) !== "system");
      calls.push({ role: last?.role ?? "none", text: last ? textOf(last) : "" });
      conversations.push(conversationOf(messages));
      entry.calls += 1;
      for (const waiter of entry.waiters.splice(0)) waiter();
      for (const waiter of waiters) if (calls.length >= waiter.count) waiter.resolve();
      if (last?.role === "toolResult") return say("finished");
      const signal = streamOptions?.signal;
      const aborted = new Promise<"aborted">((resolve) => {
        if (signal?.aborted) resolve("aborted");
        else signal?.addEventListener("abort", () => resolve("aborted"), { once: true });
      });
      if ((await Promise.race([entry.gate.promise.then(() => "released" as const), aborted])) === "aborted") {
        return fauxAssistantMessage("", { stopReason: "aborted" });
      }
      return call("report", { state: "ready", text: resultOf(name), evidence: `checked ${name}` });
    },
    whenCalls(count) {
      if (calls.length >= count) return Promise.resolve();
      return new Promise((resolve) => waiters.push({ count, resolve }));
    },
    release: (name) => entryOf(name).gate.resolve(),
    releaseAll: () => {
      for (const entry of entries.values()) entry.gate.resolve();
    },
    whenAllFirstCalls: (wanted) =>
      withTimeout(
        Promise.all(
          wanted.map((name) => {
            const entry = entryOf(name);
            return entry.calls > 0 ? Promise.resolve() : new Promise<void>((resolve) => entry.waiters.push(resolve));
          }),
        ).then(() => undefined),
        `the first model call of ${wanted.join(", ")}`,
        15_000,
      ),
    callsOf: (name) => entryOf(name).calls,
  };
}

export interface StartRecord {
  readonly ticketId: string;
  readonly brief: string;
  readonly conversation: ExecutorConversation;
}

export interface ProfileExecutorOptions {
  // Runs after the start was recorded. Returning "handled" skips the usual submit of the brief.
  readonly onStart?: (assignment: Assignment, context: ExecutorContext) => Promise<"handled" | void>;
}

// Like recovery-kit's profileExecutor, but every Ticket gets its own work directory and starts are recorded per Ticket.
export function profileExecutorPerTicket(options: ProfileExecutorOptions = {}) {
  const starts: StartRecord[] = [];
  const workDirs = new Map<string, string>();
  const failing: { match: (brief: string) => boolean; remaining: number }[] = [];
  const waiters: { count: number; resolve: () => void }[] = [];
  const extension: ExecutorExtension = {
    kind: "executor",
    name: "profile-executor",
    description: "A test executor.",
    agentProfile: (assignment) => {
      const workDir = `/tmp/pivot-core-test/${assignment.ticketId}`;
      workDirs.set(assignment.ticketId, workDir);
      return { extensions: [], prompt: "Do the work, check it, report ready.", workDir };
    },
    async start(assignment, context) {
      const conversation = context.conversation;
      assert.ok(conversation, "an executor with an agentProfile gets a conversation");
      starts.push({ ticketId: assignment.ticketId, brief: assignment.brief, conversation });
      for (const waiter of waiters) if (starts.length >= waiter.count) waiter.resolve();
      const rule = failing.find((item) => item.remaining > 0 && item.match(assignment.brief));
      if (rule) {
        rule.remaining -= 1;
        throw new Error(`start failed for ${assignment.brief}`);
      }
      if ((await options.onStart?.(assignment, context)) === "handled") return;
      await conversation.submit(assignment.brief, "assign:1");
    },
    async deliver() {},
    async stop() {},
  };
  return {
    extension,
    starts,
    workDirs,
    startsOf: (ticketId: string) => starts.filter((start) => start.ticketId === ticketId),
    failStart(match: (brief: string) => boolean, times = 1): void {
      failing.push({ match, remaining: times });
    },
    whenStarted: (count: number): Promise<void> =>
      starts.length >= count
        ? Promise.resolve()
        : withTimeout(new Promise<void>((resolve) => waiters.push({ count, resolve })), `extension.start call ${count}`, 15_000),
  };
}

export type PerTicketExecutor = ReturnType<typeof profileExecutorPerTicket>;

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

// The first `count - 1` hits of the point wait on a barrier; the `count`-th arms the storage, releases the barrier and
// throws, and every waiting hit throws too, so all `count` paths end in memory at once, as in a kill (the point is
// counted across Tickets, not per Ticket).
export function barrierCrash(name: FailpointName, count: number): Crash {
  const reached = deferred();
  const barrier = deferred();
  let armed = false;
  let seen = 0;
  return {
    hit: reached.promise,
    hooks: {
      async failpoint(point) {
        if (point !== name) return;
        seen += 1;
        if (seen < count) await barrier.promise;
        else {
          armed = true;
          barrier.resolve();
          reached.resolve();
        }
        throw new Error(`crash at ${name} (injected)`);
      },
    },
    wrap: (base) => guard(base, () => armed),
  };
}

export interface TicketStatus {
  readonly status: string;
  readonly outcome: string | undefined;
  readonly latch: { readonly status: string; readonly outcome: string | undefined } | undefined;
}

const outcomeOf = (state: { readonly status: string }): string | undefined =>
  "outcome" in state ? (state as unknown as { outcome: { status: string } }).outcome.status : undefined;

// Ticket tasks and their latches straight from the storage, so the effect of an abort is visible without a probe.
export async function statuses(storage: Storage): Promise<Map<string, TicketStatus>> {
  const tickets = await storage.scanTasks({ kind: "pivot.ticket" }, 100, undefined, ctx);
  const latches = await storage.scanTasks({ kind: "pivot.latch" }, 100, undefined, ctx);
  const result = new Map<string, TicketStatus>();
  for (const task of tickets.items) {
    const latch = latches.items.find((item) => item.owner === task.id);
    result.set((task.input as unknown as { ticketId: string }).ticketId, {
      status: task.state.status,
      outcome: outcomeOf(task.state),
      latch: latch ? { status: latch.state.status, outcome: outcomeOf(latch.state) } : undefined,
    });
  }
  return result;
}

export async function threadOf(core: Started["core"], ticketId: string): Promise<ThreadKey> {
  const view = await core.read({ kind: "ticket", ticketId });
  assert.ok(view, `Ticket ${ticketId} exists`);
  return view.startThread;
}

export interface Ask {
  readonly name: string;
  readonly triggerId: string;
  readonly ticketId: string;
}

export async function emitAsk(messenger: FakeMessenger, name: string): Promise<Ask> {
  const trigger = await messenger.emit({ text: `do ${name}` });
  return { name, triggerId: trigger.triggerId, ticketId: ticketIdOf(SOURCE, trigger.triggerId, 0) };
}

export function until(telemetry: ObservedTelemetry, what: string, predicate: () => boolean | Promise<boolean>): Promise<void> {
  return telemetry.waitFor(async () => predicate(), what);
}

export async function awaitCreated(pivot: Started, telemetry: ObservedTelemetry, ask: Ask): Promise<ThreadKey> {
  await until(telemetry, `Ticket ${ask.name} to exist`, async () => (await pivot.core.read({ kind: "ticket", ticketId: ask.ticketId })) !== undefined);
  return threadOf(pivot.core, ask.ticketId);
}

export async function askFor(pivot: Started, telemetry: ObservedTelemetry, name: string): Promise<Ask & { readonly thread: ThreadKey }> {
  const ask = await emitAsk(pivot.messenger, name);
  return { ...ask, thread: await awaitCreated(pivot, telemetry, ask) };
}

export const textsIn = (messenger: FakeMessenger, thread: ThreadKey): string[] => messenger.posts(thread).map((post) => post.text);

// Every Ask is Completed and sealed, its result posted, and no Receipt is pending.
export function settled(pivot: Started, telemetry: ObservedTelemetry, asks: readonly Ask[]): Promise<void> {
  return until(telemetry, `${asks.map((ask) => ask.name).join(", ")} to complete with ack and result sent`, async () => {
    const states = await statuses(pivot.storage);
    for (const ask of asks) {
      if (states.get(ask.ticketId)?.status !== "terminal") return false;
      const view = await pivot.core.read({ kind: "ticket", ticketId: ask.ticketId });
      if (view?.stage !== "completed") return false;
      const posts = textsIn(pivot.messenger, view.startThread);
      if (!posts.includes(resultOf(ask.name)) || !posts.includes(MAIN_START)) return false;
    }
    return (await pivot.probe.pendingReceipts()).length === 0;
  });
}

// The multi-Ticket form of recovery-kit's assertRecovered: invariants I1 to I5 and I7 for each Ask.
export async function assertAllCompleted(pivot: Started, asks: readonly Ask[]): Promise<void> {
  const { messenger } = pivot;
  assert.equal(messenger.openedThreads.length, asks.length, "one thread per start message (I1)");
  const threads = new Set<string>();
  for (const ask of asks) {
    const thread = await threadOf(pivot.core, ask.ticketId);
    threads.add(thread);
    const posts = messenger.posts(thread);
    assert.equal(posts.filter((post) => post.text === MAIN_START).length, 1, `${ask.name}: one start line, from Main (I2)`);
    assert.equal(posts.filter((post) => post.text === resultOf(ask.name)).length, 1, `${ask.name}: one result (I3)`);
    assert.equal(posts.length, 2, `${ask.name}: no other bot message`);
    const view = await pivot.core.read({ kind: "ticket", ticketId: ask.ticketId });
    assert.equal(view?.stage, "completed");
    assert.equal(view?.assignments, 1);
    assert.equal(view?.outcome?.text, resultOf(ask.name));
    for (const post of posts) {
      assert.equal((await pivot.core.read({ kind: "receipt", messageId: post.messageId! }))?.status, "sent", "Receipts end sent (I7)");
    }
  }
  assert.equal(threads.size, asks.length, "the Start Threads differ");
  assert.deepEqual(await pivot.core.read({ kind: "open-tickets" }), []);
  assert.deepEqual(await pivot.probe.pendingReceipts(), []);
  const calls = pivot.execFaux.state.callCount;
  for (const ask of asks) {
    assert.deepEqual(await pivot.probe.submitLate(ask.ticketId, "one more thing"), { status: "unanswered", reported: false, reason: "no_model" }, "a sealed Executor conversation stays sealed (I4)");
  }
  assert.equal(pivot.execFaux.state.callCount, calls, "the sealed conversations made no model call");
}

export interface ClusterOptions {
  readonly restartLimit?: number;
  readonly main?: Scripted;
  readonly messenger?: FakeMessenger;
  readonly testHooks?: Omit<PivotTestHooks, "onOpen">;
  readonly executor?: ProfileExecutorOptions;
}

export interface World {
  readonly pivot: Started;
  readonly telemetry: ObservedTelemetry;
}

// One MemoryStorage, one Main script, one Executor script and one executor extension shared by every open of a story.
export function createCluster(names: readonly string[], options: ClusterOptions = {}) {
  const main = options.main ?? mainForAsks();
  const exec = execByBrief(names);
  const executor = profileExecutorPerTicket(options.executor);
  const base = new MemoryStorage();
  let messenger: FakeMessenger = options.messenger ?? createFakeMessenger();
  let opens = 0;
  return {
    main,
    exec,
    executor,
    base,
    get messenger(): FakeMessenger {
      return messenger;
    },
    async open(crash?: Crash): Promise<World> {
      if (opens++ > 0) messenger = messenger.restart();
      const telemetry = observedTelemetry();
      const pivot = await startPivot({
        main,
        exec,
        executor: executor.extension,
        messenger,
        storage: crash ? crash.wrap(base) : shield(base),
        telemetry,
        ...(crash || options.testHooks ? { testHooks: { ...options.testHooks, ...crash?.hooks } } : {}),
        ...(options.restartLimit === undefined ? {} : { restartLimit: options.restartLimit }),
      });
      return { pivot, telemetry };
    },
  };
}

export type Cluster = ReturnType<typeof createCluster>;

export async function withCluster<T>(
  names: readonly string[],
  body: (world: World & { readonly cluster: Cluster }) => Promise<T>,
  options: ClusterOptions = {},
): Promise<T> {
  const cluster = createCluster(names, options);
  const world = await cluster.open();
  try {
    return await body({ ...world, cluster });
  } finally {
    cluster.exec.releaseAll();
    await world.pivot.stop();
  }
}

// Opens over the same storage with the crash armed and lets the story reach it. A crash during the open itself
// rejects the open; either way the session is dead afterwards.
export async function openAndKill(cluster: Cluster, crash: Crash): Promise<void> {
  const opened = await cluster.open(crash).then(
    (world) => ({ world }),
    (error: unknown) => ({ error }),
  );
  if ("error" in opened) {
    await withTimeout(crash.hit, "the crash point", 15_000);
    return;
  }
  await fell(opened.world.pivot, crash);
}

export async function faultedAmong(storage: Storage, ticketIds: readonly string[]): Promise<number> {
  const states = await statuses(storage);
  return ticketIds.filter((id) => states.get(id)?.outcome === "faulted").length;
}

// Keeps killing the story at the crash point until every listed Ticket ends faulted. `kills` is how many kills already
// happened; returns the total and the open (not stopped) world where the Tickets faulted.
export async function cycleToFault(
  cluster: Cluster,
  options: { readonly limit: number; readonly kills: number; readonly faulting: readonly string[]; readonly crash: () => Crash },
): Promise<{ readonly kills: number; readonly world: World }> {
  let kills = options.kills;
  for (;;) {
    assert.ok(kills <= options.limit + 2, "the Tickets faulted within the bound");
    const crash = options.crash();
    const opened = await cluster.open(crash).then(
      (world) => ({ world }),
      (error: unknown) => ({ error }),
    );
    if ("error" in opened) {
      await withTimeout(crash.hit, "the crash point", 15_000);
      kills += 1;
      continue;
    }
    const { world } = opened;
    const outcome = await Promise.race([
      crash.hit.then(() => "crashed" as const),
      until(world.telemetry, "the Tickets to fault", async () => (await faultedAmong(cluster.base, options.faulting)) === options.faulting.length).then(
        () => "faulted" as const,
      ),
    ]);
    if (outcome === "crashed") {
      await fell(world.pivot, crash);
      assert.equal(await faultedAmong(cluster.base, options.faulting), 0, "no Ticket faulted before the others");
      kills += 1;
      continue;
    }
    return { kills, world };
  }
}
