import assert from "node:assert/strict";
import type { Message } from "@earendil-works/pi-ai";
import type { Storage } from "@earendil-works/pi-durable";
import { MemoryStorage } from "@earendil-works/pi-durable/storage/memory";
import { createFakeMessenger, type FakeMessenger } from "@pivot/extension-api/testing";
import type { FailpointName } from "../src/index.ts";
import { threadKey, type Assignment } from "@pivot/extension-api";
import type { Trigger } from "@pivot/extension-api";
import type { DeliverInput } from "../src/api.ts";
import { parseCandidates } from "./follow-format.ts";
import {
  call,
  ctx,
  deferred,
  observedTelemetry,
  parseReport,
  parseTrigger,
  say,
  scripted,
  SOURCE,
  startPivot,
  type Last,
  type ObservedTelemetry,
  type Scripted,
  type StartConfig,
  type Started,
  withTimeout,
} from "./kit.ts";
import { crashAt, fell, homeChannelEmpty, profileExecutor, shield } from "./recovery-kit.ts";

export const RESULT1 = "result one";
export const RESULT2 = "result two";
export const ACK = "on it";
export const FAULT_APOLOGY = "Sorry, the work did not finish.";

// deliveryText and resumeText both contain it; it is how the scripted Executor tells a follow-up from the first brief.
export const FOLLOW_MARKER = "wrote in thread";

const textOf = (content: unknown): string =>
  typeof content === "string"
    ? content
    : Array.isArray(content)
      ? (content as { type: string; text?: string }[]).flatMap((part) => (part.type === "text" ? [part.text ?? ""] : [])).join("")
      : "";

export const userTexts = (messages: readonly Message[]): string[] =>
  messages.filter((message) => message.role === "user").map((message) => textOf(message.content));

export interface ExecScript extends Scripted {
  readonly requests: string[][];
  lastRequest(): string[];
}

export interface ExecOptions {
  readonly gates?: Readonly<Record<number, Promise<void>>>;
  readonly first?: "ready" | "dropped";
}

export function execForFollowUps(options: ExecOptions = {}): ExecScript {
  const requests: string[][] = [];
  const inner = scripted(async (last, index) => {
    await options.gates?.[index];
    if (last.text.includes(FOLLOW_MARKER)) return call("report", { state: "ready", text: RESULT2, evidence: "checked the follow-up" });
    return call("report", { state: options.first ?? "ready", text: RESULT1, evidence: "checked the first brief" });
  });
  return {
    ...inner,
    requests,
    lastRequest: () => requests.at(-1) ?? [],
    factory: (...args: Parameters<Scripted["factory"]>) => {
      requests.push(userTexts(args[0].messages));
      return inner.factory(...args);
    },
  } as ExecScript;
}

const messageOf = (relay: string): string => relay.slice(relay.indexOf("\n\n") + 2);

