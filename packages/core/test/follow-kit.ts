import assert from "node:assert/strict";
import type { Message } from "@earendil-works/pi-ai";
import type { Storage } from "@earendil-works/pi-durable";
import { MemoryStorage } from "@earendil-works/pi-durable/storage/memory";
import { createFakeMessenger, type FakeMessenger } from "@pivot/extension-api/testing";
import type { FailpointName } from "../src/index.ts";
import { threadKey } from "@pivot/extension-api";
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
import { crashAt, fell, profileExecutor, shield } from "./recovery-kit.ts";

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
    if (last.role === "toolResult") return say("finished");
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
    if (report) return call("reply", { threadKey: report.thread, text: report.body });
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
//   wait     the ready result is recorded, the run is still finishing, then the follow-up arrives
//   stopped  the ticket was aborted, then Main is asked to deliver anyway
export async function crashFollowUp(point: FailpointName, hit: number, variant: Variant): Promise<FollowRecovered> {
  const hold = deferred();
  const gates: Record<number, Promise<void>> = variant === "live" || variant === "stopped" ? { 0: hold.promise } : variant === "wait" ? { 1: hold.promise } : {};
  const main = mainForFollowUps();
  const exec = execForFollowUps({ gates });
  const executor = profileExecutor({ submit: true });
  const messenger = createFakeMessenger();
  const base = new MemoryStorage();
  const crash = crashAt(point, hit);
  const telemetry = observedTelemetry();
  const testHooks = {
    async failpoint(name: FailpointName, count: number) {
      if (variant === "wait" && name === "deliver.before-commit") hold.resolve();
      await crash.hooks.failpoint!.call(crash.hooks, name, count);
    },
  };
  const first = await startPivot({ main, exec, executor: executor.extension, messenger, storage: crash.wrap(base), testHooks, telemetry });
  const { ticketId, startThread } = await newTicket(first, () => executor.whenStarted(1));
  if (variant === "live") await withTimeout(exec.whenCalls(1), "the first run, held at the gate");
  if (variant === "wait") await withTimeout(exec.whenCalls(2), "the closing request, held at the gate");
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
    return { pivot, messenger: platform, telemetry: reopened, storage: base, main, exec, executor, ticketId, startThread, startsBeforeCrash, reopen: () => open(platform.restart()) };
  };
  return open(messenger.restart());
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