// The Main Session as a script that reads only the machine-consumed fields of the relay text:
//   FOLLOW:    deliver to the first candidate whose delivery is not refused, else create a ticket
//   LINK:      deliver with attachThread to the first candidate reached by reference
//   ASK:<id>   deliver to that ticket whatever the card says;  ASKLINK:<id>  the same with attachThread
//   NEW:       create a ticket;  QUICK:  reply only
// After a deliver result it replies once in the message's thread; a Report becomes a reply in the report's thread.
export function mainForFollowUps(): Scripted {
  let pendingThread: string | undefined;
  return scripted((last: Last) => {
    if (last.role === "toolResult") {
      if (pendingThread === undefined) return say("ok");
      const threadKey = pendingThread;
      pendingThread = undefined;
      return call("reply", { threadKey, text: ACK });
    }
    const trigger = parseTrigger(last.text);
    if (trigger) {
      const message = messageOf(last.text);
      const { cards } = parseCandidates(last.text);
      const deliverTo = (ticketId: string, attachThread: boolean) => {
        pendingThread = trigger.thread;
        return call("deliver", { triggerRef: trigger.ref, ticketId, ...(attachThread ? { attachThread: true } : {}) });
      };
      if (message.startsWith("FOLLOW:")) {
        const card = cards.find((candidate) => candidate.delivery !== "refused");
        return card ? deliverTo(card.ticketId, false) : call("create_ticket", { triggerRef: trigger.ref, brief: message });
      }
      if (message.startsWith("LINK:")) {
        const card = cards.find((candidate) => candidate.via.includes("reference") && candidate.delivery !== "refused");
        return card ? deliverTo(card.ticketId, true) : call("create_ticket", { triggerRef: trigger.ref, brief: message });
      }
      const ask = /^ASK(LINK)?:(\S+)/.exec(message);
      if (ask) return deliverTo(ask[2]!, ask[1] !== undefined);
      if (message.startsWith("NEW:")) return call("create_ticket", { triggerRef: trigger.ref, brief: message });
      if (message.startsWith("QUICK:")) return call("reply", { threadKey: trigger.thread, text: "noted" });
      // Anything else: answer the trigger's own thread directly, with reply (core never posts the closing text itself).
      return call("reply", { threadKey: trigger.thread, text: "ok" });
    }
    const fault = /^\[fault ticket (\S+)\] reply in thread (\S+)/.exec(last.text);
    if (fault) return call("reply", { threadKey: fault[2]!, text: FAULT_APOLOGY });
    const report = parseReport(last.text);
    if (report) {
      // e2e's followMainRouter (scenarios.ts) answers where the person wrote last, not always the Report's own start
      // thread: report.ts carries that as a "latest message from <thread>" line whenever a delivery or a Resume has
      // a threadKey. Replying only in the start thread missed an attaching follow-up's second result (KF13);
      // replying in the latest thread matches e2e.
      const latest = /latest message from (\S+)/.exec(last.text);
      return call("reply", { threadKey: latest?.[1] ?? report.thread, text: report.body });
    }
    return say("ok");
  });
}

export async function newTicket(pivot: Started, assignmentStarted: () => Promise<void>, text = "start work") {
  const trigger = await pivot.messenger.emit({ text, addressed: false });
  const { ticketId, startThread } = await pivot.core.createTicket({ source: SOURCE, triggerId: trigger.triggerId, brief: "work" });
  await assignmentStarted();
  return { ticketId, startThread, trigger };
}

export function post(pivot: Started, thread: string, text: string): Promise<Trigger> {
  return pivot.messenger.emit({ text, inThread: threadKey(thread), addressed: true });
}

export const deliverInput = (ticketId: string, trigger: Trigger, attachThread?: boolean): DeliverInput => ({
  ticketId,
  source: SOURCE,
  triggerId: trigger.triggerId,
  ...(attachThread === undefined ? {} : { attachThread }),
});

export function periodsSettled(pivot: Started, ticketId: string, count: number) {
  return async (): Promise<boolean> => {
    const periods = await pivot.probe.periods(ticketId);
    if (periods.length !== count || periods.at(-1)!.status === "open") return false;
    return pivot.probe.sealed(ticketId);
  };
}

export const countIn = (texts: readonly string[], needle: string): number => texts.filter((text) => text.includes(needle)).length;

export const postedTexts = (pivot: Started, thread: string): string[] => pivot.messenger.posts(threadKey(thread)).map((entry) => entry.text);

export const FOLLOW_TEXT = "also add the second part";
export const OTHER_THREAD = "fake:thread:other";

async function faultedTickets(storage: Storage): Promise<number> {
  const page = await storage.scanTasks({ kind: "pivot.ticket" }, 20, undefined, ctx);
  return page.items.filter((task) => task.state.status === "terminal" && task.state.outcome.status === "faulted").length;
}

export interface FaultLoop {
  readonly main: Scripted;
  readonly exec: Scripted;
  readonly executor: ReturnType<typeof profileExecutor>;
  readonly base: Storage;
  readonly messenger: FakeMessenger;
  readonly restartLimit: number;
  // Kills already suffered by the story before the loop starts.
  readonly kills: number;
  // Faulted Ticket periods the story must end with.
  readonly faults: number;
  // Where each reopen is killed. The default is the seal, which a period only ever reaches once its Report is
  // recorded; `ticket.before-start-commit` is the one point a period is cut off before it can report at all.
  readonly at?: FailpointName;
}

// Reopens over the same storage, killing every open at the named point, until the open period faults (restart limit).
// Returns the messenger of the open that saw the fault; that open is stopped.
export async function reopenUntilFaulted(loop: FaultLoop): Promise<FakeMessenger> {
  let { messenger, kills } = loop;
  for (;;) {
    assert.ok(kills <= loop.restartLimit + 2, "the ticket faulted within the bound");
    messenger = messenger.restart();
    const crash = crashAt(loop.at ?? "settle.before-seal");
    const telemetry = observedTelemetry();
    const opened = await startPivot({
      main: loop.main,
      exec: loop.exec,
      executor: loop.executor.extension,
      messenger,
      storage: crash.wrap(loop.base),
      testHooks: crash.hooks,
      restartLimit: loop.restartLimit,
      telemetry,
    }).then(
      (started) => ({ started }),
      (error: unknown) => ({ error }),
    );
    if ("error" in opened) {
      await crash.hit;
      kills += 1;
      continue;
    }
    const outcome = await Promise.race([
      crash.hit.then(() => "crashed" as const),
      telemetry.waitFor(async () => (await faultedTickets(loop.base)) === loop.faults, "the ticket to fault").then(() => "faulted" as const),
    ]);
    if (outcome === "crashed") {
      await fell(opened.started, crash);
      kills += 1;
      continue;
    }
    await telemetry.waitFor(
      async () => [...messenger.openedThreads].some((opened) => messenger.posts(opened.threadKey).filter((entry) => entry.text === FAULT_APOLOGY).length === loop.faults),
      "Main to tell the person",
    );
    await opened.started.stop();
    return messenger;
  }
}

export type Variant = "live" | "resume" | "attach" | "wait" | "stopped";

export interface FollowRecovered {
  readonly pivot: Started;
  readonly messenger: FakeMessenger;
  readonly telemetry: ObservedTelemetry;
  readonly storage: Storage;
  readonly main: Scripted;
  readonly exec: ExecScript;
  readonly executor: ReturnType<typeof profileExecutor>;
  readonly ticketId: string;
  readonly startThread: string;
  // extension.start calls made before the process died.
  readonly startsBeforeCrash: number;
  reopen(): Promise<FollowRecovered>;
}

// Plays a ticket and one follow-up, killing the process at the named point, then reopens over the same storage and fakes:
//   live     the follow-up arrives while the ticket is open (its first run is held)
//   resume   the ticket completed, then the follow-up arrives
//   attach   as resume, but the message is in another thread that links the ticket
//   wait     the follow-up arrives after the result is recorded but before the period seals
//   stopped  the ticket was aborted, then Main is asked to deliver anyway
export async function crashFollowUp(
  point: FailpointName,
  hit: number,
  variant: Variant,
  // Extra crashes suffered by successive recovery opens before the final clean one, each a (point, hit) pair local
  // to that open (KF11: a second kill inside the recovery open itself, e2e's `recoverKills`).
  recoverKills: readonly (readonly [FailpointName, number])[] = [],
): Promise<FollowRecovered> {
  const hold = deferred();
  const settling = deferred();
  const exec = execForFollowUps(variant === "live" || variant === "stopped" ? { gates: { 0: hold.promise } } : {});
  const main = mainForFollowUps();
  const executor = profileExecutor({ submit: true });
  const messenger = createFakeMessenger();
  const base = new MemoryStorage();
  const crash = crashAt(point, hit);
  const telemetry = observedTelemetry();
  const testHooks = {
    async failpoint(name: FailpointName, count: number) {
      if (variant === "wait") {
        if (name === "settle.before-seal" && count === 1) {
          settling.resolve();
          await hold.promise;
        }
        // Let the in-memory deliver transaction reach its wait before the seal or crash.
        if (name === "deliver.before-commit") setImmediate(hold.resolve);
      }
      await crash.hooks.failpoint!.call(crash.hooks, name, count);
    },
  };
  const first = await startPivot({ main, exec, executor: executor.extension, messenger, storage: crash.wrap(base), testHooks, telemetry });
  const { ticketId, startThread } = await newTicket(first, () => executor.whenStarted(1));
  if (variant === "live") await withTimeout(exec.whenCalls(1), "the first run, held at the gate");
  if (variant === "wait") await withTimeout(settling.promise, "the first period to reach settle.before-seal");
  if (variant === "resume" || variant === "attach") await telemetry.waitFor(periodsSettled(first, ticketId, 1), "the first period to end and seal");
  if (variant === "stopped") {
    await first.probe.abortTicket(ticketId);
    hold.resolve();
    await telemetry.waitFor(async () => (await first.probe.periods(ticketId)).at(-1)?.status === "stopped", "the ticket to stop");
  }

  void crash.hit.then(() => hold.resolve());
  const [thread, text] =
    variant === "attach"
      ? [OTHER_THREAD, `LINK: continue {thread:${startThread}}`]
      : variant === "stopped"
        ? [startThread, `ASK:${ticketId} do it`]
        : [startThread, `FOLLOW: ${FOLLOW_TEXT}`];
  void post(first, thread, text).catch(() => undefined);
  await fell(first, crash);
  hold.resolve();
  const startsBeforeCrash = executor.starts.length;

  const open = async (platform: FakeMessenger): Promise<FollowRecovered> => {
    const reopened = observedTelemetry();
    const pivot = await startPivot({ main, exec, executor: executor.extension, messenger: platform, storage: shield(base), telemetry: reopened });
    executor.setSealedCheck(() => pivot.probe.sealed(ticketId));
    return { pivot, messenger: platform, telemetry: reopened, storage: base, main, exec, executor, ticketId, startThread, startsBeforeCrash, reopen: () => open(platform.restart()) };
  };

  // Each recover-kill opens over the same storage, dies at its own point, then hands the next one (or the final
  // clean open) a freshly restarted platform, exactly as a real second SIGKILL would. The point fires inside
  // Recovery's own catch-up work, synchronous with the open itself (stop-kit.ts's `reopen(crash)` does the same),
  // so the open rejects outright instead of returning a session that later fails.
  let platform = messenger.restart();
  for (const [recoverPoint, recoverHit] of recoverKills) {
    const recoverCrash = crashAt(recoverPoint, recoverHit);
    const recoverTelemetry = observedTelemetry();
    await assert.rejects(
      startPivot({ main, exec, executor: executor.extension, messenger: platform, storage: recoverCrash.wrap(base), testHooks: recoverCrash.hooks, telemetry: recoverTelemetry }),
      "the recover-kill point rejected the open",
    );
    await withTimeout(recoverCrash.hit, "the recover-kill point to actually fire");
    platform = platform.restart();
  }
  return open(platform);
}

// Cumulative, caller-named counts across every open of this story, for `assertQuietReopen` (design doc G1): Main and
// Executor Scripted calls, extension starts, deliveries. The executor arrays are already cumulative across opens
// (review finding 2); a fresh open's own faux provider is not, which is why `main.calls` and `exec.calls` are read
// from the Scripted objects the story reuses across opens, not from `pivot.mainFaux`/`execFaux`.
export const followCounters = (recovered: FollowRecovered) => (): Record<string, number> => ({
  mainCalls: recovered.main.calls.length,
  execCalls: recovered.exec.calls.length,
  starts: recovered.executor.starts.length,
  deliveries: recovered.executor.deliveries.length,
});

// The exact bot texts this story leaves, derived from the story and not from a run (e2e assertFollow,
// packages/e2e/test/follow/assertions.ts:83 to :112). `live`'s first result can land before or after the crash
// (FR1 to FR3 crash at deliver.* points, before the first period settles), so it alone is read from the run instead
// of fixed, and bounded to 0 or 1 either way; every other variant's count is a fact of the story's script.
export function assertFollowPosts(recovered: FollowRecovered, variant: Variant): void {
  const { pivot, ticketId, startThread } = recovered;
  // The story opens its Ticket through the core API, not through Main, so nothing is posted at creation: the core writes
  // no start notice (create-ticket.ts), and the held opening line waits far past this story.
  void ticketId;
  homeChannelEmpty(pivot.messenger);

  if (variant === "stopped") {
    assert.deepEqual(postedTexts(pivot, startThread).sort(), [ACK].sort(), "a stopped ticket leaves the refusal's acknowledgement, nothing else");
    return;
  }
  if (variant === "attach") {
    // report.ts's "latest message from <thread>" line names the attached thread once the follow-up's resume has a
    // threadKey, and Main now answers there (matching e2e's KF13): the first result predates the attach and stays
    // in the start thread, the second result and the attach's own acknowledgement land in the attached thread.
    assert.deepEqual(postedTexts(pivot, startThread).sort(), [RESULT1].sort(), "the start thread keeps the first result, nothing else");
    assert.deepEqual(postedTexts(pivot, OTHER_THREAD).sort(), [ACK, RESULT2].sort(), "the attached thread holds exactly the acknowledgement and the second result");
    return;
  }
  const posts = postedTexts(pivot, startThread);
  const result1Count = countIn(posts, RESULT1);
  assert.ok(result1Count <= 1, "the first result posts at most once");
  if (variant !== "live") assert.equal(result1Count, 1, `${variant} settles the first period before the follow-up arrives, so the first result posts once`);
  const expected = [ACK, RESULT2, ...(result1Count === 1 ? [RESULT1] : [])].sort();
  assert.deepEqual(posts.sort(), expected, "no other bot message in the start thread");
}

// resume, attach and wait carry the follow-up in the resumed period's brief, not as a delivery (e2e assertFollow,
// assertions.ts:163, "a Resume carries the message in its brief, not as a delivery"); a stopped ticket's deliver is
// refused before it reaches the extension. Only `live` delivers, and FR3 (crash at deliver.after-handoff) replays the
// same key: the at-least-once contract, not a count, is what a correct core guarantees (design doc review finding 5).
export function assertFollowDeliveries(recovered: FollowRecovered, variant: Variant): void {
  const { executor } = recovered;
  if (variant !== "live") {
    assert.equal(executor.deliveries.length, 0, `${variant} resumes through a new period, not a delivery`);
    return;
  }
  const keys = new Set(executor.deliveries.map((delivery) => delivery.key));
  assert.equal(keys.size, 1, `live delivers under one distinct key; saw ${[...keys]}`);
}

// e2e's "the conversation is unsealed whenever a period is open (I11)" (assertions.ts:163): every resume start's
// conversation must not be sealed at the moment `extension.start` is called with it.
export function assertUnsealedAtResume(recovered: FollowRecovered): void {
  const { executor } = recovered;
  for (const [index, assignment] of executor.starts.entries()) {
    if (assignment.reason === "resume") assert.equal(executor.sealedAtStart[index], false, `Assignment ${assignment.number} started sealed`);
  }
}

// e2e's per-process "extension.start ran N times for Assignment X" (assertions.ts:163): within one open's own slice
// of the cumulative starts array, an Assignment number starts at most once.
export function assertStartsOncePerOpen(starts: readonly Assignment[]): void {
  const seen = new Map<number, number>();
  for (const assignment of starts) seen.set(assignment.number, (seen.get(assignment.number) ?? 0) + 1);
  for (const [number, count] of seen) assert.ok(count <= 1, `extension.start ran ${count} times for Assignment ${number} in one open`);
}

export interface FollowWorld {
  readonly pivot: Started;
  readonly main: Scripted;
  readonly exec: ExecScript;
  readonly executor: ReturnType<typeof profileExecutor>;
  readonly telemetry: ObservedTelemetry;
}

export type FollowOptions = ExecOptions & Pick<StartConfig, "onReport" | "resumeWaitMs" | "testHooks" | "restartLimit">;

export async function withFollow(options: FollowOptions, body: (world: FollowWorld) => Promise<void>): Promise<void> {
  const main = mainForFollowUps();
  const exec = execForFollowUps(options);
  const executor = profileExecutor({ submit: true });
  const telemetry = observedTelemetry();
  const pivot = await startPivot({
    main,
    exec,
    executor: executor.extension,
    telemetry,
    ...(options.onReport ? { onReport: options.onReport } : {}),
    ...(options.resumeWaitMs === undefined ? {} : { resumeWaitMs: options.resumeWaitMs }),
    ...(options.testHooks ? { testHooks: options.testHooks } : {}),
    ...(options.restartLimit === undefined ? {} : { restartLimit: options.restartLimit }),
  });
  try {
    await body({ pivot, main, exec, executor, telemetry });
  } finally {
    await pivot.stop();
  }
}
